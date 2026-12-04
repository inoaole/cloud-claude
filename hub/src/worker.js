// Background Gemini turns (stage 1). A turn runs in tmux on the device (worker-commands.js); the
// hub follows its log, records the chat and where it stopped reading in SQLite, and relays events
// to whoever is watching. Closing the app or restarting the hub does not touch the turn.
import { agentPromptFits, createEventMapper, wrapUserMessage } from './agent.js';
import {
  WORKER_EXIT_KEY, aliveCommand, removeCommand, startTurnCommand, stopCommand, tailCommand,
} from './worker-commands.js';

const SLOW_SOCKET_BYTES = 1024 * 1024;
const GONE_TEXT = 'The task stopped without finishing. The device may have restarted.';

function killChild(child) {
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
}

/**
 * @param store        createSessionStore(db)
 * @param run          ({file,args}, stdin?) → Promise<{code, stdout}> — short device commands
 * @param spawn        ({file,args}) → child with stdout 'data' and 'exit' — the log follower
 * @param notify       ({title, body, url}) → void — a push; failures are swallowed
 * @param commandOpts  passed to every command builder ({ hubKeyPath })
 * @param settingsFor  (session, device) → agy --settings JSON for its turns (undefined = the worker's own)
 * @param prepare      (session, text) → the text agy gets; called after the user event is stored
 * @param afterTurn    (session, final) → Promise<boolean>; after a turn that ends with a push. true = it
 *                     already told the phone (an approval), so the "작업이 끝났어요" push is skipped
 * @param busy         (session) → true = its turn must wait (the hub is running another agy); what was
 *                     sent waits on the session's `pending` and drain() starts it when the slot frees
 */
