import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRelayLimiter } from './relay-limits.js';
import { createPtySessionManager } from './pty-session.js';

class FakeClock {
  constructor() {
    this.now = 0;
    this.nextId = 1;
    this.tasks = new Map();
  }

  setTimeout = (fn, delay = 0) => {
    const handle = {
      id: this.nextId++,
      unrefed: false,
      unref() {
        this.unrefed = true;
        return this;
      },
    };
    this.tasks.set(handle.id, {
      at: this.now + Math.max(0, Number(delay) || 0),
      fn,
      handle,
    });
    return handle;
  };

  clearTimeout = (handle) => {
    this.tasks.delete(handle?.id ?? handle);
  };

  advance(ms) {
    const target = this.now + ms;
    let executions = 0;
    while (true) {
      const next = [...this.tasks.values()]
        .filter((task) => task.at <= target)
        .sort((a, b) => a.at - b.at || a.handle.id - b.handle.id)[0];
      if (!next) break;
      assert.ok(executions++ < 10_000, 'fake clock timer loop did not settle');
      this.tasks.delete(next.handle.id);
      this.now = next.at;
      next.fn();
    }
    this.now = target;
  }
}

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = this.OPEN;
  bufferedAmount = 0;
  sent = [];
  closes = [];
  terminated = false;

  send(data) {
    assert.equal(this.readyState, this.OPEN, 'send called on closed socket');
    this.sent.push(String(data));
  }

  close(code, reason) {
    this.closes.push({ code, reason });
    if (this.readyState !== this.OPEN) return;
    this.readyState = 3;
    this.emit('close', code, reason);
  }

  closeFromClient() {
    if (this.readyState !== this.OPEN) return;
    this.readyState = 3;
    this.emit('close', 1006, '');
  }

  receive(value) {
    this.emit('message', value);
  }

  terminate() {
    this.terminated = true;
    if (this.readyState === this.OPEN) {
      this.readyState = 3;
      this.emit('close', 1006, '');
    }
  }
}

class FailingListenerWs extends FakeWs {
  constructor(failAt) {
    super();
    this.failAt = failAt;
    this.registrationCount = 0;
  }

  on(event, listener) {
    this.registrationCount += 1;
    if (this.registrationCount === this.failAt) {
      throw new Error(`listener registration ${this.failAt} failed`);
    }
    return super.on(event, listener);
  }
}

class ThrowingCloseWs extends FakeWs {
  close(code, reason) {
    this.closes.push({ code, reason });
    throw new Error('close failed');
  }
}

class FakeTerm extends EventEmitter {
  writes = [];
  resizes = [];
  paused = false;
  pauseCalls = 0;
  resumeCalls = 0;
  killed = false;
  killCalls = 0;

  onData(fn) {
    this.on('data', fn);
    return { dispose: () => this.off('data', fn) };
  }

  onExit(fn) {
    this.on('exit', fn);
    return { dispose: () => this.off('exit', fn) };
  }

  emitData(data) {
    this.emit('data', data);
  }

  emitExit(exitCode = 0) {
    this.emit('exit', { exitCode });
  }

  write(data) {
    this.writes.push(data);
  }

  resize(cols, rows) {
    this.resizes.push([cols, rows]);
  }

  pause() {
    this.paused = true;
    this.pauseCalls += 1;
  }

  resume() {
    this.paused = false;
    this.resumeCalls += 1;
  }

  kill() {
    this.killed = true;
    this.killCalls += 1;
  }
}

