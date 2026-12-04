import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openDb } from './db.js';
import { createSessionStore } from './sessions.js';
import { createAgentWorker } from './worker.js';
import { startTurnCommand, tailCommand, aliveCommand, stopCommand } from './worker-commands.js';
import { wrapUserMessage } from './agent.js';

const CID = '09b81b83-45af-40de-b4fc-7de66a735b57';
const flush = () => new Promise((r) => setImmediate(r));
const L = (o) => `${JSON.stringify(o)}\n`;
const step = (i, state, delta) => L({ event: 'step_update', step_update: { step_index: i, step_type: 'agent_response', state, text_delta: delta } });
const result = (response, status = 'SUCCESS') => L({ event: 'result', result: { status, response, conversation_id: CID, duration_seconds: 16.4 } });
const EXIT = (n) => L({ cc_exit: n });

class FakeClock {
  nowMs = 1000;
  nextId = 1;
  tasks = new Map();
  setTimeout = (fn, delay = 0) => {
    const handle = { id: this.nextId++, unref() { return this; } };
    this.tasks.set(handle.id, { at: this.nowMs + delay, fn, handle });
    return handle;
  };
  clearTimeout = (h) => this.tasks.delete(h?.id ?? h);
  advance(ms) {
    const target = this.nowMs + ms;
    for (;;) {
      const next = [...this.tasks.values()].filter(({ at }) => at <= target).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.tasks.delete(next.handle.id);
      this.nowMs = next.at;
      next.fn();
    }
    this.nowMs = target;
  }
}

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent = [];
  closes = [];
  send(d) { this.sent.push(JSON.parse(d)); }
  close(code, reason) { this.closes.push({ code, reason }); this.readyState = 3; this.emit('close'); }
  say(o) { this.emit('message', Buffer.from(JSON.stringify(o))); }
}

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  killed = false;
  kill() { this.killed = true; }
  feed(s) { this.stdout.emit('data', Buffer.from(s)); }
}

function harness({ runResult = () => ({ code: 0, stdout: '' }), notify, ...extra } = {}) {
  const clock = new FakeClock();
  const store = createSessionStore(openDb(':memory:'));
  const runs = [];
  const tails = [];
  const pushes = [];
  const worker = createAgentWorker({
    store,
    run: async (cmd, stdin) => { runs.push({ cmd, stdin }); return runResult(cmd); },
    spawn: (cmd) => { const c = new FakeChild(); c.cmd = cmd; tails.push(c); return c; },
    notify: notify ?? ((p) => pushes.push(p)),
    now: () => clock.nowMs,
    timers: clock,
    livenessMs: 60_000,
    goneGraceMs: 5_000,
    ...extra,
  });
  const device = { id: 'hub', role: 'hub' };
  const session = store.create({ deviceId: 'hub', title: 'fix it', provider: 'gemini', model: 'gemini-4-neon-high' });
  return { clock, store, runs, tails, pushes, worker, device, session, get tail() { return tails.at(-1); } };
}

// 0.18.0: a started turn is also announced as `history` (running), like a turn the hub starts.
async function started(h, text = 'go') {
  const ws = new FakeWs();
  h.worker.attach(ws, h.device, h.store.get(h.session.id));
  ws.say({ type: 'user', text });
  await flush();
  return ws;
}

test('attach sends the stored history first, with the running flag', () => {
  const h = harness();
  h.store.append(h.session.id, { type: 'user', text: 'earlier' });
  const ws = new FakeWs();
  h.worker.attach(ws, h.device, h.store.get(h.session.id));
  assert.deepEqual(ws.sent, [{ type: 'history', events: [{ type: 'user', text: 'earlier' }], running: false, pending: null }]);
});

test('a message starts a turn on the device with the prompt on stdin', async () => {
  const h = harness();
  await started(h, 'go');
  assert.equal(h.runs.length, 1);
  assert.deepEqual(h.runs[0].cmd, startTurnCommand(h.device, h.store.get(h.session.id), {}));
  assert.equal(h.runs[0].stdin, wrapUserMessage('go', 'gemini'));
  assert.deepEqual(h.tail.cmd, tailCommand(h.device, h.session.id, 0, {}));
  assert.equal(h.store.get(h.session.id).status, 'running');
  assert.deepEqual(h.store.read(h.session.id), [{ type: 'user', text: 'go', at: 1000 }]);
});

