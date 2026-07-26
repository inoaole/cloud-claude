import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRelayLimiter } from './relay-limits.js';
import {
  SHELL_COMMAND_BYTES,
  SHELL_COMMAND_OUTPUT_BYTES,
  SHELL_CONNECTION_OUTPUT_BYTES,
  SHELL_INIT,
  buildShellCommand,
  commandFits,
  createShellBridge,
  wrapCommand,
  matchSentinel,
  isValidRunId,
} from './shell.js';

class FakeClock {
  constructor() {
    this.nowMs = 0;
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
    this.tasks.set(handle.id, { at: this.nowMs + delay, fn, handle });
    return handle;
  };

  clearTimeout = (handle) => {
    this.tasks.delete(handle?.id ?? handle);
  };

  advance(ms) {
    const target = this.nowMs + ms;
    let executions = 0;
    while (true) {
      const next = [...this.tasks.values()]
        .filter((task) => task.at <= target)
        .sort((a, b) => a.at - b.at || a.handle.id - b.handle.id)[0];
      if (!next) break;
      assert.ok(executions++ < 10_000, 'fake clock timer loop did not settle');
      this.tasks.delete(next.handle.id);
      this.nowMs = next.at;
      next.fn();
    }
    this.nowMs = target;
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
    if (this.readyState !== this.OPEN) throw new Error('send on closed socket');
    this.sent.push(JSON.parse(String(data)));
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

  receive(message) {
    this.emit('message', typeof message === 'string' ? message : JSON.stringify(message));
  }

  terminate() {
    this.terminated = true;
    if (this.readyState === this.OPEN) {
      this.readyState = 3;
      this.emit('close', 1006, '');
    }
  }
}

class FakeReadable extends EventEmitter {
  paused = false;
  pauseCalls = 0;
  resumeCalls = 0;

  pause() {
    this.paused = true;
    this.pauseCalls += 1;
  }

  resume() {
    this.paused = false;
    this.resumeCalls += 1;
  }
}

class FakeWritable extends EventEmitter {
  writes = [];

  write(data) {
    this.writes.push(String(data));
    return true;
  }
}

class FakeChild extends EventEmitter {
  stdout = new FakeReadable();
  stderr = new FakeReadable();
  stdin = new FakeWritable();
  killed = false;
  killCalls = 0;

  kill() {
    this.killed = true;
    this.killCalls += 1;
  }

  output(data) {
    this.stdout.emit('data', Buffer.from(data));
  }

