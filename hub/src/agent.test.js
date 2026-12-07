import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRelayLimiter } from './relay-limits.js';
import { openDb } from './db.js';
import { createSessionStore } from './sessions.js';
import {
  AGENT_BLOCKED_MS,
  AGENT_DRAIN_POLL_MS,
  AGENT_FRAME_BYTES,
  AGENT_GRACE_MS,
  AGENT_HIGH_WATER_BYTES,
  AGENT_IDLE_MS,
  AGENT_LOW_WATER_BYTES,
  AGENT_OUTPUT_BYTES,
  AGENT_PROMPT_BYTES,
  agentPromptFits,
  assertCwd,
  buildAgentCommand,
  createAgentBridge,
  isTurnInFlight,
  mapEvent,
  queueAgentMessage,
  wrapUserMessage,
  deviceCommand,
} from './agent.js';

test('agentPromptFits caps UTF-8 bytes at the exact boundary', () => {
  assert.equal(AGENT_PROMPT_BYTES, 65_536);
  assert.equal(agentPromptFits('a'.repeat(65_536)), true);
  assert.equal(agentPromptFits('a'.repeat(65_537)), false);
  assert.equal(agentPromptFits('😀'.repeat(16_384)), true);
  assert.equal(agentPromptFits(`${'😀'.repeat(16_384)}a`), false);
  assert.equal(agentPromptFits('😀'.repeat(20_000)), false);
  assert.equal(agentPromptFits(null), false);
});

test('queueAgentMessage never drops and signals pause at high water', () => {
  const b = { ws: null, buf: [], bufferedBytes: 0, outputBytes: 0 };
  assert.equal(queueAgentMessage(b, '1234', { highWaterBytes: 4, outputBytes: 100 }), 'pause');
  assert.deepEqual(b.buf, ['1234']);
  assert.equal(b.bufferedBytes, 4);
  assert.equal(b.outputBytes, 4);
  assert.equal(queueAgentMessage(b, '5', { highWaterBytes: 100, outputBytes: 100 }), 'queued');
  assert.deepEqual(b.buf, ['1234', '5']);
  assert.equal(b.bufferedBytes, 5);
  assert.equal(b.outputBytes, 5);
});

test('queueAgentMessage accounts serialized UTF-8 bytes and preserves ordered messages', () => {
  const b = { ws: null, buf: [], bufferedBytes: 0, outputBytes: 0 };
  assert.equal(queueAgentMessage(b, '😀', { highWaterBytes: 100, outputBytes: 100 }), 'queued');
  assert.equal(queueAgentMessage(b, 'é', { highWaterBytes: 100, outputBytes: 100 }), 'queued');
  assert.deepEqual(b.buf, ['😀', 'é']);
  assert.equal(b.bufferedBytes, 6);
  assert.equal(b.outputBytes, 6);
});

test('queueAgentMessage reports output cap without appending over-limit data', () => {
  const b = { ws: null, buf: ['old'], bufferedBytes: 3, outputBytes: 7 };
  assert.equal(queueAgentMessage(b, '😀', { highWaterBytes: 100, outputBytes: 10 }), 'output_limit');
  assert.deepEqual(b.buf, ['old']);
  assert.equal(b.bufferedBytes, 3);
  assert.equal(b.outputBytes, 7);
});

class FakeClock {
  nowMs = 0;
  nextId = 1;
  tasks = new Map();

  setTimeout = (fn, delay = 0) => {
    const handle = {
      id: this.nextId++,
      unrefed: false,
      unref() { this.unrefed = true; return this; },
    };
    this.tasks.set(handle.id, { at: this.nowMs + delay, fn, handle });
    return handle;
  };

  clearTimeout = (handle) => this.tasks.delete(handle?.id ?? handle);