test('log lines become chat events, the transcript, and the stored offset', async () => {
  const h = harness();
  const ws = await started(h);
  const a = step(0, 'DONE', 'hi');
  const b = result('hi');
  h.tail.feed(a + b);
  assert.deepEqual(ws.sent.filter((m) => m.type !== 'history').map((m) => m.type), ['assistant', 'result']);
  assert.deepEqual(h.store.read(h.session.id).map((e) => e.type), ['user', 'assistant', 'result']);
  assert.equal(h.store.get(h.session.id).logOffset, Buffer.byteLength(a + b));
});

test('a result line saves the conversation id for the next turn', async () => {
  const h = harness();
  await started(h);
  h.tail.feed(result('hi'));
  assert.equal(h.store.get(h.session.id).conversationId, CID);
});

test('result.ms is measured by the hub, not taken from duration_seconds', async () => {
  const h = harness();
  const ws = await started(h);
  h.clock.nowMs += 3000;
  h.tail.feed(result('hi'));
  assert.equal(ws.sent.find((m) => m.type === 'result').ms, 3000);
});

test('cc_exit ends the turn: idle, tail killed, one push with the session title', async () => {
  const h = harness();
  await started(h);
  const tail = h.tail;
  tail.feed(result('hi') + EXIT(0));
  assert.equal(h.store.get(h.session.id).status, 'idle');
  assert.equal(tail.killed, true);
  await flush();
  assert.deepEqual(h.pushes, [{ title: 'fix it', body: '작업이 끝났어요.', url: `/machines/hub?session=${h.session.id}`, sessionId: h.session.id }]);
});

test('cc_exit with no result records a failed turn and pushes the failure', async () => {
  const h = harness();
  const ws = await started(h);
  h.tail.feed(EXIT(2));
  const last = ws.sent.at(-1);
  assert.equal(last.type, 'result');
  assert.equal(last.ok, false);
  assert.equal(last.text, 'The task exited with code 2 before finishing.');
  assert.equal(h.store.read(h.session.id).at(-1).text, last.text);
  await flush();
  assert.equal(h.pushes[0].body, '작업이 실패했어요: The task exited with code 2 before finishing.');
});

test('an oversized prompt closes the socket with 1009 and starts nothing', async () => {
  const h = harness();
  const ws = new FakeWs();
  h.worker.attach(ws, h.device, h.store.get(h.session.id));
  ws.say({ type: 'user', text: 'x'.repeat(70_000) });
  await flush();
  assert.equal(h.runs.length, 0);
  assert.equal(ws.closes[0].code, 1009);
});

test('a line split across two chunks, with multibyte text, is read once and counted in bytes', async () => {
  const h = harness();
  const ws = await started(h);
  const line = step(0, 'DONE', '안녕하세요');
  const bytes = Buffer.from(line);
  h.tail.stdout.emit('data', bytes.subarray(0, 40));
  h.tail.stdout.emit('data', bytes.subarray(40));
  assert.deepEqual(ws.sent.filter((m) => m.type !== 'history'), [{ type: 'assistant', text: '안녕하세요', at: h.clock.nowMs }]);
  assert.equal(h.store.get(h.session.id).logOffset, bytes.length);
});

test('Review Focus 1: resume after a restart replays nothing already stored and loses nothing after it', async () => {
  const h = harness();
  const line1 = step(0, 'ACTIVE', 'he');
  const line2 = step(0, 'DONE', 'llo');
  h.store.append(h.session.id, { type: 'user', text: 'go' });
  h.store.update(h.session.id, { status: 'running', turnOffset: 0, logOffset: Buffer.byteLength(line1), turnStartedAt: 1000 });
  h.worker.resume(h.device, h.store.get(h.session.id));
  assert.deepEqual(h.tail.cmd, tailCommand(h.device, h.session.id, 0, {}));
  const ws = new FakeWs();
  h.worker.attach(ws, h.device, h.store.get(h.session.id));
  h.tail.feed(line1 + line2 + result('hello'));
  assert.deepEqual(ws.sent.slice(1).map((m) => [m.type, m.text]), [['assistant_delta', 'llo'], ['assistant', 'hello'], ['result', 'hello']]);
  assert.deepEqual(h.store.read(h.session.id).map((e) => [e.type, e.text]), [['user', 'go'], ['assistant', 'hello'], ['result', 'hello']]);
  assert.equal(h.store.get(h.session.id).logOffset, Buffer.byteLength(line1 + line2 + result('hello')));
});