  exit(code = 0) {
    this.emit('exit', code);
  }
}

function shellHarness(overrides = {}) {
  const clock = new FakeClock();
  const limiter = overrides.limiter ?? createRelayLimiter({
    total: 4,
    pty: 2,
    shell: 2,
    agent: 2,
  });
  const audits = [];
  const children = [];
  const spawnCalls = [];
  const spawnShell = overrides.spawnShell ?? ((device) => {
    spawnCalls.push(device);
    const child = overrides.child ?? new FakeChild();
    children.push(child);
    return child;
  });
  const bridge = createShellBridge({
    limiter,
    spawnShell,
    audit: (event, metadata) => audits.push({ event, metadata }),
    timers: clock,
    now: () => clock.nowMs,
    idleMs: overrides.idleMs ?? 30 * 60_000,
    blockedMs: overrides.blockedMs ?? 10_000,
    highWaterBytes: overrides.highWaterBytes ?? 256 * 1024,
    lowWaterBytes: overrides.lowWaterBytes ?? 64 * 1024,
    commandOutputBytes: overrides.commandOutputBytes ?? SHELL_COMMAND_OUTPUT_BYTES,
    connectionOutputBytes: overrides.connectionOutputBytes ?? SHELL_CONNECTION_OUTPUT_BYTES,
    createRunToken: overrides.createRunToken ?? ((id) => id),
  });
  const ws = overrides.ws ?? new FakeWs();

  return {
    bridge,
    ws,
    clock,
    limiter,
    audits,
    children,
    spawnCalls,
    get child() { return children[0]; },
    connect() {
      bridge(ws, { id: 'device-1' });
    },
  };
}

test('shell limits use the exact byte caps', () => {
  assert.equal(SHELL_COMMAND_BYTES, 65_536);
  assert.equal(SHELL_COMMAND_OUTPUT_BYTES, 8 * 1024 * 1024);
  assert.equal(SHELL_CONNECTION_OUTPUT_BYTES, 64 * 1024 * 1024);
});

test('commandFits measures exact UTF-8 byte boundaries', () => {
  assert.equal(commandFits('a'.repeat(65_536)), true);
  assert.equal(commandFits('😀'.repeat(16_384)), true);
  assert.equal(commandFits(`${'😀'.repeat(16_384)}a`), false);
  assert.equal(commandFits('😀'.repeat(20_000)), false);
  assert.equal(commandFits(Buffer.alloc(1)), false);
});

test('shell overload closes 4006 before spawning', () => {
  const limiter = createRelayLimiter({ total: 0, pty: 0, shell: 0, agent: 0 });
  const h = shellHarness({ limiter });

  h.connect();

  assert.deepEqual(h.ws.closes, [{ code: 4006, reason: 'hub_overloaded' }]);
  assert.equal(h.spawnCalls.length, 0);
  assert.deepEqual(limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('shell holds its lease before spawn and releases once across close and exit', () => {
  const limiter = createRelayLimiter({ total: 4, pty: 2, shell: 2, agent: 2 });
  const child = new FakeChild();
  const h = shellHarness({
    limiter,
    spawnShell: () => {
      assert.deepEqual(limiter.counts(), { total: 1, pty: 0, shell: 1, agent: 0 });
      return child;
    },
  });

  h.connect();
  assert.deepEqual(child.stdin.writes, [SHELL_INIT]);

  h.ws.closeFromClient();
  child.exit(0);

  assert.equal(child.killCalls, 1);
  assert.deepEqual(limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
  assert.equal(h.clock.tasks.size, 0);
});

test('spawn failure closes 1011 and releases the shell lease without logging content', () => {
  const h = shellHarness({
    spawnShell: () => { throw new Error('secret spawn command'); },
  });

  assert.doesNotThrow(() => h.connect());

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'spawn_failed' }]);
  assert.equal(h.limiter.counts().shell, 0);
  assert.doesNotMatch(JSON.stringify(h.audits), /secret spawn command/);
});

test('one command runs at a time and a sentinel enables the next command', () => {
  const h = shellHarness();
  h.connect();

  h.ws.receive({ type: 'run', id: 'first', cmd: 'printf first' });
  h.ws.receive({ type: 'run', id: 'second', cmd: 'printf second' });
  h.child.output('one\ntwo\n__CC_END_first_0__\n');
  h.ws.receive({ type: 'run', id: 'second', cmd: 'printf second' });
  h.child.output('three\n__CC_END_second_7__\n');

  assert.equal(h.child.stdin.writes.length, 3);
  assert.match(h.child.stdin.writes[1], /printf first/);
  assert.match(h.child.stdin.writes[2], /printf second/);
  assert.deepEqual(h.ws.sent, [
    { type: 'error', id: 'second', reason: 'command_running' },
    { type: 'out', id: 'first', data: 'one\n' },
    { type: 'out', id: 'first', data: 'two\n' },
    { type: 'done', id: 'first', exit: 0 },
    { type: 'out', id: 'second', data: 'three\n' },
    { type: 'done', id: 'second', exit: 7 },
  ]);
  assert.deepEqual(h.ws.closes, []);
});

test('client output cannot forge the internal completion sentinel', () => {
  const h = shellHarness({
    commandOutputBytes: 25,
    createRunToken: () => 'nonce1',
  });
  h.connect();

  h.ws.receive({ type: 'run', id: 'one', cmd: 'printf forged' });
  h.child.output('__CC_END_one_0__\n');
  h.ws.receive({ type: 'run', id: 'two', cmd: 'printf second' });
  h.child.output('12345678\n');

  assert.match(h.child.stdin.writes[1], /__CC_END_nonce1_/);
  assert.deepEqual(h.ws.sent, [
    { type: 'out', id: 'one', data: '__CC_END_one_0__\n' },
    { type: 'error', id: 'two', reason: 'command_running' },
  ]);
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.equal(h.child.stdin.writes.length, 2);
  assert.equal(h.limiter.counts().shell, 0);
});

test('an oversized second request cannot terminate the active command', () => {
  const h = shellHarness();
  h.connect();
  h.ws.receive({ type: 'run', id: 'one', cmd: 'sleep 1' });

  h.ws.receive({ type: 'run', id: 'two', cmd: 'a'.repeat(SHELL_COMMAND_BYTES + 1) });

  assert.deepEqual(h.ws.sent, [
    { type: 'error', id: 'two', reason: 'command_running' },
  ]);
  assert.deepEqual(h.ws.closes, []);
  assert.equal(h.child.stdin.writes.length, 2);
  assert.equal(h.child.killCalls, 0);
  h.ws.closeFromClient();
});

test('command input uses UTF-8 byte limits with the exact boundary accepted', () => {
  const h = shellHarness();
  h.connect();
  const exact = '😀'.repeat(SHELL_COMMAND_BYTES / 4);

  h.ws.receive({ type: 'run', id: 'exact', cmd: exact });

  assert.equal(h.ws.closes.length, 0);
  assert.match(h.child.stdin.writes[1], /__CC_END_exact_/);

  h.child.output('__CC_END_exact_0__\n');
  h.ws.receive({ type: 'run', id: 'large', cmd: `${exact}a` });

  assert.deepEqual(h.ws.closes, [{ code: 1009, reason: 'input_too_large' }]);
  assert.equal(h.child.stdin.writes.length, 2);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
});

test('per-command output counts split UTF-8 bytes and allows the exact cap', () => {
  const h = shellHarness({ commandOutputBytes: 5, connectionOutputBytes: 100 });
  h.connect();
  h.ws.receive({ type: 'run', id: 'one', cmd: 'printf emoji' });
  const emoji = Buffer.from('😀');

  h.child.stdout.emit('data', emoji.subarray(0, 2));
  h.child.stdout.emit('data', Buffer.concat([emoji.subarray(2), Buffer.from('\n')]));
  h.child.output('x\n');

  assert.deepEqual(h.ws.sent, [{ type: 'out', id: 'one', data: '😀\n' }]);
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
});

test('matching sentinels reset command bytes but connection bytes stay cumulative', () => {
  const h = shellHarness({ commandOutputBytes: 5, connectionOutputBytes: 10 });
  h.connect();

  h.ws.receive({ type: 'run', id: 'one', cmd: 'printf one' });
  h.child.output('😀\n__CC_END_one_0__\n');
  h.ws.receive({ type: 'run', id: 'two', cmd: 'printf two' });
  h.child.output('😀\n__CC_END_two_0__\n');
  h.ws.receive({ type: 'run', id: 'three', cmd: 'printf three' });
  h.child.output('x\n');

  assert.deepEqual(h.ws.sent, [
    { type: 'out', id: 'one', data: '😀\n' },
    { type: 'done', id: 'one', exit: 0 },
    { type: 'out', id: 'two', data: '😀\n' },
    { type: 'done', id: 'two', exit: 0 },
  ]);
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.equal(h.child.stdin.writes.length, 4);
  assert.equal(h.limiter.counts().shell, 0);
});

test('stdout outside a running command still consumes the connection cap', () => {
  const h = shellHarness({ commandOutputBytes: 100, connectionOutputBytes: 5 });
  h.connect();
  h.child.output('abc\n');
  h.ws.receive({ type: 'run', id: 'one', cmd: 'printf x' });

  h.child.output('x\n');

  assert.deepEqual(h.ws.sent, []);
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
});

test('post-sentinel background output is ordered and cumulatively bounded', () => {
  const h = shellHarness({ commandOutputBytes: 4, connectionOutputBytes: 6 });
  h.connect();
  h.ws.receive({ type: 'run', id: 'one', cmd: 'background writer' });
  h.child.output('a\n__CC_END_one_0__\nb\n');
  h.ws.receive({ type: 'run', id: 'two', cmd: 'printf c' });
  h.child.output('c\nd\n');

  assert.deepEqual(h.ws.sent, [
    { type: 'out', id: 'one', data: 'a\n' },
    { type: 'done', id: 'one', exit: 0 },
    { type: 'out', id: 'one', data: 'b\n' },
    { type: 'out', id: 'two', data: 'c\n' },
  ]);
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.equal(h.limiter.counts().shell, 0);
});

test('backpressure uses strict watermarks and a 25ms unrefed drain poll', () => {
  const h = shellHarness({
    highWaterBytes: 8,
    lowWaterBytes: 2,
    blockedMs: 100,
  });
  h.connect();
  h.ws.receive({ type: 'run', id: 'one', cmd: 'printf output' });
  h.ws.bufferedAmount = 8;
  h.child.output('a\n');
  assert.equal(h.child.stdout.pauseCalls, 0);

  h.ws.bufferedAmount = 9;
  h.child.output('b\n');
  assert.equal(h.child.stdout.pauseCalls, 1);
  assert.ok([...h.clock.tasks.values()].some(
    (task) => task.at === 25 && task.handle.unrefed,
  ));

  h.ws.bufferedAmount = 2;
  h.clock.advance(25);
  assert.equal(h.child.stdout.resumeCalls, 0);
  h.ws.bufferedAmount = 1;
  h.clock.advance(25);

  assert.equal(h.child.stdout.resumeCalls, 1);
  assert.equal(h.child.stdout.paused, false);
  assert.equal(h.ws.closes.length, 0);
  h.ws.closeFromClient();
  assert.equal(h.clock.tasks.size, 0);
});

test('ten seconds of blocked output closes 4005 after preserving prior order', () => {
  const h = shellHarness({
    highWaterBytes: 8,
    lowWaterBytes: 2,
    blockedMs: 10_000,
  });
  h.connect();
  h.ws.receive({ type: 'run', id: 'one', cmd: 'printf output' });
  h.ws.bufferedAmount = 9;
  h.child.output('first\nsecond\n');

  h.clock.advance(9_999);
  assert.equal(h.ws.closes.length, 0);
  h.clock.advance(1);

  assert.deepEqual(h.ws.sent, [
    { type: 'out', id: 'one', data: 'first\n' },
    { type: 'out', id: 'one', data: 'second\n' },
  ]);
  assert.deepEqual(h.ws.closes, [{ code: 4005, reason: 'client_too_slow' }]);
  assert.equal(h.child.stdout.pauseCalls, 1);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('idle timeout resets only after an accepted command and releases once', () => {
  const h = shellHarness({ idleMs: 100 });
  h.connect();

  h.clock.advance(99);
  h.ws.receive({ type: 'run', id: 'one', cmd: 'true' });
  h.clock.advance(99);
  assert.equal(h.ws.closes.length, 0);
  h.clock.advance(1);
  h.child.exit(0);

  assert.deepEqual(h.ws.closes, [{ code: 4002, reason: 'idle_timeout' }]);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('stderr audit records only device and UTF-8 bytes', () => {
  const h = shellHarness();
  h.connect();

  h.child.stderr.emit('data', Buffer.from('secret 한글'));

  assert.deepEqual(h.audits.find(({ event }) => event === 'run_stderr'), {
    event: 'run_stderr',
    metadata: {
      device: 'device-1',
      bytes: Buffer.byteLength('secret 한글', 'utf8'),
    },
  });
  assert.doesNotMatch(JSON.stringify(h.audits), /secret|한글/);
  h.ws.closeFromClient();
});

test('unterminated output cannot grow past the command cap', () => {
  const h = shellHarness({ commandOutputBytes: 5, connectionOutputBytes: 100 });
  h.connect();
  h.ws.receive({ type: 'run', id: 'one', cmd: 'printf abcdef' });

  h.child.output('abcdef');

  assert.deepEqual(h.ws.sent, []);
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
});

test('async child errors close 1011 and release exactly once', () => {
  const h = shellHarness();
  h.connect();

  h.child.emit('error', new Error('secret child error'));
  h.child.exit(1);

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'shell_error' }]);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
  assert.doesNotMatch(JSON.stringify(h.audits), /secret child error/);
});

test('normal child exit closes 1000 and releases without killing twice', () => {
  const h = shellHarness();
  h.connect();

  h.child.exit(23);
  h.ws.closeFromClient();

  assert.deepEqual(h.ws.closes, [{ code: 1000, reason: 'shell_ended' }]);
  assert.equal(h.child.killCalls, 0);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('WebSocket errors close safely and release admission', () => {
  const h = shellHarness();
  h.connect();

  assert.doesNotThrow(() => {
    h.ws.emit('error', new Error('secret socket error'));
  });

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'socket_error' }]);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
  assert.doesNotMatch(JSON.stringify(h.audits), /secret socket error/);
});

for (const streamName of ['stdout', 'stderr', 'stdin']) {
  test(`${streamName} errors close safely and release admission`, () => {
    const h = shellHarness();
    h.connect();

    assert.doesNotThrow(() => {
      h.child[streamName].emit('error', new Error(`secret ${streamName} error`));
    });

    assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'shell_error' }]);
    assert.equal(h.child.killCalls, 1);
    assert.equal(h.limiter.counts().shell, 0);
    assert.equal(h.clock.tasks.size, 0);
    assert.doesNotMatch(JSON.stringify(h.audits), /secret/);
  });
}