const DEFAULT_LIMITS = {
  graceMs: 45_000,
  idleMs: 30 * 60_000,
  blockedMs: 10_000,
  inputBytes: 64 * 1024,
  outputBytes: 64 * 1024 * 1024,
  highWaterBytes: 256 * 1024,
  lowWaterBytes: 64 * 1024,
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function harness(overrides = {}) {
  const clock = new FakeClock();
  const limiter = overrides.limiter ?? createRelayLimiter({
    total: 4,
    pty: 2,
    shell: 2,
    agent: 2,
  });
  const audits = [];
  const terms = [];
  const sockets = [];
  const captureCalls = [];
  const spawnCalls = [];
  const capture = overrides.capture ?? (async () => '');
  const spawnPty = overrides.spawnPty ?? ((command) => {
    spawnCalls.push(command);
    const term = overrides.termFactory?.() ?? new FakeTerm();
    terms.push(term);
    return term;
  });
  const manager = createPtySessionManager({
    spawnPty,
    capture: async (command) => {
      captureCalls.push(command);
      return capture(command);
    },
    limiter,
    audit: (event, metadata) => audits.push({ event, metadata }),
    timers: clock,
    limits: { ...DEFAULT_LIMITS, ...overrides },
  });

  return {
    manager,
    clock,
    limiter,
    audits,
    terms,
    sockets,
    captureCalls,
    spawnCalls,
    get term() { return terms[0]; },
    get ws() { return sockets[0]; },
    get ws2() { return sockets[1]; },
    connection(label, deviceId = 'device-1', providedWs = null) {
      const ws = providedWs ?? new FakeWs();
      sockets.push(ws);
      return {
        ws,
        device: { id: deviceId },
        command: { file: 'tmux', args: ['new', '-A', '-s', 'phone'], label },
        captureCommand: { file: 'tmux', args: ['capture-pane'], label },
      };
    },
  };
}

test('reattaches inside grace and flushes detached output in order', async () => {
  const h = harness({ graceMs: 45_000 });
  await h.manager.attach(h.connection('a'));
  h.term.emitData('one');
  h.ws.closeFromClient();
  h.term.emitData('two');
  h.term.emitData('three');

  await h.manager.attach(h.connection('b'));

  assert.deepEqual(h.ws.sent, ['one']);
  assert.deepEqual(h.ws2.sent, ['two', 'three']);
  assert.equal(h.term.killed, false);
  assert.equal(h.terms.length, 1);
  assert.equal(h.manager.size(), 1);
});

test('grace expiry occurs at the configured deadline, kills once, and releases once', async () => {
  const h = harness({ graceMs: 45_000 });
  await h.manager.attach(h.connection('a'));
  h.ws.closeFromClient();

  h.clock.advance(44_999);
  assert.equal(h.term.killed, false);
  h.clock.advance(1);

  assert.equal(h.term.killed, true);
  assert.equal(h.term.killCalls, 1);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
  assert.equal(h.manager.size(), 0);
  h.clock.advance(45_000);
  assert.equal(h.term.killCalls, 1);
});

test('new active client replaces the old client with 4001 and keeps one PTY', async () => {
  const h = harness();
  await h.manager.attach(h.connection('old'));

  await h.manager.attach(h.connection('new'));

  assert.deepEqual(h.ws.closes, [{ code: 4001, reason: 'replaced' }]);
  assert.equal(h.ws2.readyState, h.ws2.OPEN);
  assert.equal(h.terms.length, 1);
  assert.equal(h.term.killed, false);
  assert.equal(h.manager.size(), 1);
});

test('replaced client cannot send stale input after its 4001 close', async () => {
  const h = harness();
  await h.manager.attach(h.connection('old'));
  await h.manager.attach(h.connection('new'));

  h.ws.receive(JSON.stringify({ type: 'stdin', data: 'stale' }));
  h.ws2.receive(JSON.stringify({ type: 'stdin', data: 'current' }));

  assert.deepEqual(h.term.writes, ['current']);
  assert.equal(h.term.killed, false);
});

test('overload rejects with 4006 before capture or spawn', async () => {
  const limiter = createRelayLimiter({ total: 0, pty: 0, shell: 0, agent: 0 });
  const h = harness({ limiter });

  await h.manager.attach(h.connection('a'));

  assert.deepEqual(h.ws.closes, [{ code: 4006, reason: 'hub_overloaded' }]);
  assert.equal(h.captureCalls.length, 0);
  assert.equal(h.spawnCalls.length, 0);
  assert.equal(h.manager.size(), 0);
});

test('oversized UTF-8 input closes with 1009 without writing it', async () => {
  const h = harness({ inputBytes: 64 * 1024 });
  await h.manager.attach(h.connection('a'));
  const data = '한'.repeat(21_846);

  h.ws.receive(JSON.stringify({ type: 'stdin', data }));

  assert.ok(Buffer.byteLength(data, 'utf8') > 64 * 1024);
  assert.deepEqual(h.ws.closes, [{ code: 1009, reason: 'input_too_large' }]);
  assert.deepEqual(h.term.writes, []);
  assert.equal(h.term.killCalls, 1);
  assert.equal(h.limiter.counts().pty, 0);
});

test('oversized frame during pending capture closes 1009 and prevents a late spawn', async () => {
  const pending = deferred();
  const h = harness({ capture: () => pending.promise, inputBytes: 32 });
  const attaching = h.manager.attach(h.connection('a'));

  h.ws.receive(JSON.stringify({ type: 'stdin', data: 'x'.repeat(64) }));
  pending.resolve('');
  await attaching;

  assert.deepEqual(h.ws.closes, [{ code: 1009, reason: 'input_too_large' }]);
  assert.equal(h.spawnCalls.length, 0);
  assert.equal(h.manager.size(), 0);
  assert.equal(h.limiter.counts().pty, 0);
});

test('malformed and unknown messages are ignored without touching the PTY', async () => {
  const h = harness();
  await h.manager.attach(h.connection('a'));

  for (const frame of [
    '{',
    'null',
    '42',
    '[]',
    JSON.stringify({ type: 'unknown', data: 'secret' }),
    JSON.stringify({ type: 'stdin', data: 7 }),
    JSON.stringify({ type: 'resize', cols: '80', rows: 24 }),
  ]) h.ws.receive(frame);

  assert.deepEqual(h.term.writes, []);
  assert.deepEqual(h.term.resizes, []);
  assert.deepEqual(h.ws.closes, []);
});

test('valid resize is integer-clamped to 500 by 300 and invalid resize is ignored', async () => {
  const h = harness();
  await h.manager.attach(h.connection('a'));

  h.ws.receive(JSON.stringify({ type: 'resize', cols: 900.9, rows: 400.2 }));
  h.ws.receive(JSON.stringify({ type: 'resize', cols: 0, rows: 20 }));
  h.ws.receive(JSON.stringify({ type: 'resize', cols: Infinity, rows: 20 }));
  h.ws.receive(JSON.stringify({ type: 'resize', cols: 0.5, rows: 20 }));
  h.ws.receive(JSON.stringify({ type: 'resize', cols: 20, rows: 0.5 }));

  assert.deepEqual(h.term.resizes, [[500, 300]]);
  assert.deepEqual(h.ws.closes, []);
  assert.equal(h.term.killed, false);
});

for (const failAt of [1, 2]) {
  test(`initial socket listener registration ${failAt} failure cleans up admission`, async () => {
    const h = harness();
    const ws = new FailingListenerWs(failAt);

    await assert.doesNotReject(h.manager.attach(h.connection('a', 'device-1', ws)));

    assert.equal(ws.listenerCount('message'), 0);
    assert.equal(ws.listenerCount('close'), 0);
    assert.deepEqual(ws.closes, [{ code: 1011, reason: 'socket_bind_failed' }]);
    assert.equal(h.captureCalls.length, 0);
    assert.equal(h.terms.length, 0);
    assert.equal(h.manager.size(), 0);
    assert.equal(h.limiter.counts().pty, 0);
  });
}

test('idle timeout resets on valid stdin and closes with 4002 at the new deadline', async () => {
  const h = harness({ idleMs: 1_000 });
  await h.manager.attach(h.connection('a'));

  h.clock.advance(999);
  h.ws.receive(JSON.stringify({ type: 'stdin', data: 'x' }));
  h.clock.advance(999);
  assert.equal(h.term.killed, false);
  h.clock.advance(1);

  assert.deepEqual(h.term.writes, ['x']);
  assert.deepEqual(h.ws.closes, [{ code: 4002, reason: 'idle_timeout' }]);
  assert.equal(h.term.killCalls, 1);
  assert.equal(h.limiter.counts().pty, 0);
});

test('cumulative sanitized output over the cap closes with 4003', async () => {
  const h = harness({ outputBytes: 5 });
  await h.manager.attach(h.connection('a'));

  h.term.emitData('ab\x1b]0;not-counted\x07cd');
  h.term.emitData('ef');

  assert.deepEqual(h.ws.sent, ['abcd']);
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.equal(h.term.killCalls, 1);
  assert.equal(h.limiter.counts().pty, 0);
});

test('capture failure is non-fatal and audits metadata only', async () => {
  const h = harness({
    capture: async () => { throw new Error('secret capture output'); },
  });

  await h.manager.attach(h.connection('a'));

  assert.equal(h.terms.length, 1);
  assert.equal(h.ws.readyState, h.ws.OPEN);
  assert.deepEqual(h.audits.find((entry) => entry.event === 'pty_capture_failed'), {
    event: 'pty_capture_failed',
    metadata: { device: 'device-1' },
  });
  assert.doesNotMatch(JSON.stringify(h.audits), /secret capture output/);
});

test('snapshot and live output use one streaming OSC sanitizer while preserving CSI', async () => {
  const h = harness({
    capture: async () => 'snap\x1b]8;;https://secret',
  });
  await h.manager.attach(h.connection('a'));
  h.term.emitData('\x1b\\live\x1b[31mred\x1b[0m');

  assert.deepEqual(h.ws.sent, ['snap', 'live\x1b[31mred\x1b[0m']);
  assert.doesNotMatch(h.ws.sent.join(''), /secret/);
});

test('send failure retires the failed socket and replays the unsent event once', async () => {
  class ThrowingTransportWs extends ThrowingCloseWs {
    send() {
      throw new Error('send failed');
    }
  }
  const h = harness();
  const failedWs = new ThrowingTransportWs();
  await h.manager.attach(h.connection('a', 'device-1', failedWs));

  h.term.emitData('unsent');
  await h.manager.attach(h.connection('b'));

  assert.deepEqual(failedWs.closes, [{ code: 1011, reason: 'send_failed' }]);
  assert.equal(failedWs.terminated, true);
  assert.deepEqual(h.ws2.sent, ['unsent']);
  assert.equal(h.term.killed, false);
  assert.equal(h.manager.size(), 1);
});

test('high water pauses, 25ms low-water poll resumes, and timer is unrefed', async () => {
  const h = harness({ highWaterBytes: 8, lowWaterBytes: 2, blockedMs: 10_000 });
  await h.manager.attach(h.connection('a'));
  h.ws.bufferedAmount = 9;

  h.term.emitData('x');

  assert.equal(h.term.paused, true);
  assert.equal(h.term.pauseCalls, 1);
  assert.ok([...h.clock.tasks.values()].some((task) => task.handle.unrefed && task.at === 25));
  h.ws.bufferedAmount = 1;
  h.clock.advance(25);
  assert.equal(h.term.paused, false);
  assert.equal(h.term.resumeCalls, 1);
});

test('backpressure does not depend on a readable PTY paused property', async () => {
  class OpaquePauseTerm extends FakeTerm {
    constructor() {
      super();
      delete this.paused;
    }

    pause() {
      this.pauseCalls += 1;
    }

    resume() {
      this.resumeCalls += 1;
    }
  }
  const h = harness({
    highWaterBytes: 8,
    lowWaterBytes: 2,
    termFactory: () => new OpaquePauseTerm(),
  });
  await h.manager.attach(h.connection('a'));
  h.ws.bufferedAmount = 9;
  h.term.emitData('x');
  h.term.emitData('y');
  h.ws.bufferedAmount = 1;

  h.clock.advance(25);

  assert.equal(h.term.pauseCalls, 1);
  assert.equal(h.term.resumeCalls, 1);
});

test('sustained backpressure closes with 4005 and does not discard prior output', async () => {
  const h = harness({ highWaterBytes: 8, lowWaterBytes: 2, blockedMs: 100 });
  await h.manager.attach(h.connection('a'));
  h.ws.closeFromClient();

  h.term.emitData('first');
  h.term.emitData('second');
  assert.equal(h.term.paused, true);
  h.clock.advance(100);

  assert.equal(h.term.killCalls, 1);
  assert.equal(h.limiter.counts().pty, 0);
  assert.equal(h.manager.size(), 0);
  assert.ok(h.audits.some(({ event, metadata }) => (
    event === 'pty_close' && metadata.reason === 'client_too_slow'
  )));
});

test('reattach flushes the entire paused buffer before resuming reads', async () => {
  const h = harness({ highWaterBytes: 8, lowWaterBytes: 2 });
  await h.manager.attach(h.connection('a'));
  h.ws.closeFromClient();
  h.term.emitData('first');
  h.term.emitData('second');
  assert.equal(h.term.paused, true);

  await h.manager.attach(h.connection('b'));
  h.ws2.bufferedAmount = 0;
  h.clock.advance(25);

  assert.deepEqual(h.ws2.sent, ['first', 'second']);
  assert.equal(h.term.paused, false);
});

test('PTY exit closes the socket, removes the session, and releases once', async () => {
  const h = harness();
  await h.manager.attach(h.connection('a'));

  h.term.emitExit(23);

  assert.deepEqual(h.ws.closes, [{ code: 1000, reason: 'session_ended' }]);
  assert.equal(h.term.killCalls, 0);
  assert.equal(h.manager.size(), 0);
  assert.equal(h.limiter.counts().pty, 0);
  assert.ok(h.audits.some(({ event, metadata }) => (
    event === 'pty_exit' && metadata.device === 'device-1' && metadata.exitCode === 23
  )));
  h.term.emitExit(23);
  assert.equal(h.limiter.counts().pty, 0);
});

test('closeAll shuts down attached and detached sessions with no live fake timers', async () => {
  const h = harness();
  await h.manager.attach(h.connection('a', 'device-1'));
  await h.manager.attach(h.connection('b', 'device-2'));
  h.ws2.closeFromClient();

  h.manager.closeAll();

  assert.equal(h.manager.size(), 0);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
  assert.equal(h.terms[0].killCalls, 1);
  assert.equal(h.terms[1].killCalls, 1);
  assert.deepEqual(h.ws.closes, [{ code: 1001, reason: 'shutdown' }]);
  assert.equal(h.clock.tasks.size, 0);
});

test('spawn failure closes 1011 and cannot leak the acquired lease', async () => {
  const h = harness({
    spawnPty: () => { throw new Error('spawn exploded'); },
  });

  await h.manager.attach(h.connection('a'));

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'spawn_failed' }]);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
  assert.equal(h.manager.size(), 0);
  assert.doesNotMatch(JSON.stringify(h.audits), /spawn exploded/);
});

