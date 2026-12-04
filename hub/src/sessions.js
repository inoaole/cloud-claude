// Agent session registry and chat transcript, kept in SQLite so both survive a hub restart.
// A Gemini session's turns run in tmux on the device (worker.js); this file only records what
// exists, where the hub stopped reading the device's log, and the replayable chat.
import crypto from 'node:crypto';
import { assertAgentProvider } from './agent.js';

const STATUSES = new Set(['starting', 'running', 'idle', 'exited', 'error']);
const MAX_EVENTS = 500;
const MAX_FIELD_CHARS = 4096;
// Only these move after creation; everything else is the session's identity.
const UPDATABLE = {
  status: 'status',
  conversationId: 'conversation_id',
  logOffset: 'log_offset',
  turnOffset: 'turn_offset',
  turnStartedAt: 'turn_started_at',
  model: 'model', // the home session follows HOME_AGENT_MODEL
  baseSha: 'base_sha',
  diff: 'diff', // {files, ins, del}, stored as JSON
  pending: 'pending', // 0.18.0: text waiting for its turn (worker.drain starts it)
  pendingAt: 'pending_at',
  turnEndedAt: 'turn_ended_at',
};
const PREVIEW_LINES = 3;
const PREVIEW_CHARS = 80;

/** Trim the unbounded fields. Live delivery keeps the full text; only the stored copy shrinks. */
function bound(evt) {
  const out = { ...evt };
  for (const field of ['output', 'text']) {
    const v = out[field];
    if (typeof v === 'string' && v.length > MAX_FIELD_CHARS) {
      out[field] = `${v.slice(0, MAX_FIELD_CHARS)}\n… (truncated in transcript)`;
    }
  }
  return out;
}

// The `ok` of the session's newest `result` event (null when it has none yet), for the code tab.
const LAST_OK = `(SELECT json_extract(event, '$.ok') FROM transcript_events t
  WHERE t.session_id = s.id AND json_extract(t.event, '$.type') = 'result' ORDER BY seq DESC LIMIT 1) AS last_ok`;

const lastLine = (t) => String(t ?? '').split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
const firstLine = (t) => String(t ?? '').split('\n').map((l) => l.trim()).find(Boolean);

/** The code tab's "terminal" for a running task: its last few steps, one line each. */
export function previewOf(events) {
  const lines = [];
  for (const e of events) {
    let line;
    if (e.type === 'tool_use') {
      const input = e.input && typeof e.input === 'object' ? e.input : {};
      const cmd = input.CommandLine ?? input.command;
      if (typeof cmd === 'string') line = `$ ${cmd}`;
      else {
        const first = Object.values(input).find((v) => typeof v === 'string');
        line = `› ${first ? first.split('/').pop() : e.name}`;
      }
    } else if (e.type === 'tool_result') line = lastLine(e.output);
    else if (e.type === 'assistant') line = firstLine(e.text);
    if (line) lines.push(line.slice(0, PREVIEW_CHARS));
  }
  return lines.slice(-PREVIEW_LINES);
}

const parseDiff = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };

const toSession = (r) => r && ({
  id: r.id,
  deviceId: r.device_id,
  kind: r.kind ?? 'agent',
  title: r.title,
  cwd: r.cwd,
  provider: r.provider,
  model: r.model,
  status: r.status,
  conversationId: r.conversation_id,
  logOffset: r.log_offset,
  turnOffset: r.turn_offset,
  turnStartedAt: r.turn_started_at,
  createdAt: r.created_at,
  askPush: r.ask_push == null ? true : Boolean(r.ask_push),
  baseSha: r.base_sha ?? null,
  diff: parseDiff(r.diff),
  repo: r.repo ?? null,
  pending: r.pending ?? null,
  pendingAt: r.pending_at ?? null,
  turnEndedAt: r.turn_ended_at ?? null,
  ...(r.last_ok !== undefined ? { lastResultOk: r.last_ok == null ? null : Boolean(r.last_ok) } : {}),
});

/** What the app lists: stock asks only when asked for by kind, everything else otherwise. The full
    list (store.list) still holds both, because the workspace's one-at-a-time rule counts asks. */
export function listedSessions(sessions, kind) {
  return sessions.filter((s) => (kind === 'stock' ? s.kind === 'stock' : s.kind !== 'stock'));
}