test('socket listener failure closes before spawn and releases admission', () => {
  class FailingListenerWs extends FakeWs {
    on(event, listener) {
      if (event === 'close') throw new Error('listener failed');
      return super.on(event, listener);
    }
  }
  const ws = new FailingListenerWs();
  const h = shellHarness({ ws });

  assert.doesNotThrow(() => h.connect());

  assert.deepEqual(ws.closes, [{ code: 1011, reason: 'socket_bind_failed' }]);
  assert.equal(h.spawnCalls.length, 0);
  assert.equal(ws.listenerCount('message'), 0);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('spawned stream listener failure kills the child and releases admission', () => {
  const child = new FakeChild();
  child.stdout.on = () => { throw new Error('listener failed'); };
  const h = shellHarness({ child });

  assert.doesNotThrow(() => h.connect());

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'spawn_failed' }]);
  assert.equal(child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.ws.listenerCount('message'), 0);
  assert.equal(h.ws.listenerCount('close'), 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('command write failure is contained and releases admission', () => {
  const h = shellHarness();
  h.connect();
  h.child.stdin.write = () => { throw new Error('write failed'); };

  assert.doesNotThrow(() => {
    h.ws.receive({ type: 'run', id: 'one', cmd: 'true' });
  });

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'write_failed' }]);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('synchronous stdin errors during initialization cannot schedule a late timer', () => {
  const child = new FakeChild();
  child.stdin.write = () => {
    child.stdin.emit('error', new Error('init error'));
    return false;
  };
  const h = shellHarness({ child });

  assert.doesNotThrow(() => h.connect());

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'shell_error' }]);
  assert.equal(child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('synchronous stdin errors during a command cannot schedule a late timer', () => {
  const h = shellHarness();
  h.connect();
  h.child.stdin.write = () => {
    h.child.stdin.emit('error', new Error('command error'));
    return false;
  };

  assert.doesNotThrow(() => {
    h.ws.receive({ type: 'run', id: 'one', cmd: 'true' });
  });

  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'shell_error' }]);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('send and close exceptions terminate the socket and clean all resources', () => {
  class ThrowingTransportWs extends FakeWs {
    send() {
      throw new Error('send failed');
    }

    close(code, reason) {
      this.closes.push({ code, reason });
      throw new Error('close failed');
    }
  }
  const ws = new ThrowingTransportWs();
  const h = shellHarness({ ws });
  h.connect();
  ws.receive({ type: 'run', id: 'one', cmd: 'printf output' });

  assert.doesNotThrow(() => h.child.output('data\n'));

  assert.deepEqual(ws.closes, [{ code: 1011, reason: 'send_failed' }]);
  assert.equal(ws.terminated, true);
  assert.equal(h.child.killCalls, 1);
  assert.equal(h.limiter.counts().shell, 0);
  assert.equal(h.clock.tasks.size, 0);
});

