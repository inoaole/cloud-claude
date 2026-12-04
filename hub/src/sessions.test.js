import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import { openDb } from './db.js';
import { createSessionStore, previewOf } from './sessions.js';
import { listedSessions } from './sessions.js';

let store;
beforeEach(() => { store = createSessionStore(openDb(':memory:')); });
const createSession = (...a) => store.create(...a);
const listSessions = (...a) => store.list(...a);
const getSession = (...a) => store.get(...a);
const setStatus = (...a) => store.setStatus(...a);
const removeSession = (...a) => store.remove(...a);
const appendEvent = (...a) => store.append(...a);
const getTranscript = (...a) => store.read(...a);

test('session snapshots its Gemini provider and model', () => {
  const s = createSession({ deviceId: 'hub', provider: 'gemini', model: 'gemini-4-neon-high' });
  assert.equal(s.provider, 'gemini');
  assert.equal(s.model, 'gemini-4-neon-high');
  assert.equal(createSession({ deviceId: 'hub' }).provider, 'claude');
  assert.throws(() => createSession({ deviceId: 'hub', provider: 'shell' }), /provider/);
});

test('createSession: defaults + agent kind + starting status', () => {
  const s = createSession({ deviceId: 'macbook-pro', cwd: '/Users/dev/proj' }, 1000);
  assert.equal(s.deviceId, 'macbook-pro');
  assert.equal(s.kind, 'agent');
  assert.equal(s.status, 'starting');
  assert.equal(s.cwd, '/Users/dev/proj');
  assert.equal(s.title, '/Users/dev/proj'); // falls back to cwd
  assert.ok(s.id && getSession(s.id));
});

test('createSession: requires deviceId', () => {
  assert.throws(() => createSession({ cwd: '/x' }), /deviceId required/);
});

test('listSessions: filters by device, newest first', () => {
  createSession({ deviceId: 'a' }, 1);
  createSession({ deviceId: 'b' }, 2);
  const a2 = createSession({ deviceId: 'a' }, 3);
  assert.equal(listSessions().length, 3);
  const forA = listSessions('a');
  assert.deepEqual(forA.map((s) => s.id), [a2.id, listSessions('a')[1].id]); // newest first
  assert.equal(forA.length, 2);
});

test('setStatus: valid transitions, rejects garbage', () => {
  const s = createSession({ deviceId: 'a' });
  setStatus(s.id, 'running');
  assert.equal(getSession(s.id).status, 'running');
  assert.throws(() => setStatus(s.id, 'bogus'), /bad status/);
});

test('removeSession: returns the removed, then gone', () => {
  const s = createSession({ deviceId: 'a' });
  assert.equal(removeSession(s.id).id, s.id);
  assert.equal(getSession(s.id), null);
  assert.equal(removeSession('nope'), null);
});

// ── Transcript (agent chat survives leaving the app) ──────────────────────────

test('appendEvent + getTranscript: replayable events, oldest first', () => {
  const s = createSession({ deviceId: 'mac' });
  appendEvent(s.id, { type: 'user', text: 'run the tests' });
  appendEvent(s.id, { type: 'assistant', text: 'sure' });
  appendEvent(s.id, { type: 'result', ok: true, ms: 12 });

  const log = getTranscript(s.id);
  assert.deepEqual(log.map((e) => e.type), ['user', 'assistant', 'result']);
  assert.equal(log[0].text, 'run the tests');
});

test('appendEvent: assistant_delta is not stored', () => {
  // The `assistant` event that follows carries the same text in full; storing
  // every token would multiply the log ~100x to replay a duplicate.
  const s = createSession({ deviceId: 'mac' });
  assert.equal(appendEvent(s.id, { type: 'assistant_delta', text: 'he' }), null);
  appendEvent(s.id, { type: 'assistant', text: 'hello' });
  assert.deepEqual(getTranscript(s.id).map((e) => e.type), ['assistant']);
});

test('appendEvent: bounded so one session cannot eat the hub', () => {
  const s = createSession({ deviceId: 'mac' });
  for (let i = 0; i < 700; i += 1) appendEvent(s.id, { type: 'assistant', text: `m${i}` });
  const log = getTranscript(s.id);
  assert.equal(log.length, 500);
  assert.equal(log[log.length - 1].text, 'm699');  // newest kept
  assert.equal(log[0].text, 'm200');               // oldest dropped
});

test('appendEvent: a huge tool result is truncated in the transcript', () => {
  const s = createSession({ deviceId: 'mac' });
  appendEvent(s.id, { type: 'tool_result', id: 't1', ok: true, output: 'x'.repeat(20000) });
  const stored = getTranscript(s.id)[0];
  assert.ok(stored.output.length < 20000);
  assert.match(stored.output, /truncated in transcript/);
});

test('getTranscript: unknown session is empty, not an error', () => {
  assert.deepEqual(getTranscript('nope'), []);
});

test('the transcript outlives the child but not an explicit kill', () => {
  // The claude child is killed 45s after the socket detaches. The chat must
  // still be there when the user comes back — that is the whole point.
  const s = createSession({ deviceId: 'mac' });
  appendEvent(s.id, { type: 'assistant', text: 'still here' });
  setStatus(s.id, 'exited');
  assert.equal(getTranscript(s.id).length, 1);

  removeSession(s.id);
  assert.deepEqual(getTranscript(s.id), []);
});