/** The session store over an opened db (see openDb). */
export function createSessionStore(db) {
  const q = {
    insert: db.prepare(`INSERT INTO agent_sessions (id, device_id, title, cwd, provider, model, status, created_at, ask_push, base_sha, repo, kind)
      VALUES (@id, @deviceId, @title, @cwd, @provider, @model, 'starting', @createdAt, @askPush, @baseSha, @repo, @kind)`),
    tail: db.prepare('SELECT event FROM transcript_events WHERE session_id = ? ORDER BY seq DESC LIMIT 12'),
    get: db.prepare('SELECT * FROM agent_sessions WHERE id = ?'),
    all: db.prepare(`SELECT s.*, ${LAST_OK} FROM agent_sessions s ORDER BY created_at DESC, rowid DESC`),
    byDevice: db.prepare(`SELECT s.*, ${LAST_OK} FROM agent_sessions s WHERE device_id = ? ORDER BY created_at DESC, rowid DESC`),
    running: db.prepare("SELECT * FROM agent_sessions WHERE status = 'running' ORDER BY created_at"),
    delSession: db.prepare('DELETE FROM agent_sessions WHERE id = ?'),
    delEvents: db.prepare('DELETE FROM transcript_events WHERE session_id = ?'),
    nextSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM transcript_events WHERE session_id = ?'),
    addEvent: db.prepare('INSERT INTO transcript_events (session_id, seq, event) VALUES (?, ?, ?)'),
    trim: db.prepare('DELETE FROM transcript_events WHERE session_id = ? AND seq <= ?'),
    read: db.prepare('SELECT event FROM transcript_events WHERE session_id = ? ORDER BY seq'),
  };

  const get = (id) => toSession(q.get.get(id)) || null;

  function create({ deviceId, cwd, title, provider = 'claude', model = null, askPush = true, baseSha = null, repo = null, kind = 'agent' } = {}, now = Date.now()) {
    if (!deviceId) throw new Error('deviceId required');
    assertAgentProvider(provider);
    const id = crypto.randomBytes(6).toString('base64url');
    q.insert.run({ id, deviceId, title: title || cwd || deviceId, cwd: cwd || null, provider, model, createdAt: now, askPush: askPush ? 1 : 0, baseSha, repo, kind });
    return get(id);
  }

  function update(id, patch) {
    if (patch.status != null && !STATUSES.has(patch.status)) throw new Error(`bad status: ${patch.status}`);
    const keys = Object.keys(patch).filter((k) => k in UPDATABLE);
    if (keys.length) {
      db.prepare(`UPDATE agent_sessions SET ${keys.map((k) => `${UPDATABLE[k]} = @${k}`).join(', ')} WHERE id = @id`)
        .run({ ...Object.fromEntries(keys.map((k) => [k, k === 'diff' && patch[k] != null ? JSON.stringify(patch[k]) : patch[k]])), id });
    }
    return get(id);
  }

  /** Append one replayable event. Returns the stored event, or null if skipped. */
  const append = db.transaction((sessionId, evt) => {
    // `assistant_delta` is the token stream; the `assistant` event that follows carries the same text.
    if (!sessionId || !evt || evt.type === 'assistant_delta') return null;
    const stored = bound(evt);
    const { seq } = q.nextSeq.get(sessionId);
    q.addEvent.run(sessionId, seq, JSON.stringify(stored));
    if (seq > MAX_EVENTS) q.trim.run(sessionId, seq - MAX_EVENTS);
    return stored;
  });

  return {
    create,
    get,
    update,
    list: (deviceId) => (deviceId ? q.byDevice.all(deviceId) : q.all.all()).map(toSession).map((s) => (s.status !== 'running' ? s
      : { ...s, preview: previewOf(q.tail.all(s.id).reverse().map((r) => JSON.parse(r.event))) })),
    running: () => q.running.all().map(toSession),
    setStatus: (id, status) => {
      if (!STATUSES.has(status)) throw new Error(`bad status: ${status}`);
      return update(id, { status });
    },
    /** Remove a session and its transcript (the caller stops its work first). */
    remove: db.transaction((id) => {
      const s = get(id);
      q.delEvents.run(id);
      q.delSession.run(id);
      return s;
    }),
    append,
    read: (sessionId) => q.read.all(sessionId).map((r) => JSON.parse(r.event)),
  };
}