  advance(ms) {
    const target = this.nowMs + ms;
    let executions = 0;
    while (true) {
      const next = [...this.tasks.values()]
        .filter(({ at }) => at <= target)
        .sort((a, b) => a.at - b.at || a.handle.id - b.handle.id)[0];
      if (!next) break;
      assert.ok(executions++ < 10_000, 'fake timer loop did not settle');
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
  terminated = false;

  send(data) {
    if (this.readyState !== this.OPEN) throw new Error('closed');
    const message = JSON.parse(String(data));
    this.sent.push(message);
    this.emit('sent', message);
  }

  close(code, reason) {
    this.closes.push({ code, reason });
    if (this.readyState !== this.OPEN) return;
    this.readyState = 3;
    this.emit('close', code, reason);
  }

  terminate() {
    this.terminated = true;
    this.readyState = 3;
  }

  receive(value) {
    this.emit('message', typeof value === 'string' || Buffer.isBuffer(value)
      ? value
      : JSON.stringify(value));
  }

  closeFromClient() {
    this.readyState = 3;
    this.emit('close', 1006, '');
  }
}

class ThrowingCloseWs extends FakeWs {
  close(code, reason) {
    this.closes.push({ code, reason });
    throw new Error('close failed');
  }
}

class FailingListenerWs extends FakeWs {
  registrations = 0;

  constructor(failAt) {
    super();
    this.failAt = failAt;
  }

  on(event, listener) {
    this.registrations += 1;
    if (this.registrations === this.failAt) throw new Error('listener registration failed');
    return super.on(event, listener);
  }
}

class FakeReadable extends EventEmitter {
  paused = false;
  pauseCalls = 0;
  resumeCalls = 0;
  throwPause = false;
  throwResume = false;

  pause() {
    this.pauseCalls += 1;
    if (this.throwPause) throw new Error('pause failed');
    this.paused = true;
  }

  resume() {
    this.resumeCalls += 1;
    if (this.throwResume) throw new Error('resume failed');
    this.paused = false;
  }
}

class FakeWritable extends EventEmitter {
  writes = [];
  throwWrite = false;

  write(data) {
    if (this.throwWrite) throw new Error('write failed');
    this.writes.push(String(data));
    return true;
  }
}

class FakeChild extends EventEmitter {
  stdout = new FakeReadable();
  stderr = new FakeReadable();
  stdin = new FakeWritable();
  pid = 999_999_999;
  exitCode = null;
  killCalls = [];

  kill(signal) {
    this.killCalls.push(signal);
    return true;
  }

  exit(code = 0) {
    this.exitCode = code;
    this.emit('exit', code, null);
  }

  endStdout() {
    this.stdout.emit('end');
    this.stdout.emit('close');
  }
}

function bridgeHarness(overrides = {}) {
  const clock = new FakeClock();
  const limiter = overrides.limiter ?? createRelayLimiter({
    total: 4, pty: 2, shell: 2, agent: 2,
  });
  const children = [];
  const audits = [];
  const statuses = [];
  const spawned = [];
  const spawnAgent = overrides.spawnAgent ?? ((device, session) => {
    spawned.push({ device, session });
    const child = new FakeChild();
    children.push(child);
    return child;
  });
  const bridge = createAgentBridge({
    limiter,
    spawnAgent,
    audit: (event, metadata) => audits.push({ event, metadata }),
    setStatus: (id, status) => statuses.push({ id, status }),
    timers: clock,
    now: () => clock.nowMs,
    killGroup: (_pid, signal) => {
      const child = children.at(-1);
      child?.kill(signal);
    },
    transcript: overrides.transcript,
    limits: {
      graceMs: overrides.graceMs ?? AGENT_GRACE_MS,
      idleMs: overrides.idleMs ?? AGENT_IDLE_MS,
      blockedMs: overrides.blockedMs ?? AGENT_BLOCKED_MS,
      outputBytes: overrides.outputBytes ?? AGENT_OUTPUT_BYTES,
      highWaterBytes: overrides.highWaterBytes ?? AGENT_HIGH_WATER_BYTES,
      lowWaterBytes: overrides.lowWaterBytes ?? AGENT_LOW_WATER_BYTES,
    },
  });
  const device = { id: 'device-1' };
  const session = { id: 'session-1', deviceId: device.id, cwd: '/tmp', ...overrides.session };
  const sockets = [];
  return {
    audits, bridge, children, clock, device, limiter, session, sockets, spawned, statuses,
    connect(ws = new FakeWs()) {
      sockets.push(ws);
      bridge(ws, device, session);
      return ws;
    },
    get child() { return children[0]; },
  };
}

test('Agent bridge constants are fixed and shell-independent', () => {
  assert.equal(AGENT_PROMPT_BYTES, 65_536);
  assert.equal(AGENT_FRAME_BYTES, 65_536);
  assert.equal(AGENT_OUTPUT_BYTES, 64 * 1024 * 1024);
  assert.equal(AGENT_HIGH_WATER_BYTES, 256 * 1024);
  assert.equal(AGENT_LOW_WATER_BYTES, 64 * 1024);
  assert.equal(AGENT_DRAIN_POLL_MS, 25);
  assert.equal(AGENT_BLOCKED_MS, 10_000);
  assert.equal(AGENT_IDLE_MS, 30 * 60_000);
  assert.equal(AGENT_GRACE_MS, 45_000);
});

test('Agent limiter rejects overload before spawn with 4006', () => {
  const limiter = createRelayLimiter({ total: 0, pty: 0, shell: 0, agent: 0 });
  const h = bridgeHarness({ limiter });
  const ws = h.connect();
  assert.equal(h.spawned.length, 0);
  assert.deepEqual(ws.closes, [{ code: 4006, reason: 'hub_overloaded' }]);
  assert.deepEqual(limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Agent input uses exact UTF-8 prompt and raw-frame limits', () => {
  const h = bridgeHarness();
  const ws = h.connect();
  ws.receive({ type: 'user', text: '😀'.repeat(16_000) });
  assert.equal(h.child.stdin.writes.length, 1);
  assert.match(h.child.stdin.writes[0], /"type":"user"/);

  ws.receive({ type: 'user', text: `${'😀'.repeat(16_384)}a` });
  assert.deepEqual(ws.closes.at(-1), { code: 1009, reason: 'input_too_large' });
  assert.equal(h.child.killCalls.length, 1);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });

  const h2 = bridgeHarness();
  const ws2 = h2.connect();
  ws2.receive(Buffer.alloc(AGENT_FRAME_BYTES + 1, 0x20));
  assert.deepEqual(ws2.closes.at(-1), { code: 1009, reason: 'input_too_large' });

  const h3 = bridgeHarness();
  const ws3 = h3.connect();
  const envelope = Buffer.from(JSON.stringify({ type: 'user', text: 'a'.repeat(65_536) }));
  assert.ok(envelope.length > AGENT_FRAME_BYTES);
  ws3.receive(envelope);
  assert.deepEqual(ws3.closes.at(-1), { code: 1009, reason: 'input_too_large' });

  const h4 = bridgeHarness();
  const ws4 = h4.connect();
  ws4.receive(Buffer.alloc(AGENT_FRAME_BYTES, 0x20));
  assert.equal(ws4.closes.length, 0, 'exact binary frame cap is accepted before parsing');
});

test('Agent output is lossless and ordered across detach and reconnect', () => {
  const h = bridgeHarness({ highWaterBytes: 4, lowWaterBytes: 2 });
  const ws = h.connect();
  ws.closeFromClient();
  assert.equal(h.child.stdout.paused, false);
  h.child.stdout.emit('data', Buffer.from('{"type":"assistant","message":{"content":[{"type":"text","text":"one"}]}}\n'));
  assert.equal(h.child.stdout.paused, true);
  h.child.stdout.emit('data', Buffer.from('{"type":"assistant","message":{"content":[{"type":"text","text":"two"}]}}\n'));
  const ws2 = h.connect();
  assert.deepEqual(ws2.sent.map((m) => m.type === 'status' ? m.state : m.text), [
    'one', 'two', 'reattached',
  ]);
  assert.equal(h.child.stdout.paused, false);
  assert.equal(h.spawned.length, 1);
});

test('Detached low-volume Agent remains alive for the full grace window', () => {
  const h = bridgeHarness({ graceMs: 450, blockedMs: 100, highWaterBytes: 100 });
  const ws = h.connect();
  ws.closeFromClient();
  assert.equal(h.child.stdout.paused, false);
  h.clock.advance(100);
  assert.equal(h.child.killCalls.length, 0, 'detach alone does not start blocked timeout');
  h.clock.advance(349);
  assert.equal(h.child.killCalls.length, 0);
  h.clock.advance(1);
  assert.equal(h.child.killCalls.length, 1);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Child exit waits for late stdout result and closes after ordered result then exit', () => {
  const h = bridgeHarness();
  const ws = h.connect();
  h.child.exit(7);
  assert.deepEqual(ws.sent, []);
  assert.equal(h.bridge.size(), 1);
  assert.deepEqual(h.limiter.counts(), { total: 1, pty: 0, shell: 0, agent: 1 });

  h.child.stdout.emit('data', Buffer.from('{"type":"result","is_error":false,"result":"late"}\n'));
  h.child.endStdout();

  assert.deepEqual(ws.sent, [
    { type: 'result', ok: true, ms: null, text: 'late' },
    { type: 'exit', code: 7, signal: null },
  ]);
  assert.deepEqual(ws.closes, [{ code: 1000, reason: 'agent_exited' }]);
  assert.equal(h.bridge.size(), 0);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Child exit flushes a final unterminated multibyte JSONL event before exit', () => {
  const h = bridgeHarness();
  const ws = h.connect();
  const raw = Buffer.from('{"type":"assistant","message":{"content":[{"type":"text","text":"tail 😀"}]}}');
  const emoji = raw.indexOf(Buffer.from('😀'));
  h.child.stdout.emit('data', raw.subarray(0, emoji + 2));
  h.child.exit(0);
  h.child.stdout.emit('data', raw.subarray(emoji + 2));
  h.child.endStdout();
  assert.deepEqual(ws.sent, [
    { type: 'assistant', text: 'tail 😀' },
    { type: 'exit', code: 0, signal: null },
  ]);
});

test('Exited Agent remains reachable while backed up and retires only after queued drain', () => {
  const h = bridgeHarness({ highWaterBytes: 8, lowWaterBytes: 2, blockedMs: 100 });
  const ws = h.connect();
  ws.bufferedAmount = 9;
  h.child.exit(0);
  h.child.stdout.emit('data', Buffer.from('{"type":"result","is_error":false,"result":"done"}\n'));
  h.child.endStdout();
  assert.deepEqual(ws.sent, []);
  assert.equal(h.bridge.size(), 1);
  assert.deepEqual(h.limiter.counts(), { total: 1, pty: 0, shell: 0, agent: 1 });
  assert.deepEqual(ws.closes, []);

  ws.bufferedAmount = 0;
  h.clock.advance(AGENT_DRAIN_POLL_MS);
  assert.deepEqual(ws.sent, [
    { type: 'result', ok: true, ms: null, text: 'done' },
    { type: 'exit', code: 0, signal: null },
  ]);
  assert.deepEqual(ws.closes, [{ code: 1000, reason: 'agent_exited' }]);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Reattach status uses the ordered accounting queue', () => {
  const h = bridgeHarness();
  const ws = h.connect();
  ws.closeFromClient();
  const ws2 = h.connect();
  assert.deepEqual(ws2.sent, [{ type: 'status', state: 'reattached' }]);
  h.bridge.deleteSession(h.session.id);
  const close = h.audits.find(({ event }) => event === 'agent_close');
  assert.equal(
    close.metadata.outputBytes,
    Buffer.byteLength(JSON.stringify({ type: 'status', state: 'reattached' })),
  );
});

test('Open Agent reattach adopts the new socket before safely retiring the old socket', () => {
  const h = bridgeHarness({ highWaterBytes: 8, lowWaterBytes: 2 });
  const first = new ThrowingCloseWs();
  h.connect(first);
  first.bufferedAmount = 8;
  h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  assert.deepEqual(first.sent, []);
  assert.equal(h.child.stdout.paused, true);
  const second = h.connect();

  assert.deepEqual(first.closes, [{ code: 4001, reason: 'replaced' }]);
  assert.equal(first.terminated, true);
  assert.equal(first.listenerCount('message'), 0);
  assert.equal(first.listenerCount('close'), 0);
  assert.equal(first.listenerCount('error'), 0);
  assert.deepEqual(second.sent, [
    { type: 'status', state: 'ready' },
    { type: 'status', state: 'reattached' },
  ]);
  assert.equal(h.child.stdout.paused, false);

  first.receive({ type: 'user', text: 'stale' });
  second.receive({ type: 'user', text: 'current' });
  assert.equal(h.child.stdin.writes.length, 1);
  assert.match(h.child.stdin.writes[0], /current/);
  assert.doesNotMatch(h.child.stdin.writes[0], /stale/);
  assert.equal(h.children.length, 1);
  assert.equal(h.bridge.size(), 1);
  assert.deepEqual(h.limiter.counts(), { total: 1, pty: 0, shell: 0, agent: 1 });
});

test('Repeated open Agent takeovers keep only the current socket usable and idempotent', () => {
  const h = bridgeHarness();
  const first = h.connect();
  const second = h.connect();
  const sentBeforeIdempotentAttach = second.sent.length;
  h.connect(second);
  assert.equal(second.sent.length, sentBeforeIdempotentAttach);
  assert.deepEqual(second.closes, []);
  assert.equal(second.listenerCount('message'), 1);
  assert.equal(second.listenerCount('close'), 1);
  assert.equal(second.listenerCount('error'), 1);

  const third = h.connect();
  assert.deepEqual(first.closes, [{ code: 4001, reason: 'replaced' }]);
  assert.deepEqual(second.closes, [{ code: 4001, reason: 'replaced' }]);
  assert.equal(first.listenerCount('message'), 0);
  assert.equal(second.listenerCount('message'), 0);
  first.receive({ type: 'user', text: 'stale-first' });
  second.receive({ type: 'user', text: 'stale-second' });
  third.receive({ type: 'user', text: 'current-third' });
  assert.equal(h.child.stdin.writes.length, 1);
  assert.match(h.child.stdin.writes[0], /current-third/);

  assert.equal(h.bridge.deleteSession(h.session.id), true);
  assert.deepEqual(third.closes, [{ code: 1000, reason: 'session_deleted' }]);
  assert.equal(third.listenerCount('message'), 0);
  assert.equal(third.listenerCount('close'), 0);
  assert.equal(third.listenerCount('error'), 0);
  assert.equal(h.child.killCalls.length, 1);
  assert.equal(h.children.length, 1);
  assert.equal(h.bridge.size(), 0);
  assert.equal(h.clock.tasks.size, 0);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Failed Agent reattach listener adoption leaves the previous socket current', () => {
  const h = bridgeHarness();
  const first = h.connect();
  const rejected = new FailingListenerWs(2);
  h.connect(rejected);

  assert.deepEqual(rejected.closes, [{ code: 1011, reason: 'socket_bind_failed' }]);
  assert.equal(rejected.listenerCount('message'), 0);
  assert.equal(rejected.listenerCount('close'), 0);
  assert.equal(rejected.listenerCount('error'), 0);
  assert.deepEqual(first.closes, []);
  assert.equal(first.listenerCount('message'), 1);
  assert.equal(first.listenerCount('close'), 1);
  assert.equal(first.listenerCount('error'), 1);

  rejected.receive({ type: 'user', text: 'rejected' });
  first.receive({ type: 'user', text: 'still-current' });
  assert.equal(h.child.stdin.writes.length, 1);
  assert.match(h.child.stdin.writes[0], /still-current/);
  assert.equal(h.children.length, 1);
  assert.equal(h.bridge.size(), 1);
  assert.deepEqual(h.limiter.counts(), { total: 1, pty: 0, shell: 0, agent: 1 });
});

test('Agent pauses for socket backpressure, resumes below low water, and rechecks deadline', () => {
  const h = bridgeHarness({ highWaterBytes: 8, lowWaterBytes: 2, blockedMs: 100 });
  const ws = h.connect();
  ws.bufferedAmount = 8;
  h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  assert.equal(h.child.stdout.paused, true);
  assert.deepEqual(ws.sent, [], 'already-backed-up sockets retain new events in the Agent queue');
  ws.bufferedAmount = 2;
  h.clock.advance(AGENT_DRAIN_POLL_MS);
  assert.equal(h.child.stdout.paused, true, 'low-water equality remains paused');
  assert.deepEqual(ws.sent, []);
  ws.bufferedAmount = 1;
  h.clock.advance(AGENT_DRAIN_POLL_MS);
  assert.deepEqual(ws.sent, [{ type: 'status', state: 'ready' }]);
  assert.equal(h.child.stdout.paused, false);

  ws.bufferedAmount = 9;
  h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  ws.bufferedAmount = 1;
  h.clock.advance(100);
  assert.equal(h.child.killCalls.length, 0, 'deadline recheck observes drained socket');
});

test('Stdout end before child exit still observes a later socket drain', () => {
  const h = bridgeHarness({ highWaterBytes: 8, lowWaterBytes: 2, blockedMs: 100 });
  const ws = h.connect();
  ws.bufferedAmount = 8;
  h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}'));
  h.child.endStdout();
  assert.deepEqual(ws.sent, []);

  ws.bufferedAmount = 0;
  h.clock.advance(AGENT_DRAIN_POLL_MS);
  assert.deepEqual(ws.sent, [{ type: 'status', state: 'ready' }]);
  assert.equal(h.child.killCalls.length, 0);

  h.child.exit(0);
  assert.deepEqual(ws.sent, [
    { type: 'status', state: 'ready' },
    { type: 'exit', code: 0, signal: null },
  ]);
  assert.deepEqual(ws.closes, [{ code: 1000, reason: 'agent_exited' }]);
  assert.equal(h.clock.tasks.size, 0);
});