test('resume checks liveness at once', async () => {
  const h = harness({ runResult: () => ({ code: 0, stdout: 'alive\n' }) });
  h.store.update(h.session.id, { status: 'running', turnStartedAt: 1000 });
  h.worker.resume(h.device, h.store.get(h.session.id));
  await flush();
  assert.deepEqual(h.runs.map((r) => r.cmd), [aliveCommand(h.device, h.session.id, {})]);
});

test('Review Focus 2: device gone and no cc_exit → failed turn and a push after the grace', async () => {
  let alive = 'alive\n';
  const h = harness({ runResult: (cmd) => (cmd.args.at(-1).includes('has-session') ? { code: 0, stdout: alive } : { code: 0, stdout: '' }) });
  await started(h);
  alive = 'gone\n';
  h.clock.advance(60_000);
  await flush();
  assert.equal(h.store.get(h.session.id).status, 'running', 'waits for a late cc_exit');
  h.clock.advance(5_000);
  assert.equal(h.store.get(h.session.id).status, 'idle');
  assert.equal(h.store.read(h.session.id).at(-1).text, 'The task stopped without finishing. The device may have restarted.');
  await flush();
  assert.equal(h.pushes.length, 1);
});

test('Review Focus 2: a liveness check that cannot reach the device changes nothing', async () => {
  const h = harness({ runResult: (cmd) => (cmd.args.at(-1).includes('has-session') ? { code: 255, stdout: '' } : { code: 0, stdout: '' }) });
  await started(h);
  h.clock.advance(60_000);
  await flush();
  h.clock.advance(5_000);
  assert.equal(h.store.get(h.session.id).status, 'running');
  assert.equal(h.pushes.length, 0);
});

test('a tail that dies mid-turn is restarted from the current offset by the liveness tick', async () => {
  const h = harness({ runResult: () => ({ code: 0, stdout: 'alive\n' }) });
  await started(h);
  const a = step(0, 'DONE', 'hi');
  h.tail.feed(a);
  h.tail.emit('exit', 255);
  h.clock.advance(60_000);
  await flush();
  assert.equal(h.tails.length, 2);
  assert.deepEqual(h.tail.cmd, tailCommand(h.device, h.session.id, Buffer.byteLength(a), {}));
});

test('Review Focus 4: a slow subscriber is dropped with 4005, the other keeps receiving', async () => {
  const h = harness();
  const fast = await started(h);
  const slow = new FakeWs();
  h.worker.attach(slow, h.device, h.store.get(h.session.id));
  slow.bufferedAmount = 2 * 1024 * 1024;
  h.tail.feed(step(0, 'DONE', 'hi'));
  assert.deepEqual(slow.closes, [{ code: 4005, reason: 'client_too_slow' }]);
  assert.equal(fast.sent.at(-1).text, 'hi');
  h.tail.feed(result('hi'));
  assert.equal(fast.sent.at(-1).type, 'result');
});

test('stop kills the tmux session, ends the turn as Stopped, and does not push', async () => {
  const h = harness();
  const ws = await started(h);
  ws.say({ type: 'stop' });
  await flush();
  assert.deepEqual(h.runs.at(-1).cmd, stopCommand(h.device, h.session.id, {}));
  assert.equal(h.store.get(h.session.id).status, 'idle');
  assert.equal(ws.sent.at(-1).text, 'Stopped.');
  assert.equal(h.pushes.length, 0);
});

test('a failed start (run exits non-zero) ends the turn as failed and pushes', async () => {
  const h = harness({ runResult: () => ({ code: 1, stdout: '' }) });
  const ws = await started(h);
  assert.equal(h.tails.length, 0);
  assert.equal(h.store.get(h.session.id).status, 'idle');
  assert.equal(ws.sent.at(-1).text, 'The task could not start on the device.');
  assert.equal(h.pushes.length, 1);
});

test('notify throwing does not stop the worker', async () => {
  const h = harness({ notify: () => { throw new Error('push down'); } });
  await started(h);
  h.tail.feed(result('hi') + EXIT(0));
  assert.equal(h.store.get(h.session.id).status, 'idle');
});