test('PTY listener binding failure kills the child and releases the lease', async () => {
  const brokenTerm = new FakeTerm();
  brokenTerm.onData = () => { throw new Error('listener bind exploded'); };
  const h = harness({
    spawnPty: () => brokenTerm,
  });

  await assert.doesNotReject(h.manager.attach(h.connection('a')));

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'spawn_failed' }]);
  assert.equal(brokenTerm.killCalls, 1);
  assert.equal(h.manager.size(), 0);
  assert.equal(h.limiter.counts().pty, 0);
  assert.doesNotMatch(JSON.stringify(h.audits), /listener bind exploded/);
});

test('concurrent attaches during capture create one session and the latest client wins', async () => {
  const pending = deferred();
  const h = harness({ capture: () => pending.promise });
  const first = h.manager.attach(h.connection('first'));
  const second = h.manager.attach(h.connection('second'));

  assert.deepEqual(h.ws.closes, [{ code: 4001, reason: 'replaced' }]);
  assert.equal(h.captureCalls.length, 1);
  assert.equal(h.limiter.counts().pty, 1);
  pending.resolve('snapshot');
  await Promise.all([first, second]);

  assert.equal(h.terms.length, 1);
  assert.deepEqual(h.ws2.sent, ['snapshot']);
  assert.equal(h.manager.size(), 1);
});