test('Agent terminates a process group after the blocked deadline', () => {
  const h = bridgeHarness({ highWaterBytes: 8, lowWaterBytes: 2, blockedMs: 100 });
  const ws = h.connect();
  ws.bufferedAmount = 9;
  h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  h.clock.advance(100);
  assert.equal(h.child.killCalls.length, 1);
  assert.deepEqual(ws.sent.at(-1), { type: 'status', state: 'client_too_slow' });
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Agent caps both raw stdout and serialized protocol output cumulatively', () => {
  const raw = Buffer.from('{"type":"system","subtype":"hook_started","padding":"abcdef"}\n');
  const h = bridgeHarness({ outputBytes: raw.length - 1 });
  const ws = h.connect();
  h.child.stdout.emit('data', raw);
  assert.deepEqual(ws.sent.at(-1), { type: 'status', state: 'output_limit' });
  assert.equal(h.child.killCalls.length, 1, 'unmapped raw bytes still count');

  const h2 = bridgeHarness({ outputBytes: 20 });
  const ws2 = h2.connect();
  h2.child.stdout.emit('data', Buffer.from('{"type":"assistant","message":{"content":[{"type":"text","text":"😀😀"}]}}\n'));
  assert.deepEqual(ws2.sent, [], 'cap status is not recursively forced past the serialized cap');
  assert.deepEqual(ws2.closes.at(-1), { code: 4003, reason: 'output_limit' });
});