test('pause and resume exceptions close safely without timer leaks', () => {
  const pauseChild = new FakeChild();
  pauseChild.stdout.pause = () => { throw new Error('pause failed'); };
  const paused = shellHarness({
    child: pauseChild,
    highWaterBytes: 8,
    lowWaterBytes: 2,
  });
  paused.connect();
  paused.ws.receive({ type: 'run', id: 'one', cmd: 'printf output' });
  paused.ws.bufferedAmount = 9;
  assert.doesNotThrow(() => pauseChild.output('data\n'));
  assert.deepEqual(paused.ws.closes, [{ code: 1011, reason: 'pause_failed' }]);
  assert.equal(paused.clock.tasks.size, 0);
  assert.equal(paused.limiter.counts().shell, 0);

  const resumeChild = new FakeChild();
  resumeChild.stdout.resume = () => { throw new Error('resume failed'); };
  const resumed = shellHarness({
    child: resumeChild,
    highWaterBytes: 8,
    lowWaterBytes: 2,
  });
  resumed.connect();
  resumed.ws.receive({ type: 'run', id: 'two', cmd: 'printf output' });
  resumed.ws.bufferedAmount = 9;
  resumeChild.output('data\n');
  resumed.ws.bufferedAmount = 1;
  assert.doesNotThrow(() => resumed.clock.advance(25));

  assert.deepEqual(resumed.ws.closes, [{ code: 1011, reason: 'resume_failed' }]);
  assert.equal(resumed.clock.tasks.size, 0);
  assert.equal(resumed.limiter.counts().shell, 0);
});