test('remove stops reading, cleans the device and closes open sockets', async () => {
  const h = harness();
  const ws = await started(h);
  const tail = h.tail;
  await h.worker.remove(h.device, h.session.id);
  assert.equal(tail.killed, true);
  assert.match(h.runs.at(-1).cmd.args.at(-1), /rm -rf/);
  assert.equal(ws.closes.at(-1).code, 1000);
});

// ── Final review fixes ──────────────────────────────────────────────────────────
const isAlive = (cmd) => cmd.args.at(-1).includes('has-session');
const isStart = (cmd) => cmd.args.at(-1).includes('new-session');
const isKill = (cmd) => cmd.args.at(-1).includes('kill-session');

test('C1: a turn starts reading where the device log really ends, not where the hub last read', async () => {
  const h = harness({ runResult: (cmd) => (isStart(cmd) ? { code: 0, stdout: '   2306\n' } : { code: 0, stdout: '' }) });
  await started(h);
  assert.deepEqual(h.tail.cmd, tailCommand(h.device, h.session.id, 2306, {}));
  assert.equal(h.store.get(h.session.id).logOffset, 2306);
  assert.equal(h.store.get(h.session.id).turnOffset, 2306);
});

test('C1: liveness answering gone restarts a dead follower so a finished turn is read, not failed', async () => {
  let alive = 'alive\n';
  const h = harness({ runResult: (cmd) => (isAlive(cmd) ? { code: 0, stdout: alive } : { code: 0, stdout: '' }) });
  await started(h);
  h.tail.emit('exit', 255);
  alive = 'gone\n';
  h.clock.advance(60_000);
  await flush();
  assert.equal(h.tails.length, 2, 'follower restarted on gone');
  h.tail.feed(result('hi') + EXIT(0));
  h.clock.advance(5_000);
  assert.equal(h.store.read(h.session.id).at(-1).text, 'hi');
  await flush();
  assert.deepEqual(h.pushes.map((p) => p.body), ['작업이 끝났어요.']);
});

test('C1: a start reported as failed is stopped on the device, best effort', async () => {
  const h = harness({ runResult: (cmd) => (isStart(cmd) ? { code: -1, stdout: '' } : { code: 0, stdout: '' }) });
  await started(h);
  assert.ok(isKill(h.runs.at(-1).cmd), 'kill-session after a failed start');
});

test('C1/R4: stop while the start is in flight kills the turn once the start returns', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness();
  const kinds = [];
  const worker = createAgentWorker({
    store: h.store,
    run: async (cmd) => { kinds.push(isStart(cmd) ? 'start' : isKill(cmd) ? 'kill' : 'other'); if (isStart(cmd)) await gate; return { code: 0, stdout: '0\n' }; },
    spawn: () => new FakeChild(), notify: () => {}, now: () => 1, timers: h.clock,
  });
  const ws = new FakeWs();
  worker.attach(ws, h.device, h.store.get(h.session.id));
  ws.say({ type: 'user', text: 'go' });
  await flush();
  ws.say({ type: 'stop' });
  await flush();
  release();
  await flush(); await flush();
  assert.deepEqual(kinds, ['start', 'kill', 'kill']);
});

test('I1: a stop the device did not hear leaves the turn running', async () => {
  const h = harness({ runResult: (cmd) => (isKill(cmd) ? { code: 255, stdout: '' } : { code: 0, stdout: '' }) });
  const ws = await started(h);
  ws.say({ type: 'stop' });
  await flush();
  assert.equal(h.store.get(h.session.id).status, 'running');
  assert.equal(h.tail.killed, false);
});

test('I2: remove without a device still stops reading and closes sockets', async () => {
  const h = harness();
  const ws = await started(h);
  const tail = h.tail;
  const before = h.runs.length;
  await h.worker.remove(null, h.session.id);
  assert.equal(tail.killed, true);
  assert.equal(h.runs.length, before, 'no device command without a device');
  assert.equal(ws.closes.at(-1).code, 1000);
});

test('I2: a log line for a deleted session does not throw', async () => {
  const h = harness();
  await started(h);
  h.store.remove(h.session.id);
  assert.doesNotThrow(() => h.tail.feed(result('hi') + EXIT(0)));
});