test('Agent preserves split multibyte stdout and accounts raw and serialized bytes exactly once', () => {
  const h = bridgeHarness();
  const ws = h.connect();
  const raw = Buffer.from('{"type":"assistant","message":{"content":[{"type":"text","text":"A😀B"}]}}\n');
  const emoji = raw.indexOf(Buffer.from('😀'));
  h.child.stdout.emit('data', raw.subarray(0, emoji + 2));
  h.child.stdout.emit('data', raw.subarray(emoji + 2));
  assert.deepEqual(ws.sent, [{ type: 'assistant', text: 'A😀B' }]);
  h.bridge.deleteSession(h.session.id);
  const close = h.audits.find(({ event }) => event === 'agent_close');
  assert.equal(close.metadata.rawOutputBytes, raw.length);
  assert.equal(close.metadata.outputBytes, Buffer.byteLength(JSON.stringify(ws.sent[0])));
});

test('Agent idle begins after result, valid input clears it, and expiry reports idle_timeout', () => {
  const h = bridgeHarness({ idleMs: 100 });
  const ws = h.connect();
  h.clock.advance(500);
  assert.equal(h.child.killCalls.length, 0, 'no idle clock before a completed result');
  h.child.stdout.emit('data', Buffer.from('{"type":"result","is_error":false,"result":"ok"}\n'));
  assert.deepEqual(h.statuses.at(-1), { id: 'session-1', status: 'idle' });
  h.clock.advance(99);
  ws.receive({ type: 'user', text: 'again' });
  assert.deepEqual(h.statuses.at(-1), { id: 'session-1', status: 'running' });
  h.clock.advance(100);
  assert.equal(h.child.killCalls.length, 0, 'valid input cancels completed-result idle');
  h.child.stdout.emit('data', Buffer.from('{"type":"result","is_error":false,"result":"again"}\n'));
  h.clock.advance(100);
  assert.deepEqual(ws.sent.at(-1), { type: 'status', state: 'idle_timeout' });
  assert.equal(h.child.killCalls.length, 1);
  assert.deepEqual(h.statuses.at(-1), { id: 'session-1', status: 'exited' });
});

test('Agent lease releases once on exit, delete, grace, and spawn failure races', () => {
  for (const target of ['exit', 'delete', 'grace']) {
    const h = bridgeHarness({ graceMs: 50 });
    const ws = h.connect();
    if (target === 'exit') { h.child.exit(0); h.child.endStdout(); }
    if (target === 'delete') h.bridge.deleteSession(h.session.id);
    if (target === 'grace') { ws.closeFromClient(); h.clock.advance(50); }
    h.child.exit(0);
    h.bridge.deleteSession(h.session.id);
    assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 }, target);
    assert.equal(h.child.killCalls.length <= 1, true, target);
  }

  const failed = bridgeHarness({ spawnAgent: () => { throw new Error('secret spawn failure'); } });
  const ws = failed.connect();
  assert.deepEqual(ws.sent, [{ type: 'error', reason: 'spawn' }]);
  assert.deepEqual(ws.closes, [{ code: 1011, reason: 'spawn_failed' }]);
  assert.deepEqual(failed.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
  assert.equal(JSON.stringify(failed.audits).includes('secret spawn failure'), false);
  assert.equal(
    failed.audits.find(({ event }) => event === 'agent_close').metadata.outputBytes,
    Buffer.byteLength(JSON.stringify({ type: 'error', reason: 'spawn' })),
  );
});