test('replacement close exception cannot prevent the new client takeover', async () => {
  const h = harness();
  const oldWs = new ThrowingCloseWs();
  await h.manager.attach(h.connection('old', 'device-1', oldWs));

  await assert.doesNotReject(h.manager.attach(h.connection('new')));
  h.ws2.receive(JSON.stringify({ type: 'stdin', data: 'current' }));
  oldWs.receive(JSON.stringify({ type: 'stdin', data: 'stale' }));

  assert.deepEqual(oldWs.closes, [{ code: 4001, reason: 'replaced' }]);
  assert.equal(oldWs.terminated, true);
  assert.deepEqual(h.term.writes, ['current']);
  assert.equal(h.terms.length, 1);
  assert.equal(h.manager.size(), 1);
});

test('overload close exception is contained and terminates the rejected socket', async () => {
  const limiter = createRelayLimiter({ total: 0, pty: 0, shell: 0, agent: 0 });
  const h = harness({ limiter });
  const ws = new ThrowingCloseWs();

  await assert.doesNotReject(h.manager.attach(h.connection('a', 'device-1', ws)));

  assert.deepEqual(ws.closes, [{ code: 4006, reason: 'hub_overloaded' }]);
  assert.equal(ws.terminated, true);
  assert.equal(h.captureCalls.length, 0);
  assert.equal(h.terms.length, 0);
  assert.equal(h.manager.size(), 0);
});