test('I2: a message for a deleted session does not reject unhandled', async () => {
  const h = harness();
  const ws = new FakeWs();
  h.worker.attach(ws, h.device, h.store.get(h.session.id));
  h.store.remove(h.session.id);
  let unhandled = null;
  const on = (e) => { unhandled = e; };
  process.on('unhandledRejection', on);
  ws.say({ type: 'user', text: 'go' });
  ws.say({ type: 'stop' });
  await flush(); await flush();
  process.removeListener('unhandledRejection', on);
  assert.equal(unhandled, null);
});


test('I2: the push names its session so the hub can stay quiet for the home chat', async () => {
  const h = harness();
  await started(h);
  h.tail.feed(result('hi') + EXIT(0));
  await flush();
  assert.equal(h.pushes[0].sessionId, h.session.id);
});

test('startTurn stores at and sends the prepared input', async () => {
  const seen = [];
  const h = harness({ prepare: (s, text) => { seen.push({ events: h.store.read(s.id).length, text }); return `PRE ${text}`; } });
  await started(h, 'go');
  assert.deepEqual(seen, [{ events: 1, text: 'go' }]); // prepared after the user event is stored
  assert.equal(h.runs[0].stdin, wrapUserMessage('PRE go', 'gemini'));
  assert.deepEqual(h.store.read(h.session.id), [{ type: 'user', text: 'go', at: 1000 }]); // the chat keeps what was typed
});

test('prepare may drop the conversation before the turn starts', async () => {
  const h = harness({ prepare: (s, text) => { h.store.update(s.id, { conversationId: null }); return text; } });
  h.store.update(h.session.id, { conversationId: CID });
  await started(h, 'go');
  assert.doesNotMatch(h.runs[0].cmd.args.at(-1), /--conversation/);
});

test('settingsFor picks the settings per session', async () => {
  const h = harness({ settingsFor: (s) => (s.id === 'nobody' ? 'X' : '{"permissions":{"allow":["mcp(hub/*)"]}}') });
  await started(h, 'go');
  assert.match(h.runs[0].cmd.args.at(-1), /mcp\(hub\/\*\)/);
});

test('post stores and broadcasts', async () => {
  const h = harness();
  const ws = new FakeWs();
  h.worker.attach(ws, h.device, h.store.get(h.session.id));
  h.worker.post(h.session.id, { type: 'morning', text: '좋은 아침이에요.', at: 5 });
  assert.deepEqual(h.store.read(h.session.id), [{ type: 'morning', text: '좋은 아침이에요.', at: 5 }]);
  assert.deepEqual(ws.sent.at(-1), { type: 'morning', text: '좋은 아침이에요.', at: 5 });
});

test('afterTurn true suppresses the end push; false keeps it', async () => {
  for (const handled of [true, false]) {
    const seen = [];
    const h = harness({ afterTurn: async (s, final) => { seen.push({ id: s.id, ok: final.ok }); return handled; } });
    await started(h);
    h.tail.feed(result('hi') + EXIT(0));
    await flush();
    assert.deepEqual(seen, [{ id: h.session.id, ok: true }]);
    assert.equal(h.pushes.length, handled ? 0 : 1);
  }
});

test('afterTurn does not run for a stopped turn', async () => {
  let calls = 0;
  const h = harness({ afterTurn: async () => { calls += 1; return false; } });
  const ws = await started(h);
  ws.say({ type: 'stop' });
  await flush();
  assert.equal(calls, 0);
});

test('afterTurn throwing still sends the end push', async () => {
  const h = harness({ afterTurn: async () => { throw new Error('ssh down'); } });
  await started(h);
  h.tail.feed(result('hi') + EXIT(0));
  await flush();
  assert.equal(h.pushes.length, 1);
});

test('Final: settingsFor gets the device the turn runs on', async () => {
  const seen = [];
  const h = harness({ settingsFor: (s, device) => { seen.push(device?.id); return undefined; } });
  await started(h);
  assert.deepEqual(seen, ['hub']);
});

test('Final: a turn the hub starts (a new task) shows in an already open chat, as running', async () => {
  const h = harness();
  const ws = new FakeWs();
  h.worker.attach(ws, h.device, h.store.get(h.session.id));
  assert.equal(h.worker.send(h.device, h.session.id, 'first'), true);
  assert.deepEqual(ws.sent.at(-1), { type: 'history', events: [{ type: 'user', text: 'first', at: 1000 }], running: true, pending: null });
});