test('Detached high-water output starts the blocked deadline without event loss', () => {
  const h = bridgeHarness({ graceMs: 450, blockedMs: 100, highWaterBytes: 8, lowWaterBytes: 2 });
  const ws = h.connect();
  ws.closeFromClient();
  h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  assert.equal(h.child.stdout.paused, true);
  h.clock.advance(99);
  assert.equal(h.child.killCalls.length, 0);
  h.clock.advance(1);
  assert.equal(h.child.killCalls.length, 1);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Backed-up terminal exit force-drains in order at blocked deadline', () => {
  const h = bridgeHarness({ blockedMs: 100, highWaterBytes: 8, lowWaterBytes: 2 });
  const ws = h.connect();
  ws.bufferedAmount = 8;
  h.child.stdout.emit('data', Buffer.from('{"type":"result","is_error":false,"result":"done"}\n'));
  h.child.exit(0);
  h.child.endStdout();
  h.clock.advance(100);
  assert.deepEqual(ws.sent, [
    { type: 'result', ok: true, ms: null, text: 'done' },
    { type: 'exit', code: 0, signal: null },
    { type: 'status', state: 'client_too_slow' },
  ]);
  assert.deepEqual(ws.closes, [{ code: 4005, reason: 'client_too_slow' }]);
  assert.equal(h.clock.tasks.size, 0);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Natural terminal close falls back to terminate and releases once', () => {
  const h = bridgeHarness();
  const ws = new FakeWs();
  ws.close = () => { throw new Error('close failed'); };
  h.connect(ws);
  h.child.exit(0);
  h.child.endStdout();
  assert.equal(ws.terminated, true);
  assert.equal(h.clock.tasks.size, 0);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('An exiting child remains authoritative until stdout drain completes', () => {
  const h = bridgeHarness();
  h.connect();
  const stale = h.child;
  stale.exitCode = 0;
  h.connect();
  assert.equal(h.children.length, 1, 'exiting bridge remains authoritative until stdout drains');
  assert.deepEqual(h.limiter.counts(), { total: 1, pty: 0, shell: 0, agent: 1 });
  stale.emit('exit', 0, null);
  stale.endStdout();
  assert.deepEqual(h.statuses.at(-1), { id: 'session-1', status: 'exited' });
  assert.equal(h.bridge.deleteSession(h.session.id), false);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('Agent audits stderr byte metadata only', () => {
  const h = bridgeHarness();
  h.connect();
  h.child.stderr.emit('data', Buffer.from('secret 😀'));
  const audit = h.audits.find(({ event }) => event === 'agent_stderr');
  assert.deepEqual(audit, {
    event: 'agent_stderr',
    metadata: { id: 'session-1', bytes: Buffer.byteLength('secret 😀') },
  });
  assert.equal(JSON.stringify(h.audits).includes('secret'), false);
});

test('Agent contains send, pause, resume, stdin, socket, and child errors without leaks', () => {
  for (const failure of ['send', 'pause', 'resume', 'stdin', 'socket', 'child']) {
    const h = bridgeHarness({ highWaterBytes: 8, lowWaterBytes: 2 });
    const ws = h.connect();
    if (failure === 'send') {
      ws.send = () => { throw new Error('send'); };
      h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
    } else if (failure === 'pause') {
      h.child.stdout.throwPause = true;
      ws.closeFromClient();
      h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
    } else if (failure === 'resume') {
      ws.closeFromClient();
      h.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
      h.child.stdout.throwResume = true;
      h.connect();
    } else if (failure === 'stdin') {
      h.child.stdin.throwWrite = true;
      ws.receive({ type: 'user', text: 'ok' });
    } else if (failure === 'socket') {
      ws.emit('error', new Error('socket'));
    } else {
      h.child.emit('error', new Error('child'));
    }
    assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 }, failure);
    assert.equal(h.clock.tasks.size, 0, failure);
    if (failure === 'child') {
      assert.deepEqual(h.statuses.at(-1), { id: 'session-1', status: 'error' });
    }
  }
});

test('Agent send, pause, and resume callbacks are safe when they reenter lifecycle cleanup', () => {
  const sendRace = bridgeHarness();
  const ws = new FakeWs();
  const ordinarySend = ws.send.bind(ws);
  ws.send = (data) => {
    ordinarySend(data);
    ws.closeFromClient();
  };
  sendRace.connect(ws);
  sendRace.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  const replacement = sendRace.connect();
  assert.deepEqual(replacement.sent, [
    { type: 'status', state: 'ready' },
    { type: 'status', state: 'reattached' },
  ]);

  const pauseRace = bridgeHarness({ highWaterBytes: 1, lowWaterBytes: 1 });
  const pauseWs = pauseRace.connect();
  pauseWs.bufferedAmount = 1;
  pauseRace.child.stdout.pause = () => {
    pauseWs.bufferedAmount = 0;
    pauseRace.child.exit(0);
    pauseRace.child.endStdout();
  };
  pauseRace.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  pauseWs.closeFromClient();
  assert.deepEqual(pauseRace.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
  assert.equal(pauseRace.clock.tasks.size, 0);

  const resumeRace = bridgeHarness({ highWaterBytes: 1, lowWaterBytes: 1 });
  const resumeWs = resumeRace.connect();
  resumeWs.closeFromClient();
  resumeRace.child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  resumeRace.child.stdout.resume = () => {
    resumeRace.child.exit(0);
    resumeRace.child.endStdout();
  };
  resumeRace.connect();
  assert.deepEqual(resumeRace.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
  assert.equal(resumeRace.clock.tasks.size, 0);
});

// Event shapes captured verbatim from the T0 spike (designs/agent-spike-20260701).
test('mapEvent: assistant text → assistant block', () => {
  const evt = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'DONE' }] } };
  assert.deepEqual(mapEvent(evt), [{ type: 'assistant', text: 'DONE' }]);
});

test('mapEvent: assistant tool_use → tool_use block', () => {
  const evt = { type: 'assistant', message: { content: [
    { type: 'thinking', thinking: 'let me run it' },
    { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo SPIKE_TOOL_OK' }, caller: 'x' },
  ] } };
  assert.deepEqual(mapEvent(evt), [
    { type: 'thinking', text: 'let me run it' },
    { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo SPIKE_TOOL_OK' } },
  ]);
});

test('mapEvent: user tool_result → tool_result block (ok + string content)', () => {
  const evt = { type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'toolu_1', content: 'SPIKE_TOOL_OK', is_error: false },
  ] } };
  assert.deepEqual(mapEvent(evt), [{ type: 'tool_result', id: 'toolu_1', ok: true, output: 'SPIKE_TOOL_OK' }]);
});

test('mapEvent: tool_result array content is flattened; is_error → ok:false', () => {
  const evt = { type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'boom' }], is_error: true },
  ] } };
  assert.deepEqual(mapEvent(evt), [{ type: 'tool_result', id: 't2', ok: false, output: 'boom' }]);
});

test('mapEvent: result → result block with ms + final text', () => {
  const evt = { type: 'result', subtype: 'success', is_error: false, duration_ms: 10117, result: 'DONE' };
  assert.deepEqual(mapEvent(evt), [{ type: 'result', ok: true, ms: 10117, text: 'DONE' }]);
});