test('closeAll during async capture releases once and prevents a late spawn', async () => {
  const pending = deferred();
  const h = harness({ capture: () => pending.promise });
  const attaching = h.manager.attach(h.connection('a'));
  assert.equal(h.limiter.counts().pty, 1);

  h.manager.closeAll();
  pending.resolve('late secret snapshot');
  await attaching;

  assert.equal(h.spawnCalls.length, 0);
  assert.equal(h.manager.size(), 0);
  assert.equal(h.limiter.counts().pty, 0);
  assert.deepEqual(h.ws.closes, [{ code: 1001, reason: 'shutdown' }]);
});

test('audit records lifecycle metadata but never terminal or input content', async () => {
  const h = harness({ capture: async () => 'CAPTURE_SECRET' });
  await h.manager.attach(h.connection('a'));
  h.ws.receive(JSON.stringify({ type: 'stdin', data: 'INPUT_SECRET' }));
  h.term.emitData('OUTPUT_SECRET');
  h.ws.closeFromClient();

  const auditJson = JSON.stringify(h.audits);
  assert.doesNotMatch(auditJson, /CAPTURE_SECRET|INPUT_SECRET|OUTPUT_SECRET/);
  assert.ok(h.audits.some(({ event }) => event === 'pty_open'));
  assert.ok(h.audits.some(({ event }) => event === 'pty_attach'));
  assert.ok(h.audits.some(({ event }) => event === 'pty_detach'));
});

test('attach with different keys on one device opens two sessions', async () => {
  const h = harness();
  await h.manager.attach(h.connection('phone'));
  await h.manager.attach({ ...h.connection('task'), key: 'device-1:cct-abcdefgh' });
  assert.equal(h.terms.length, 2);
  assert.equal(h.manager.size(), 2);
  assert.deepEqual(h.ws.closes, []);
});