test('stored turn events carry the time the hub saw them', async () => {
  const h = harness();
  await started(h);
  h.clock.nowMs = 5000;
  h.tail.feed(step(0, 'DONE', 'hi') + result('hi'));
  const after = h.store.read(h.session.id).slice(1);
  assert.ok(after.length >= 2);
  for (const e of after) assert.equal(e.at, 5000, e.type);
});

// ── 0.18.0: nothing is refused for being busy; it waits on `pending` and drain starts it ─────────
const endTurn = async (h) => { h.tail.feed(result('ok') + EXIT(0)); await flush(); };
// One agy per device, as workspaceBusy does for the workspace.
const oneAtATime = (store) => (s) => store.running().some((r) => r.id !== s.id && r.deviceId === s.deviceId);

test('a second message while a turn runs is kept as pending and sent when the turn ends', async () => {
  const h = harness();
  const ws = await started(h);
  ws.say({ type: 'user', text: 'again' });
  await flush();
  assert.equal(h.runs.length, 1);
  assert.equal(h.store.get(h.session.id).pending, 'again');
  assert.deepEqual(ws.sent.at(-1), { type: 'history', events: h.store.read(h.session.id), running: true, pending: 'again' });
  assert.ok(!ws.sent.some((m) => m.type === 'status' && m.state === 'busy'));
  await endTurn(h);
  assert.equal(h.runs.filter((r) => r.stdin != null && r.stdin !== '').length >= 2, true);
  assert.equal(h.runs.find((r, i) => i > 0 && r.stdin === wrapUserMessage('again', 'gemini')) != null, true);
  assert.equal(h.store.get(h.session.id).pending, null);
  assert.equal(h.store.get(h.session.id).status, 'running');
});

test('two messages while running join with a blank line; pendingAt keeps the first time', async () => {
  const h = harness();
  const ws = await started(h);
  h.clock.nowMs = 2000;
  ws.say({ type: 'user', text: 'a' });
  h.clock.nowMs = 3000;
  ws.say({ type: 'user', text: 'b' });
  await flush();
  const s = h.store.get(h.session.id);
  assert.equal(s.pending, 'a\n\nb');
  assert.equal(s.pendingAt, 2000);
});

test('busy(session) keeps the message; drain starts it once free', async () => {
  let free = false;
  const h = harness({ busy: () => !free });
  assert.equal(h.worker.send(h.device, h.session.id, 'go'), true);
  await flush();
  assert.equal(h.runs.length, 0);
  assert.equal(h.store.get(h.session.id).pending, 'go');
  free = true;
  h.worker.drain();
  await flush();
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].stdin, wrapUserMessage('go', 'gemini'));
  assert.equal(h.store.get(h.session.id).pending, null);
});

test('send is false only for a session that does not exist', () => {
  const h = harness();
  assert.equal(h.worker.send(h.device, 'nope', 'go'), false);
});

test('drain starts only the oldest waiting session when the slot frees', async () => {
  let store;
  const h = harness({ busy: (s) => oneAtATime(store)(s) });
  store = h.store;
  const b = store.create({ deviceId: 'hub', title: 'b', provider: 'gemini' });
  const c = store.create({ deviceId: 'hub', title: 'c', provider: 'gemini' });
  await started(h);
  h.clock.nowMs = 2000;
  h.worker.send(h.device, b.id, 'for b');
  h.clock.nowMs = 3000;
  h.worker.send(h.device, c.id, 'for c');
  await flush();
  assert.equal(store.get(b.id).pending, 'for b');
  assert.equal(store.get(c.id).pending, 'for c');
  await endTurn(h);
  assert.equal(store.get(b.id).status, 'running');
  assert.equal(store.get(b.id).pending, null);
  assert.equal(store.get(c.id).status, 'starting');
  assert.equal(store.get(c.id).pending, 'for c');
});

test('cancel clears pending; nothing starts', async () => {
  const h = harness();
  const ws = await started(h);
  ws.say({ type: 'user', text: 'again' });
  ws.say({ type: 'cancel' });
  await flush();
  assert.equal(h.store.get(h.session.id).pending, null);
  assert.deepEqual(ws.sent.at(-1), { type: 'history', events: h.store.read(h.session.id), running: true, pending: null });
  await endTurn(h);
  assert.equal(h.store.get(h.session.id).status, 'idle');
});