export function createAgentWorker({
  store, run, spawn, notify = () => {}, now = Date.now, timers = globalThis,
  livenessMs = 60_000, goneGraceMs = 5_000, commandOpts = {},
  settingsFor = () => undefined, prepare = (_session, text) => text,
  afterTurn = async () => false, busy = () => false,
}) {
  const subs = new Map(); // sessionId → Set<ws>
  const live = new Map(); // sessionId → { device, mapper, offset, emitAfter, buf, sawResult, lastResult, child, tick, gone }
  const devices = new Map(); // deviceId → the device it was last handed, so drain() can start waiting turns

  const schedule = (fn, ms) => { const h = timers.setTimeout(fn, ms); h?.unref?.(); return h; };

  function send(ws, msg) {
    try { ws.send(JSON.stringify(msg)); } catch { /* socket gone; its close handler unsubscribes */ }
  }

  function broadcast(id, msg) {
    for (const ws of subs.get(id) ?? []) {
      if (ws.readyState !== (ws.OPEN ?? 1)) continue;
      if ((Number(ws.bufferedAmount) || 0) > SLOW_SOCKET_BYTES) {
        // Drop only this watcher; it catches up from `history` when it comes back.
        subs.get(id).delete(ws);
        try { ws.close(4005, 'client_too_slow'); } catch { /* gone */ }
        continue;
      }
      send(ws, msg);
    }
  }

  function safeNotify(payload) {
    try { Promise.resolve(notify(payload)).catch(() => {}); } catch { /* push is best-effort */ }
  }

  function stopReading(id) {
    const st = live.get(id);
    if (!st) return;
    live.delete(id);
    if (st.child) killChild(st.child);
    if (st.tick != null) timers.clearTimeout(st.tick);
    if (st.gone != null) timers.clearTimeout(st.gone);
  }

  /** Close the current turn. Adds a failed result when agy never sent one. */
  function endTurn(id, { text, push = true }) {
    const st = live.get(id);
    const s = store.get(id);
    if (!s || s.status !== 'running') { stopReading(id); return; }
    let final = st?.sawResult ? st.lastResult : null;
    if (!final) {
      final = { type: 'result', ok: false, ms: now() - (s.turnStartedAt ?? now()), text, at: now() };
      store.append(id, final);
      broadcast(id, final);
    }
    store.update(id, { status: 'idle', turnEndedAt: now() });
    stopReading(id);
    drain();
    if (push) {
      const ended = final;
      Promise.resolve().then(() => afterTurn(s, ended)).catch(() => false).then((handled) => {
        if (handled) return;
        safeNotify({
          title: s.title,
          body: ended.ok ? '작업이 끝났어요.' : `작업이 실패했어요: ${String(ended.text ?? '').slice(0, 80)}`,
          url: `/machines/${encodeURIComponent(s.deviceId)}?session=${id}`,
          sessionId: id,
        });
      });
    }
  }

  function handleLine(id, st, line, end) {
    const emit = end > st.emitAfter;
    let evt = null;
    if (line.trim()) { try { evt = JSON.parse(line); } catch { evt = null; } }
    if (evt && typeof evt === 'object' && WORKER_EXIT_KEY in evt) {
      if (!emit) return;
      store.update(id, { logOffset: end });
      endTurn(id, { text: `The task exited with code ${evt[WORKER_EXIT_KEY]} before finishing.` });
      return;
    }
    if (evt && typeof evt === 'object') {
      // The mapper keeps per-turn state, so it is fed from the turn's start even when replaying.
      const s = store.get(id);
      if (!s) { stopReading(id); return; } // deleted while we were reading
      for (let msg of st.mapper(evt)) {
        if (msg.type === 'result') {
          // duration_seconds is cumulative over the conversation; time the turn here.
          msg = { ...msg, ms: now() - (s.turnStartedAt ?? now()) };
          st.sawResult = true;
          st.lastResult = msg;
        }
        if (!emit) continue;
        if (msg.at == null) msg = { ...msg, at: now() }; // the steps card shows when each step happened
        store.append(id, msg);
        broadcast(id, msg);
      }
      const cid = evt.event === 'result' ? evt.result?.conversation_id : null;
      if (emit && typeof cid === 'string') store.update(id, { conversationId: cid });
    }
    if (emit) store.update(id, { logOffset: end });
  }

  function onData(id, st, chunk) {
    if (live.get(id) !== st) return;
    st.buf = st.buf.length ? Buffer.concat([st.buf, chunk]) : Buffer.from(chunk);
    let nl;
    while (live.get(id) === st && (nl = st.buf.indexOf(0x0a)) >= 0) {
      const line = st.buf.subarray(0, nl).toString('utf8');
      st.buf = st.buf.subarray(nl + 1);
      st.offset += nl + 1;
      handleLine(id, st, line, st.offset);
    }
  }

  function startTail(id, st) {
    const child = spawn(tailCommand(st.device, id, st.offset, commandOpts));
    st.child = child;
    st.tailExited = false;
    st.buf = Buffer.alloc(0);
    const exited = () => { if (st.child === child) st.tailExited = true; };
    child.stdout?.on('data', (c) => onData(id, st, c));
    child.on('exit', exited);
    child.on('error', exited);
  }

  async function checkAlive(id) {
    const st = live.get(id);
    if (!st) return;
    st.tick = schedule(() => { st.tick = null; checkAlive(id); }, livenessMs);
    let r;
    try { r = await run(aliveCommand(st.device, id, commandOpts)); } catch { return; }
    if (live.get(id) !== st || r.code !== 0) return; // cannot reach the device: try again later
    const answer = String(r.stdout).trim();
    // ponytail: an ssh drop kills the follower; it is restarted here, so up to livenessMs of lag.
    // Also on `gone`: the turn may have finished while nobody was reading, and its result and
    // cc_exit are still in the log.
    if ((answer === 'alive' || answer === 'gone') && st.tailExited) startTail(id, st);
    if (answer === 'gone' && st.gone == null) {
      // Give the follower time to read a cc_exit that was written just before tmux exited.
      st.gone = schedule(() => {
        st.gone = null;
        if (live.get(id) === st) endTurn(id, { text: GONE_TEXT });
      }, goneGraceMs);
    }
  }

  /** Begin following a running turn. `from` = where the turn began, `emitAfter` = already stored. */
  function follow(device, session, from, emitAfter) {
    stopReading(session.id);
    const st = {
      device, mapper: createEventMapper('gemini'), offset: from, emitAfter,
      buf: Buffer.alloc(0), sawResult: false, lastResult: null, child: null, tick: null, gone: null,
    };
    live.set(session.id, st);
    startTail(session.id, st);
    return st;
  }

  const killTurn = async (device, id) => {
    try { return await run(stopCommand(device, id, commandOpts)); } catch { return { code: -1 }; }
  };

  async function startTurn(device, id, text) {
    if (!store.get(id)) return;
    store.append(id, { type: 'user', text, at: now() });
    let input = text;
    try { input = prepare(store.get(id), text); } catch { /* send what was typed */ }
    const s = store.update(id, { status: 'running', turnOffset: store.get(id).logOffset, turnStartedAt: now() });
    let r;
    try {
      r = await run(startTurnCommand(device, s, { ...commandOpts, settings: settingsFor(s, device) }), wrapUserMessage(input, 'gemini'));
    } catch { r = { code: -1 }; }
    if (store.get(id)?.status !== 'running') {
      // Stopped or removed while the start was in flight: the turn may exist on the device now.
      if (r.code === 0) await killTurn(device, id);
      return;
    }
    if (r.code !== 0) {
      // "Failed" can still mean it started (ssh cut after delivery): make sure it is not running.
      await killTurn(device, id);
      endTurn(id, { text: 'The task could not start on the device.' });
      return;
    }
    // Read from where the device's log really ends. Anything the hub missed belongs to an
    // earlier turn and must not be taken for this one's answer.
    const size = Number.parseInt(String(r.stdout).trim().split('\n').at(-1), 10);
    const from = Number.isInteger(size) && size >= 0 ? size : s.logOffset;
    store.update(id, { turnOffset: from, logOffset: from });
    const st = follow(device, s, from, from);
    st.tick = schedule(() => { st.tick = null; checkAlive(id); }, livenessMs);
  }

  async function stop(device, id) {
    const r = await killTurn(device, id);
    if (r.code !== 0) return; // the device did not hear it: the turn is still running there
    endTurn(id, { text: 'Stopped.', push: false });
  }

  /** What a chat shows on (re)connect, and again whenever its turn or its waiting text changes. */
  function historyOf(id, fallback) {
    const s = store.get(id) ?? fallback;
    return { type: 'history', events: store.read(id), running: s?.status === 'running', pending: s?.pending ?? null };
  }

  /** Start every waiting turn whose slot is free, oldest first (0.18.0: nothing is refused for being
      busy). startTurn flips the status before its first await, so the next one in this pass sees the
      slot taken. `list` seeds the devices (hub startup: sessions the worker has never been handed). */
  function drain(list = []) {
    for (const d of list) if (d?.id) devices.set(d.id, d);
    const waiting = store.list().filter((s) => s.pending != null).sort((a, b) => (a.pendingAt ?? 0) - (b.pendingAt ?? 0));
    for (const w of waiting) {
      const s = store.get(w.id);
      const device = s && devices.get(s.deviceId);
      if (!device || s.pending == null || s.status === 'running' || busy(s)) continue;
      store.update(s.id, { pending: null, pendingAt: null });
      startTurn(device, s.id, s.pending).catch(() => {});
      broadcast(s.id, historyOf(s.id));
    }
  }

  /** Keep what was sent (joined to anything already waiting) and start it if its slot is free.
      `first`: a task's own instruction, put before a follow-up typed while it was being prepared.
      false when the session does not exist, or is a workspace task whose clone never came (it can
      never take a turn, so nothing may wait on it). */
  function sendTurn(device, id, text, { first = false } = {}) {
    const s = store.get(id);
    if (!s || (s.repo && !s.baseSha && s.status !== 'starting')) return false;
    if (device?.id) devices.set(device.id, device);
    if (s.pending == null) store.update(id, { pending: text, pendingAt: now() });
    else store.update(id, { pending: first ? `${text}\n\n${s.pending}` : `${s.pending}\n\n${text}` });
    drain();
    if (store.get(id)?.pending != null) broadcast(id, historyOf(id));
    return true;
  }

  function attach(ws, device, session) {
    const id = session.id;
    if (!subs.has(id)) subs.set(id, new Set());
    subs.get(id).add(ws);
    if (device?.id) devices.set(device.id, device);
    send(ws, historyOf(id, session));

    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m?.type === 'user' && typeof m.text === 'string') {
        if (!agentPromptFits(m.text)) { try { ws.close(1009, 'input_too_large'); } catch { /* gone */ } return; }
        // Refused only for a task that can never run: the history drops the turn the app drew.
        if (!sendTurn(device, id, m.text)) send(ws, historyOf(id, session));
      } else if (m?.type === 'cancel') {
        if (store.get(id)?.pending != null) store.update(id, { pending: null, pendingAt: null });
        broadcast(id, historyOf(id));
      } else if (m?.type === 'stop') {
        stop(device, id).catch(() => {});
      }
    });
    const leave = () => subs.get(id)?.delete(ws);
    ws.on('close', leave);
    ws.on('error', leave);
  }

  return {
    attach,
    /** A turn started by the hub (a new task's first message), as if typed in its chat. A chat already
        open (the task screen opens while the task is prepared) gets the turn as fresh history. */
    send: sendTurn,
    drain,
    /** Add an event to a session's chat from outside a turn (the morning message) and show it live. */
    post(id, evt) {
      const stored = store.append(id, evt);
      if (stored) broadcast(id, evt);
      return stored;
    },
    /** After a hub restart: re-read the running turn from its start, emitting only what is new. */
    resume(device, session) {
      if (device?.id) devices.set(device.id, device);
      follow(device, session, session.turnOffset, session.logOffset);
      checkAlive(session.id);
    },
    stop,
    /** `device` may be null (gone from devices.json), or a promise of it, so the caller starts this
        before it looks the device up: the session stops waiting and stops holding its slot at once.
        Then the next waiting work starts. */
    async remove(deviceOrPromise, id) {
      const s = store.get(id);
      if (s?.pending != null) store.update(id, { pending: null, pendingAt: null });
      if (s?.status === 'running') store.update(id, { status: 'exited' });
      stopReading(id);
      const device = await deviceOrPromise;
      if (device) {
        try { await run(removeCommand(device, id, commandOpts)); } catch { /* the store entry goes anyway */ }
      }
      for (const ws of subs.get(id) ?? []) { try { ws.close(1000, 'session_deleted'); } catch { /* gone */ } }
      subs.delete(id);
      drain();
    },
    /** Stop following (hub shutdown). The turns keep running on their devices. */
    closeAll() { for (const id of [...live.keys()]) stopReading(id); },
  };
}