test('sessions and transcripts survive reopening the database file', () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'cc-')), 't.db');
  const a = createSessionStore(openDb(file));
  const s = a.create({ deviceId: 'hub', provider: 'gemini', model: 'm' });
  a.append(s.id, { type: 'user', text: 'hi' });
  a.update(s.id, { status: 'running', logOffset: 42, conversationId: 'c' });
  const b = createSessionStore(openDb(file));
  assert.equal(b.get(s.id).logOffset, 42);
  assert.equal(b.get(s.id).conversationId, 'c');
  assert.deepEqual(b.read(s.id), [{ type: 'user', text: 'hi' }]);
  assert.deepEqual(b.running().map((x) => x.id), [s.id]);
});

test('update ignores fields it does not own', () => {
  const st = createSessionStore(openDb(':memory:'));
  const s = st.create({ deviceId: 'hub' });
  st.update(s.id, { deviceId: 'other', title: 'x', logOffset: 7 });
  assert.equal(st.get(s.id).deviceId, 'hub');
  assert.equal(st.get(s.id).logOffset, 7);
});

test('list() carries lastResultOk: true, false, or null with no result yet', () => {
  const a = store.create({ deviceId: 'hub' }, 1);
  const b = store.create({ deviceId: 'hub' }, 2);
  const c = store.create({ deviceId: 'hub' }, 3);
  store.append(a.id, { type: 'result', ok: true });
  store.append(b.id, { type: 'result', ok: true });
  store.append(b.id, { type: 'user', text: 'again' });
  store.append(b.id, { type: 'result', ok: false, text: 'x' });
  const byId = Object.fromEntries(store.list().map((s) => [s.id, s.lastResultOk]));
  assert.deepEqual([byId[a.id], byId[b.id], byId[c.id]], [true, false, null]);
});

test('create keeps askPush and baseSha; diff round-trips as an object', () => {
  const s = store.create({ deviceId: 'd', cwd: '/r', provider: 'gemini', askPush: false, baseSha: 'a'.repeat(40) });
  assert.equal(s.askPush, false);
  assert.equal(s.baseSha, 'a'.repeat(40));
  assert.equal(s.diff, null);
  assert.deepEqual(store.update(s.id, { diff: { files: 2, ins: 10, del: 3 } }).diff, { files: 2, ins: 10, del: 3 });
  assert.equal(store.create({ deviceId: 'd', provider: 'gemini' }).askPush, true);
});

test('previewOf: last three lines from commands, file edits and output', () => {
  const ev = [
    { type: 'user', text: 'x' },
    { type: 'tool_use', name: 'run_command', input: { CommandLine: 'npm test -- Settings' } },
    { type: 'tool_result', ok: true, output: 'a\n✓ 7 passed\n' },
    { type: 'tool_use', name: 'replace_file_content', input: { TargetFile: '/r/src/Settings.tsx' } },
  ];
  assert.deepEqual(previewOf(ev), ['$ npm test -- Settings', '✓ 7 passed', '› Settings.tsx']);
  assert.deepEqual(previewOf([{ type: 'assistant', text: 'first\nsecond' }, { type: 'tool_use', name: 'x', input: {} }]), ['first', '› x']);
  assert.equal(previewOf([{ type: 'assistant', text: 'y'.repeat(200) }])[0].length, 80);
});

test('list adds preview to running sessions only', () => {
  const a = store.create({ deviceId: 'd', provider: 'gemini' });
  const b = store.create({ deviceId: 'd', provider: 'gemini' });
  store.update(a.id, { status: 'running' });
  store.append(a.id, { type: 'assistant', text: 'working' });
  store.append(b.id, { type: 'assistant', text: 'done' });
  const byId = Object.fromEntries(store.list().map((s) => [s.id, s]));
  assert.deepEqual(byId[a.id].preview, ['working']);
  assert.equal(byId[b.id].preview, undefined);
});

test('repo round-trips on the session', () => {
  assert.equal(store.create({ deviceId: 'w', cwd: '/w/r-x', provider: 'gemini', repo: 'o/r' }).repo, 'o/r');
  assert.equal(store.create({ deviceId: 'w', provider: 'gemini' }).repo, null);
});

test('a stock ask keeps its kind; the app list leaves it out unless asked', () => {
  const db = openDb(':memory:');
  const store = createSessionStore(db);
  const k = store.create({ deviceId: 'workspace', provider: 'gemini', kind: 'stock', title: 'NVDA 묻기', cwd: '/home/ccworker/ask/x' });
  const t = store.create({ deviceId: 'workspace', provider: 'gemini', title: 'task', repo: 'o/r' });
  assert.equal(store.get(k.id).kind, 'stock');
  assert.equal(store.get(t.id).kind, 'agent');
  assert.deepEqual(listedSessions(store.list(), undefined).map((s) => s.id), [t.id]);
  assert.deepEqual(listedSessions(store.list(), 'stock').map((s) => s.id), [k.id]);
  assert.equal(store.list().length, 2); // the busy rule still sees both
});

test('pending, pendingAt and turnEndedAt start null and round-trip (0.18.0)', () => {
  const s = store.create({ deviceId: 'hub', title: 't', provider: 'gemini' });
  assert.equal(s.pending, null);
  assert.equal(s.pendingAt, null);
  assert.equal(s.turnEndedAt, null);
  const u = store.update(s.id, { pending: 'a', pendingAt: 5, turnEndedAt: 9 });
  assert.deepEqual([u.pending, u.pendingAt, u.turnEndedAt], ['a', 5, 9]);
  assert.equal(store.update(s.id, { pending: null }).pending, null);
});