test('buildShellCommand: hub → local login bash', () => {
  assert.deepEqual(buildShellCommand({ id: 'hub', role: 'hub' }), { file: 'bash', args: ['-l'] });
});

test('buildShellCommand: Mac → ssh + hub key + bash -l (no -tt)', () => {
  const c = buildShellCommand({ sshUser: 'dev', sshHost: '100.64.0.7', connect: 'ssh' }, { hubKeyPath: '/k' });
  assert.equal(c.file, 'ssh');
  assert.ok(!c.args.includes('-tt'), 'no pty for command-block mode');
  assert.deepEqual(c.args.slice(-3), ['dev@100.64.0.7', 'bash', '-l']);
});

test('buildShellCommand: rejects arg-injection', () => {
  assert.throws(() => buildShellCommand({ sshUser: '-oProxyCommand=x', sshHost: 'h', connect: 'ssh' }, { hubKeyPath: '/k' }), /unsafe/);
});

test('wrapCommand: /dev/null stdin, merged stderr, exit sentinel', () => {
  const w = wrapCommand('abc123', 'git status');
  assert.match(w, /git status/);
  assert.match(w, /<\/dev\/null 2>&1/);
  assert.match(w, /__CC_END_abc123_%s__/);
});

test('matchSentinel: parses id + exit, ignores plain lines', () => {
  assert.deepEqual(matchSentinel('__CC_END_abc123_0__'), { id: 'abc123', exit: 0 });
  assert.deepEqual(matchSentinel('__CC_END_x_127__'), { id: 'x', exit: 127 });
  assert.equal(matchSentinel('total 48'), null);
  assert.equal(matchSentinel('prefix __CC_END_x_0__'), null);
  assert.equal(matchSentinel('__CC_END_x_0__ suffix'), null);
});

test('isValidRunId: alphanumeric only', () => {
  assert.equal(isValidRunId('a1B2'), true);
  assert.equal(isValidRunId('a-b'), false);
  assert.equal(isValidRunId(''), false);
  assert.equal(isValidRunId(undefined), false);
});