test('mapEvent: stream_event text_delta → assistant_delta (token streaming)', () => {
  const evt = { type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Hel' } } };
  assert.deepEqual(mapEvent(evt), [{ type: 'assistant_delta', text: 'Hel' }]);
});

test('mapEvent: system/init → status ready; hooks & rate_limit → nothing', () => {
  assert.deepEqual(mapEvent({ type: 'system', subtype: 'init' }), [{ type: 'status', state: 'ready' }]);
  assert.deepEqual(mapEvent({ type: 'system', subtype: 'hook_started' }), []);
  assert.deepEqual(mapEvent({ type: 'rate_limit_event' }), []);
});

test('mapEvent: malformed event never throws', () => {
  assert.deepEqual(mapEvent(null), []);
  assert.deepEqual(mapEvent({ type: 'assistant' }), []); // no content array
  assert.deepEqual(mapEvent('garbage'), []);
});

test('assertCwd: absolute + no traversal + no metachars', () => {
  assert.equal(assertCwd('/Users/dev/proj'), '/Users/dev/proj');
  assert.throws(() => assertCwd('relative/path'), /absolute/);
  assert.throws(() => assertCwd('/a/../b'), /unsafe/);
  assert.throws(() => assertCwd('/a; rm -rf /'), /unsafe/);
  assert.throws(() => assertCwd('/a/$(whoami)'), /unsafe/);
});

test('assertCwd: allowedRoots enforced', () => {
  assert.equal(assertCwd('/Users/dev/proj/x', ['/Users/dev/proj']), '/Users/dev/proj/x');
  assert.throws(() => assertCwd('/etc/passwd', ['/Users/dev/proj']), /outside allowed roots/);
});

test('buildAgentCommand: Mac ssh — no -tt, single quoted remote arg, exec claude in cwd', () => {
  const c = buildAgentCommand(
    { sshUser: 'dev', sshHost: '100.64.0.7', connect: 'ssh' },
    '/Users/dev/proj',
    { hubKeyPath: '/k', permissionMode: 'acceptEdits' },
  );
  assert.equal(c.file, 'ssh');
  assert.ok(!c.args.includes('-tt'), 'no pty — keeps stream-json stdin clean');
  assert.equal(c.args.at(-2), 'dev@100.64.0.7');
  const remote = c.args.at(-1); // ONE arg (ssh flattens argv): bash -lc '<inner>'
  assert.match(remote, /^bash -lc '/);
  assert.match(remote, /export PATH="\/opt\/homebrew\/bin/); // brew PATH so claude resolves
  assert.match(remote, /cd '\\''\/Users\/dev\/proj'\\'' && exec claude /);
  assert.match(remote, /--permission-mode acceptEdits/);
  assert.match(remote, /--input-format stream-json/);
});

test('buildAgentCommand: null cwd → no cd (runs in login home)', () => {
  const c = buildAgentCommand({ sshUser: 'dev', sshHost: '1.2.3.4', connect: 'ssh' }, null, { hubKeyPath: '/k' });
  const remote = c.args.at(-1);
  assert.doesNotMatch(remote, /cd /);
  assert.match(remote, /export PATH=.*; exec claude /);
});

test('buildAgentCommand: Tailscale ssh uses fixed bash argv without a remote separator', () => {
  const opts = { hubKeyPath: '/k', permissionMode: 'acceptEdits' };
  const classic = buildAgentCommand(
    { connect: 'ssh', sshUser: 'ubuntu', sshHost: 'box' },
    '/srv/project',
    opts,
  );
  const c = buildAgentCommand(
    { connect: 'tailscale-ssh', sshUser: 'ubuntu', tailnet: 'box' },
    '/srv/project',
    opts,
  );

  assert.equal(c.file, 'tailscale');
  assert.deepEqual(c.args, ['ssh', 'ubuntu@box', classic.args.at(-1)]);
  assert.match(c.args[2], /^bash -lc '/);
  assert.match(c.args[2], /cd '\\''\/srv\/project'\\'' && exec claude /);
});

test('Tailscale forwarding starts Agent remote command with bash and keeps prompt on stdin', () => {
  const prompt = 'keep this prompt on stdin';
  const command = buildAgentCommand(
    { connect: 'tailscale-ssh', sshUser: 'ubuntu', tailnet: 'box' },
    null,
    {},
  );
  const [subcommand, target, ...remoteCommand] = command.args;
  const systemSsh = { file: 'ssh', args: [target, ...remoteCommand] };
  const openSshJoinedCommand = remoteCommand.join(' ');

  assert.equal(subcommand, 'ssh');
  assert.equal(remoteCommand.length, 1);
  assert.equal(openSshJoinedCommand, remoteCommand[0]);
  assert.deepEqual(systemSsh.args, ['ubuntu@box', remoteCommand[0]]);
  assert.match(remoteCommand[0], /^bash -lc '/);
  assert.notEqual(systemSsh.args[1], '--');
  assert.doesNotMatch(systemSsh.args.join(' '), /keep this prompt on stdin/);
  assert.equal(
    wrapUserMessage(prompt),
    '{"type":"user","message":{"role":"user","content":"keep this prompt on stdin"}}\n',
  );
});

test('one quoted remote command keeps PATH, cwd, and Agent argv inside the inner bash', () => {
  const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
  const inner = [
    'export PATH="/configured/bin:$PATH"',
    'export AGENT_BOUNDARY=inner',
    'cd /tmp',
    'set -- claude -p --input-format stream-json --permission-mode acceptEdits',
    'printf "%s\\n%s\\n%s\\n%s\\n" "$AGENT_BOUNDARY" "$PWD" "$PATH" "$*"',
  ].join('; ');
  const remoteCommand = `bash -lc ${shellQuote(inner)}`;
  const result = spawnSync('/bin/bash', ['-c', remoteCommand], {
    encoding: 'utf8',
    env: { ...process.env, AGENT_BOUNDARY: 'outer' },
  });

  assert.equal(result.status, 0, result.stderr);
  const [boundary, cwd, pathValue, argv] = result.stdout.trim().split('\n');
  assert.equal(boundary, 'inner');
  assert.equal(cwd, '/tmp');
  assert.match(pathValue, /^\/configured\/bin:/);
  assert.equal(
    argv,
    'claude -p --input-format stream-json --permission-mode acceptEdits',
  );
});

test('buildAgentCommand: hub role → local bash -lc, no ssh', () => {
  const c = buildAgentCommand({ role: 'hub' }, '/tmp/x', {});
  assert.equal(c.file, 'bash');
  assert.equal(c.args[0], '-lc');
  assert.match(c.args[1], /export PATH=.*; cd '\/tmp\/x' && exec claude /);
});

test('buildAgentCommand: rejects unsafe cwd before building', () => {
  assert.throws(() => buildAgentCommand({ role: 'hub' }, '/a; rm', {}), /unsafe/);
});

test('wrapUserMessage: stream-json user line (verified schema)', () => {
  assert.equal(wrapUserMessage('hi'), '{"type":"user","message":{"role":"user","content":"hi"}}\n');
});

test('Gemini command: NDJSON, pinned model, local user bin, permission checks retained', () => {
  const c = buildAgentCommand({ role: 'hub' }, '/tmp/probe', { provider: 'gemini', model: 'gemini-4-neon-high' });
  assert.match(c.args[1], /\$HOME\/\.local\/bin/);
  assert.match(c.args[1], /exec agy --input-format stream-json --output-format stream-json/);
  assert.match(c.args[1], /--model gemini-4-neon-high/);
  assert.match(c.args[1], /--mode accept-edits/);
  assert.doesNotMatch(c.args[1], /--dangerously-skip-permissions|--include-partial-messages|--permission-mode/);
});

test('Gemini command: rejects unknown providers and unsafe model names', () => {
  assert.throws(() => buildAgentCommand({ role: 'hub' }, null, { provider: 'unknown' }), /provider/);
  assert.throws(() => buildAgentCommand({ role: 'hub' }, null, { provider: 'gemini', model: 'x;whoami' }), /model/);
});

test('Gemini input: official NDJSON user envelope', () => {
  assert.deepEqual(JSON.parse(wrapUserMessage('hello\nworld', 'gemini')), {
    event: 'user', message: { content: 'hello\nworld' },
  });
});

// ── isTurnInFlight — the child now outlives a detach, so "open turn" is real ──

test('isTurnInFlight: a turn closed by result is not in flight', () => {
  assert.equal(isTurnInFlight([
    { type: 'user', text: 'hi' }, { type: 'assistant', text: 'hello' }, { type: 'result', ok: true },
  ]), false);
});

test('isTurnInFlight: output with no closing result is still working', () => {
  assert.equal(isTurnInFlight([
    { type: 'user', text: 'long job' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
  ]), true);
});

test('isTurnInFlight: an empty or missing transcript is not in flight', () => {
  assert.equal(isTurnInFlight([]), false);
  assert.equal(isTurnInFlight(undefined), false);
});

test('isTurnInFlight: a new turn after a completed one reopens it', () => {
  assert.equal(isTurnInFlight([
    { type: 'user', text: 'a' }, { type: 'result', ok: true }, { type: 'user', text: 'b' },
  ]), true);
});

// ── Merge of main onto the v1 bridge: provider per session, and the session transcript ──
// main's bridge (server.js) picked the provider per session and kept the chat on the session
// so it survives leaving the app. The v1 bridge replaced that code; these pin both behaviours.
const line = (event) => Buffer.from(`${JSON.stringify(event)}\n`);
const claudeText = (text) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const geminiResult = (response) => line({ event: 'result', result: { status: 'SUCCESS', response, duration_seconds: 1.5 } });
const ZERO_LEASES = { total: 0, pty: 0, shell: 0, agent: 0 };

// Module-level so the tests below can read/seed the transcript of the current harness.
let store;
const appendEvent = (...a) => store.append(...a);
const getTranscript = (...a) => store.read(...a);

function transcriptHarness(overrides = {}) {
  store = createSessionStore(openDb(':memory:'));
  return bridgeHarness({ transcript: { append: store.append, read: store.read }, ...overrides });
}

test('Gemini session wraps input in the Gemini envelope and maps Gemini events', () => {
  const h = bridgeHarness({ session: { provider: 'gemini' } });
  const ws = h.connect();
  ws.receive({ type: 'user', text: 'hi' });
  assert.equal(h.child.stdin.writes.at(-1), `${JSON.stringify({ event: 'user', message: { content: 'hi' } })}\n`);
  h.child.stdout.emit('data', geminiResult('hello'));
  assert.deepEqual(ws.sent, [
    { type: 'assistant', text: 'hello' },
    { type: 'result', ok: true, ms: 1500, text: 'hello' },
  ]);
});

test('Gemini result starts the idle clock like a Claude result', () => {
  const h = bridgeHarness({ idleMs: 100, session: { provider: 'gemini' } });
  const ws = h.connect();
  h.child.stdout.emit('data', geminiResult('done'));
  assert.deepEqual(h.statuses.at(-1), { id: 'session-1', status: 'idle' });
  h.clock.advance(100);
  assert.deepEqual(ws.sent.at(-1), { type: 'status', state: 'idle_timeout' });
});

test('Each Gemini session owns its mapper: partial text never crosses sessions', () => {
  const h = bridgeHarness({ session: { provider: 'gemini' } });
  h.connect();
  const ws2 = new FakeWs();
  h.bridge(ws2, h.device, { id: 'session-2', deviceId: h.device.id, provider: 'gemini' });
  h.children[0].stdout.emit('data', line({
    event: 'step_update',
    step_update: { step_index: 0, step_type: 'agent_response', state: 'ACTIVE', text_delta: 'from-one' },
  }));
  h.children[1].stdout.emit('data', geminiResult('two'));
  assert.deepEqual(ws2.sent.map((m) => m.text), ['two', 'two']);
});

test('Transcript records the prompt and mapped events, without token deltas', () => {
  const h = transcriptHarness();
  const ws = h.connect();
  ws.receive({ type: 'user', text: 'hi' });
  h.child.stdout.emit('data', line({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'o' } } }));
  h.child.stdout.emit('data', claudeText('one'));
  h.child.stdout.emit('data', line({ type: 'result', is_error: false, result: 'one' }));
  assert.deepEqual(getTranscript('session-1').map((e) => e.type), ['user', 'assistant', 'result']);
});

test('A fresh attach replays the session history first, with nothing in flight', () => {
  const h = transcriptHarness();
  appendEvent('session-1', { type: 'user', text: 'before the child died' });
  const ws = h.connect();
  assert.deepEqual(ws.sent, [
    { type: 'history', events: [{ type: 'user', text: 'before the child died' }], running: false },
  ]);
});

test('Detached Agent keeps working: output goes to the transcript and returns as history', () => {
  const h = transcriptHarness({ highWaterBytes: 4, lowWaterBytes: 2 });
  const ws = h.connect();
  ws.receive({ type: 'user', text: 'go' });
  ws.closeFromClient();
  h.child.stdout.emit('data', claudeText('one'));
  h.child.stdout.emit('data', claudeText('two'));
  assert.equal(h.child.stdout.paused, false, 'detached output must not back the child up');
  const ws2 = h.connect();
  assert.deepEqual(ws2.sent, [
    {
      type: 'history',
      running: true,
      events: [
        { type: 'user', text: 'go' },
        { type: 'assistant', text: 'one' },
        { type: 'assistant', text: 'two' },
      ],
    },
    { type: 'status', state: 'reattached' },
  ]);
  assert.equal(h.spawned.length, 1);
});

test('Detached Agent is reaped by silence, not by the socket grace window', () => {
  const h = transcriptHarness({ graceMs: 50, idleMs: 100 });
  const ws = h.connect();
  ws.closeFromClient();
  h.clock.advance(60);
  assert.equal(h.child.killCalls.length, 0, 'outlives the socket grace window');
  h.child.stdout.emit('data', claudeText('still working'));
  h.clock.advance(99);
  assert.equal(h.child.killCalls.length, 0, 'output pushed the reaper out');
  h.clock.advance(1);
  assert.equal(h.child.killCalls.length, 1);
  assert.deepEqual(h.statuses.at(-1), { id: 'session-1', status: 'exited' });
  assert.deepEqual(h.limiter.counts(), ZERO_LEASES);
});

test('Child exit while detached frees the lease at once when a transcript holds the chat', () => {
  const h = transcriptHarness();
  const ws = h.connect();
  ws.closeFromClient();
  h.child.exit(0);
  h.child.endStdout();
  assert.deepEqual(h.limiter.counts(), ZERO_LEASES);
  assert.deepEqual(h.statuses.at(-1), { id: 'session-1', status: 'exited' });
});

test('Socket loss with undelivered output neither replays it twice nor strands an exited child', () => {
  const h = transcriptHarness({ highWaterBytes: 4, lowWaterBytes: 2 });
  const ws = h.connect();
  ws.bufferedAmount = 10; // socket backed up: the next event stays queued
  h.child.stdout.emit('data', claudeText('queued'));
  h.child.exit(0);
  h.child.endStdout();
  assert.deepEqual(h.limiter.counts().agent, 1, 'still draining to the open socket');
  ws.closeFromClient();
  assert.deepEqual(h.limiter.counts(), ZERO_LEASES);
  const ws2 = h.connect();
  assert.deepEqual(ws2.sent, [
    { type: 'history', events: [{ type: 'assistant', text: 'queued' }], running: false },
  ]);
});

test('A backed-up socket that drops hands the paused child back to the transcript', () => {
  const h = transcriptHarness({ highWaterBytes: 4, lowWaterBytes: 2 });
  const ws = h.connect();
  ws.bufferedAmount = 10;
  h.child.stdout.emit('data', claudeText('queued'));
  assert.equal(h.child.stdout.paused, true);
  ws.closeFromClient();
  assert.equal(h.child.stdout.paused, false);
  h.clock.advance(AGENT_BLOCKED_MS);
  assert.equal(h.child.killCalls.length, 0, 'no blocked-deadline kill while detached');
});

test('A socket that stops draining is dropped while the Agent keeps working', () => {
  const h = transcriptHarness({ highWaterBytes: 4, lowWaterBytes: 2, blockedMs: 100 });
  const ws = h.connect();
  ws.bufferedAmount = 10; // half-open phone: OPEN, but nothing drains
  h.child.stdout.emit('data', claudeText('one'));
  assert.equal(h.child.stdout.paused, true);
  h.clock.advance(100);
  assert.equal(h.child.killCalls.length, 0, 'the socket is the problem, not the Agent');
  assert.deepEqual(ws.closes, [{ code: 4005, reason: 'client_too_slow' }]);
  assert.equal(h.child.stdout.paused, false);
  h.child.stdout.emit('data', claudeText('two'));
  const ws2 = h.connect();
  assert.deepEqual(ws2.sent[0].events.map((e) => e.text), ['one', 'two']);
  assert.equal(h.spawned.length, 1);
});

test('A history replay that cannot drain drops the socket, not the returning Agent', () => {
  const h = transcriptHarness({ highWaterBytes: 4, lowWaterBytes: 2, blockedMs: 100 });
  h.connect().closeFromClient();
  const slow = new FakeWs();
  slow.bufferedAmount = 10; // the replay frame is still sitting in the socket buffer
  h.connect(slow);
  h.clock.advance(100);
  assert.equal(h.child.killCalls.length, 0);
  assert.deepEqual(slow.closes, [{ code: 4005, reason: 'client_too_slow' }]);
  assert.deepEqual(h.limiter.counts().agent, 1, 'still alive, still holding its lease');
});

// ── runGemini / childEnv (moved from brief.js, stage 2) ──
import { runGemini, childEnv } from './agent.js';

function geminiChild(stdout, code = 0) {
  const calls = [];
  let input;
  const spawnFn = (file, args, opts) => {
    calls.push({ file, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.kill = () => {};
    child.stdin.end = (value) => { input = value; setImmediate(() => { child.stdout.emit('data', stdout); child.emit('close', code); }); };
    return child;
  };
  return { calls, spawnFn, get input() { return input; } };
}

test('runGemini: refuses every tool, passes input on stdin, unwraps the CLI response', async () => {
  const f = geminiChild(JSON.stringify({ status: 'SUCCESS', response: '{"days":[]}' }));
  assert.equal(await runGemini('Summarize', '["input"]', f.spawnFn), '{"days":[]}');
  assert.equal(f.input, '["input"]');
  assert.match(f.calls[0].file, /\/agy$/);
  const args = f.calls[0].args;
  assert.equal(args.includes('--agent'), false, 'no agent profile unless asked');
  assert.ok(args.includes('--disable-slash-commands'));
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  for (const action of ['read_file', 'write_file', 'command', 'mcp', 'read_url', 'execute_url']) {
    assert.ok(settings.permissions.deny.includes(`${action}(*)`));
  }
  const g = geminiChild(JSON.stringify({ status: 'SUCCESS', response: 'x' }));
  await runGemini('p', 'i', g.spawnFn, 'morning');
  assert.equal(g.calls[0].args[g.calls[0].args.indexOf('--agent') + 1], 'morning');
});

test('runGemini: CLI error envelopes reject even with exit zero', async () => {
  const f = geminiChild(JSON.stringify({ status: 'ERROR', error: 'quota exhausted' }));
  await assert.rejects(runGemini('p', 'i', f.spawnFn), /quota exhausted/);
});

test('childEnv: only the CLI essentials — GitHub, Discord and hub secrets stay out', () => {
  assert.deepEqual(childEnv({ HOME: '/h', PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'c', GITHUB_TOKEN: 'g', DISCORD_BOT_TOKEN: 'd', GEMINI_API_KEY: 'k', HUB_PIN: '1' }, 'gemini'), { HOME: '/h', PATH: '/bin' });
  assert.deepEqual(childEnv({ PATH: '/bin', HOME: '/h', LANG: 'ko', CLAUDE_CODE_OAUTH_TOKEN: 'o', GITHUB_TOKEN: 'g', SESSION_SECRET: 's' }), { PATH: '/bin', HOME: '/h', LANG: 'ko', CLAUDE_CODE_OAUTH_TOKEN: 'o' });
});


test('runGemini: a caller may pick the model (the morning message uses the fast home model)', async () => {
  const f = geminiChild(JSON.stringify({ status: 'SUCCESS', response: 'x' }));
  await runGemini('p', 'i', f.spawnFn, null, 'gemini-4-hydrogen-low');
  const args = f.calls[0].args;
  assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-hydrogen-low');
});

test('a runAs hub device runs through sudo as that user, with no env passthrough', () => {
  const c = deviceCommand({ id: 'workspace', role: 'hub', runAs: 'ccworker' }, 'echo hi');
  assert.deepEqual(c, { file: 'sudo', args: ['-n', '-u', 'ccworker', '-H', 'bash', '-lc', 'echo hi'] });
  assert.throws(() => deviceCommand({ id: 'w', role: 'hub', runAs: '-u root' }, 'x'));
  assert.throws(() => deviceCommand({ id: 'w', role: 'hub', runAs: 'a b' }, 'x'));
});

// ── the shared LLM lock (QOS 2/4 B3) ──
import { lockedArgv, lockedShell } from './agent.js';
import os from 'node:os';

test('lockedArgv/lockedShell: flock when the lock file exists, unchanged when not', () => {
  assert.deepEqual(lockedArgv('agy', ['-p', 'x'], '/l', () => true), { file: 'flock', args: ['/l', 'agy', '-p', 'x'] });
  assert.deepEqual(lockedArgv('agy', ['-p', 'x'], '/l', () => false), { file: 'agy', args: ['-p', 'x'] });
  assert.equal(lockedShell('agy -p', "/a b/it's.lock", () => true), "exec 9<'/a b/it'\\''s.lock' && flock 9 && agy -p");
  assert.equal(lockedShell('agy -p', '/l', () => false), 'agy -p');
});

test('runGemini: under flock when the lock exists, in its own process group', async () => {
  const f = geminiChild(JSON.stringify({ status: 'SUCCESS', response: 'ok' }));
  await runGemini('p', 'i', f.spawnFn, null, 'm', os.tmpdir());
  assert.equal(f.calls[0].file, 'flock');
  assert.equal(f.calls[0].args[0], os.tmpdir());
  assert.match(f.calls[0].args[1], /\/agy$/);
  assert.equal(f.calls[0].opts.detached, true);
  const g = geminiChild(JSON.stringify({ status: 'SUCCESS', response: 'ok' }));
  await runGemini('p', 'i', g.spawnFn, null, 'm', '/nonexistent/llm.lock');
  assert.match(g.calls[0].file, /\/agy$/);
});

test('buildAgentCommand: hub gemini agent runs under flock; remote devices and claude do not', () => {
  const lock = (c) => lockedShell(c, '/var/lib/briefing/llm.lock', () => true);
  const c = buildAgentCommand({ role: 'hub' }, '/tmp/x', { provider: 'gemini', lock });
  assert.match(c.args[1], /cd '\/tmp\/x' && exec 9<'\/var\/lib\/briefing\/llm\.lock' && flock 9 && exec agy --input-format/);
  assert.doesNotMatch(buildAgentCommand({ role: 'hub' }, '/tmp/x', { lock }).args[1], /flock/);
});