test('remove of a waiting session drops it and the next one moves up', async () => {
  let store;
  const h = harness({ busy: (s) => oneAtATime(store)(s) });
  store = h.store;
  const b = store.create({ deviceId: 'hub', title: 'b', provider: 'gemini' });
  const c = store.create({ deviceId: 'hub', title: 'c', provider: 'gemini' });
  await started(h);
  h.worker.send(h.device, b.id, 'for b');
  h.clock.nowMs += 1;
  h.worker.send(h.device, c.id, 'for c');
  await h.worker.remove(h.device, b.id);
  store.remove(b.id);
  await endTurn(h);
  assert.equal(store.get(c.id).status, 'running');
});

test('drain(devices) starts a pending session the worker never saw (after a hub restart)', async () => {
  const h = harness();
  h.store.update(h.session.id, { pending: 'left over', pendingAt: 5 });
  h.worker.drain([h.device]);
  await flush();
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].stdin, wrapUserMessage('left over', 'gemini'));
});

test('a waiting session on an unknown device stays waiting; one on a known device still starts', async () => {
  const h = harness();
  const lost = h.store.create({ deviceId: 'gone', title: 'lost', provider: 'gemini' });
  h.store.update(lost.id, { pending: 'x', pendingAt: 1 });
  h.store.update(h.session.id, { pending: 'y', pendingAt: 2 });
  assert.doesNotThrow(() => h.worker.drain([h.device]));
  await flush();
  assert.equal(h.store.get(lost.id).pending, 'x');
  assert.equal(h.store.get(h.session.id).status, 'running');
});

test('endTurn records turnEndedAt', async () => {
  const h = harness();
  await started(h);
  h.clock.nowMs = 7777;
  await endTurn(h);
  assert.equal(h.store.get(h.session.id).turnEndedAt, 7777);
});

// ── Final review fixes ──────────────────────────────────────────────────────────
test('Final: deleting the running session starts the next waiting one', async () => {
  let store;
  const h = harness({ busy: (s) => oneAtATime(store)(s) });
  store = h.store;
  const b = store.create({ deviceId: 'hub', title: 'b', provider: 'gemini' });
  await started(h);
  h.worker.send(h.device, b.id, 'for b');
  await flush();
  assert.equal(store.get(b.id).pending, 'for b');
  await h.worker.remove(h.device, h.session.id);
  store.remove(h.session.id);
  await flush();
  assert.equal(store.get(b.id).status, 'running');
});

test('Final: a session being deleted cannot start while the delete waits for its device', async () => {
  let store;
  const h = harness({ busy: (s) => oneAtATime(store)(s) });
  store = h.store;
  const b = store.create({ deviceId: 'hub', title: 'b', provider: 'gemini' });
  await started(h);
  h.worker.send(h.device, b.id, 'for b');
  let give;
  const removing = h.worker.remove(new Promise((r) => { give = r; }), b.id);
  await endTurn(h); // the running turn ends while the delete is still finding b's device
  assert.notEqual(store.get(b.id).status, 'running');
  assert.equal(store.get(b.id).pending, null);
  give(h.device);
  await removing;
});

test('Final: a task own first instruction goes before a follow-up typed while it was prepared', async () => {
  const h = harness({ busy: (s) => !s.baseSha });
  h.worker.send(h.device, h.session.id, 'also run the tests');
  h.store.update(h.session.id, { baseSha: 'f'.repeat(40) });
  h.worker.send(h.device, h.session.id, 'fix the login bug', { first: true });
  await flush();
  assert.equal(h.runs[0].stdin, wrapUserMessage('fix the login bug\n\nalso run the tests', 'gemini'));
});

test('Final: a task that can never take a turn (prep failed) does not keep a message waiting forever', async () => {
  const h = harness();
  h.store.update(h.session.id, { status: 'error' });
  const t = h.store.create({ deviceId: 'hub', title: 't', provider: 'gemini', repo: 'o/r' });
  h.store.update(t.id, { status: 'error', baseSha: null });
  const ws = new FakeWs();
  h.worker.attach(ws, h.device, h.store.get(t.id));
  ws.say({ type: 'user', text: '다시 해 줘' });
  await flush();
  assert.equal(h.store.get(t.id).pending, null);
  assert.equal(h.worker.send(h.device, t.id, 'x'), false);
  assert.deepEqual(ws.sent.at(-1), { type: 'history', events: [], running: false, pending: null });
});
