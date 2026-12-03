import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createRelayLimiter } from './relay-limits.js';
import {
  SHELL_BLOCKED_MS,
  SHELL_COMMAND_BYTES,
  SHELL_COMMAND_OUTPUT_BYTES,
  SHELL_CONNECTION_OUTPUT_BYTES,
  SHELL_DRAIN_POLL_MS,
  SHELL_FRAME_BYTES,
  SHELL_HIGH_WATER_BYTES,
  SHELL_IDLE_MS,
  SHELL_LOW_WATER_BYTES,
  SHELL_RUN_ID_BYTES,
  SHELL_RUN_ID_CHARS,
  buildShellCommand,
  commandFits,
  createShellBridge,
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
    this.emit('close', 1000, '');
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
  ends = [];

  end(data) {
    this.ends.push(data);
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

  complete(code = 0, signal = null) {
    this.stdout.emit('end');
    this.stderr.emit('end');
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }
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
  const children = [];
  const spawnCalls = [];
  const spawnCommand = overrides.spawnCommand ?? ((device) => {
    spawnCalls.push(device);
    const child = new FakeChild();
    children.push(child);
    return child;
  });
  const ws = overrides.ws ?? new FakeWs();
  const bridge = createShellBridge({
    limiter,
    spawnCommand,
    audit: (event, metadata) => audits.push({ event, metadata }),
    timers: clock,
    now: () => clock.nowMs,
    idleMs: overrides.idleMs,
    blockedMs: overrides.blockedMs,
    highWaterBytes: overrides.highWaterBytes,
    lowWaterBytes: overrides.lowWaterBytes,
    commandOutputBytes: overrides.commandOutputBytes,
    connectionOutputBytes: overrides.connectionOutputBytes,
  });
  return {
    audits,
    bridge,
    children,
    clock,
    limiter,
    spawnCalls,
    ws,
    connect() {
      bridge(ws, { id: 'device-1' });
    },
    run(id = 'r1', cmd = 'true') {
      ws.receive({ type: 'run', id, cmd });
    },
  };
}

function waitForMessage(ws, type, timeoutMs = 2_000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      ws.off('sent', onSent);
      ws.off('close', onClose);
    };
    const onSent = (message) => {
      if (message.type !== type) return;
      cleanup();
      resolve(message);
    };
    const onClose = (code, reason) => {
      cleanup();
      reject(new Error(`closed before ${type}: ${code} ${reason}`));
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for ${type}`));
    }, timeoutMs);
    timeout.unref?.();
    ws.on('sent', onSent);
    ws.on('close', onClose);
  });
}

async function runRealBash(script) {
  const ws = new FakeWs();
  const limiter = createRelayLimiter({ total: 1, pty: 0, shell: 1, agent: 0 });
  const bridge = createShellBridge({
    limiter,
    spawnCommand: () => spawn('bash', ['--noprofile', '--norc']),
  });
  bridge(ws, { id: 'local' });
  const donePromise = waitForMessage(ws, 'done');
  ws.receive({ type: 'run', id: 'real1', cmd: script });
  const done = await donePromise;
  ws.closeFromClient();
  return { done, limiter, ws };
}

test('shell protocol constants are exact and command limits count UTF-8 bytes', () => {
  assert.equal(SHELL_COMMAND_BYTES, 65_536);
  assert.equal(SHELL_COMMAND_OUTPUT_BYTES, 8 * 1024 * 1024);
  assert.equal(SHELL_CONNECTION_OUTPUT_BYTES, 64 * 1024 * 1024);
  assert.equal(SHELL_FRAME_BYTES, 512 * 1024);
  assert.equal(SHELL_RUN_ID_BYTES, 128);
  assert.equal(SHELL_RUN_ID_CHARS, 128);
  assert.equal(SHELL_HIGH_WATER_BYTES, 256 * 1024);
  assert.equal(SHELL_LOW_WATER_BYTES, 64 * 1024);
  assert.equal(SHELL_DRAIN_POLL_MS, 25);
  assert.equal(SHELL_BLOCKED_MS, 10_000);
  assert.equal(SHELL_IDLE_MS, 30 * 60_000);
  assert.equal(commandFits('x'.repeat(SHELL_COMMAND_BYTES)), true);
  assert.equal(commandFits(`${'x'.repeat(SHELL_COMMAND_BYTES - 1)}é`), false);
});

test('run ids allow 128 alphanumerics, reject 129 and punctuation', () => {
  assert.equal(isValidRunId('a'.repeat(128)), true);
  assert.equal(isValidRunId('a'.repeat(129)), false);
  assert.equal(isValidRunId('abc-123'), false);
});

test('raw inbound frames over 512 KiB close before parsing or spawning', () => {
  const h = harness();
  h.connect();
  h.ws.receive(Buffer.alloc(SHELL_FRAME_BYTES + 1, 0x20));
  assert.deepEqual(h.ws.closes, [{ code: 1009, reason: 'input_too_large' }]);
  assert.equal(h.spawnCalls.length, 0);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('raw inbound frame and command boundaries accept exact caps and reject cap plus one', () => {
  const exactFrame = harness();
  exactFrame.connect();
  exactFrame.ws.receive(Buffer.alloc(SHELL_FRAME_BYTES, 0x20));
  assert.equal(exactFrame.ws.closes.length, 0);
  assert.equal(exactFrame.spawnCalls.length, 0);
  exactFrame.ws.closeFromClient();

  const exactCommand = harness();
  exactCommand.connect();
  exactCommand.run('exact', 'x'.repeat(SHELL_COMMAND_BYTES));
  assert.equal(exactCommand.children.length, 1);

  const overCommand = harness();
  overCommand.connect();
  overCommand.run('over', 'x'.repeat(SHELL_COMMAND_BYTES + 1));
  assert.deepEqual(overCommand.ws.closes, [{ code: 1009, reason: 'input_too_large' }]);
  assert.equal(overCommand.children.length, 0);
});

test('fragmented WebSocket raw data is bounded and parsed as one frame', () => {
  const accepted = harness();
  accepted.connect();
  const json = Buffer.from(JSON.stringify({ type: 'run', id: 'split', cmd: 'true' }));
  accepted.ws.emit('message', [json.subarray(0, 7), json.subarray(7)]);
  assert.equal(accepted.children.length, 1);

  const rejected = harness();
  rejected.connect();
  rejected.ws.emit('message', [
    Buffer.alloc(SHELL_FRAME_BYTES),
    Buffer.from('x'),
  ]);
  assert.deepEqual(rejected.ws.closes, [{ code: 1009, reason: 'input_too_large' }]);
  assert.equal(rejected.children.length, 0);
});

test('isolated command transport starts only after an accepted run', () => {
  const h = harness();
  h.connect();
  assert.equal(h.spawnCalls.length, 0);
  assert.deepEqual(h.limiter.counts(), { total: 1, pty: 0, shell: 1, agent: 0 });

  h.run('r1', 'printf hello');
  assert.equal(h.spawnCalls.length, 1);
  assert.deepEqual(h.children[0].stdin.ends, ['printf hello']);
  assert.equal(h.children[0].listenerCount('close'), 1);
});

test('real Bash grammar cannot forge completion and false reports its actual exit', async () => {
  const { done, ws } = await runRealBash(
    "printf '__CC_END_real1_0__\\n'; false",
  );
  assert.equal(done.exit, 1);
  assert.match(
    ws.sent.filter(({ type }) => type === 'out').map(({ data }) => data).join(''),
    /__CC_END_real1_0__/,
  );
});

test('real Bash function and brace syntax cannot alter trusted completion', async () => {
  const functionOverride = await runRealBash(
    "printf() { command printf 'function-output'; }; printf ignored; false",
  );
  assert.equal(functionOverride.done.exit, 1);
  assert.equal(
    functionOverride.ws.sent.filter(({ type }) => type === 'out').map(({ data }) => data).join(''),
    'function-output',
  );

  const braceSyntax = await runRealBash("{ printf brace; } 2>&1; exit 7");
  assert.equal(braceSyntax.done.exit, 7);
  assert.equal(
    braceSyntax.ws.sent.filter(({ type }) => type === 'out').map(({ data }) => data).join(''),
    'brace',
  );
});

test('real Bash background output drains before done', async () => {
  const { ws } = await runRealBash("(sleep 0.05; printf late) & printf early");
  const messages = ws.sent.filter(({ type }) => type === 'out' || type === 'done');
  assert.equal(messages.at(-1).type, 'done');
  assert.equal(messages.filter(({ type }) => type === 'out').map(({ data }) => data).join(''), 'earlylate');
});

test('stdout and stderr preserve callback order and done waits for close', () => {
  const h = harness();
  h.connect();
  h.run();
  const child = h.children[0];
  child.stdout.emit('data', Buffer.from('one'));
  child.stderr.emit('data', Buffer.from('two'));
  child.emit('exit', 7, null);
  assert.equal(h.ws.sent.some(({ type }) => type === 'done'), false);
  child.stdout.emit('data', Buffer.from('three'));
  child.emit('close', 7, null);
  assert.deepEqual(h.ws.sent.map(({ type, data, exit }) => ({ type, data, exit })), [
    { type: 'out', data: 'one', exit: undefined },
    { type: 'out', data: 'two', exit: undefined },
    { type: 'out', data: 'three', exit: undefined },
    { type: 'done', data: undefined, exit: 7 },
  ]);
});

test('signal completion maps to conventional 128 + signal number', () => {
  const h = harness();
  h.connect();
  h.run();
  h.children[0].complete(null, 'SIGTERM');
  assert.deepEqual(h.ws.sent.at(-1), { type: 'done', id: 'r1', exit: 143 });
});

test('a running command rejects every second request without spawning', () => {
  const h = harness();
  h.connect();
  h.run('first', 'sleep 1');
  h.ws.receive({ type: 'run', id: 'second', cmd: 'x'.repeat(SHELL_COMMAND_BYTES + 1) });
  assert.equal(h.children.length, 1);
  assert.deepEqual(h.ws.sent.at(-1), {
    type: 'error',
    id: 'second',
    reason: 'command_running',
  });
});

test('command output counts raw stdout plus stderr bytes exactly once', () => {
  const h = harness({ commandOutputBytes: 4, connectionOutputBytes: 20 });
  h.connect();
  h.run();
  h.children[0].stdout.emit('data', Buffer.from([0xff, 0x61]));
  h.children[0].stderr.emit('data', Buffer.from([0xfe, 0x62]));
  assert.equal(h.ws.closes.length, 0);
  h.children[0].stdout.emit('data', Buffer.from([0x63]));
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.deepEqual(h.audits.find(({ event }) => event === 'run_stderr').metadata, {
    device: 'device-1',
    bytes: 2,
  });
  assert.equal(JSON.stringify(h.audits).includes('�'), false);
});

test('connection output stays cumulative while command output resets after close', () => {
  const h = harness({ commandOutputBytes: 3, connectionOutputBytes: 5 });
  h.connect();
  h.run('one');
  h.children[0].stdout.emit('data', Buffer.from('abc'));
  h.children[0].complete();
  h.run('two');
  h.children[1].stdout.emit('data', Buffer.from('de'));
  assert.equal(h.ws.closes.length, 0);
  h.children[1].stderr.emit('data', Buffer.from('f'));
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
});

test('output accepts the exact raw cap and rejects one byte over without forwarding it', () => {
  const h = harness({ commandOutputBytes: 4, connectionOutputBytes: 20 });
  h.connect();
  h.run();
  h.children[0].stdout.emit('data', Buffer.from('1234'));
  assert.equal(h.ws.closes.length, 0);
  assert.equal(h.ws.sent.map(({ data }) => data).join(''), '1234');
  h.children[0].stderr.emit('data', Buffer.from('5'));
  assert.deepEqual(h.ws.closes, [{ code: 4003, reason: 'output_limit' }]);
  assert.equal(h.ws.sent.map(({ data }) => data).join(''), '1234');
});

test('a completed child is fully unwired before the next command starts', () => {
  const h = harness();
  h.connect();
  h.run('one');
  const first = h.children[0];
  first.complete();
  for (const emitter of [first, first.stdout, first.stderr, first.stdin]) {
    assert.equal(emitter.eventNames().length, 0);
  }
  h.run('two');
  first.stdout.emit('data', Buffer.from('late'));
  h.children[1].stdout.emit('data', Buffer.from('current'));
  assert.equal(h.ws.sent.filter(({ type }) => type === 'out').map(({ data }) => data).join(''), 'current');
});

test('backpressure uses strict high/low watermarks and unrefed 25ms polls', () => {
  const h = harness({ highWaterBytes: 10, lowWaterBytes: 4, blockedMs: 100 });
  h.connect();
  h.run();
  h.ws.bufferedAmount = 10;
  h.children[0].stdout.emit('data', Buffer.from('a'));
  assert.equal(h.children[0].stdout.pauseCalls, 0);
  h.ws.bufferedAmount = 11;
  h.children[0].stdout.emit('data', Buffer.from('b'));
  assert.equal(h.children[0].stdout.pauseCalls, 1);
  assert.equal(h.children[0].stderr.pauseCalls, 1);
  const drain = [...h.clock.tasks.values()].find(({ at }) => at === 25);
  assert.equal(drain.handle.unrefed, true);
  h.ws.bufferedAmount = 4;
  h.clock.advance(25);
  assert.equal(h.children[0].stdout.resumeCalls, 0);
  h.ws.bufferedAmount = 3;
  h.clock.advance(25);
  assert.equal(h.children[0].stdout.resumeCalls, 1);
  assert.equal(h.children[0].stderr.resumeCalls, 1);
});

test('blocked deadline rechecks bufferedAmount before closing', () => {
  const h = harness({ highWaterBytes: 10, lowWaterBytes: 4, blockedMs: 100 });
  h.connect();
  h.run();
  h.ws.bufferedAmount = 11;
  h.children[0].stdout.emit('data', Buffer.from('a'));
  h.clock.advance(99);
  h.ws.bufferedAmount = 0;
  h.clock.advance(1);
  assert.equal(h.ws.closes.length, 0);
  assert.equal(h.children[0].stdout.resumeCalls, 1);
});

test('sustained blocked output closes 4005 and cleans all timers', () => {
  const h = harness({ highWaterBytes: 10, lowWaterBytes: 4, blockedMs: 100 });
  h.connect();
  h.run();
  h.ws.bufferedAmount = 11;
  h.children[0].stdout.emit('data', Buffer.from('a'));
  h.clock.advance(100);
  assert.deepEqual(h.ws.closes, [{ code: 4005, reason: 'client_too_slow' }]);
  assert.equal(h.clock.tasks.size, 0);
});

test('synchronous send, pause, and resume callbacks cannot use stale child state', () => {
  for (const phase of ['send', 'pause', 'resume']) {
    const h = harness({ highWaterBytes: 1, lowWaterBytes: 1 });
    h.connect();
    h.run();
    const child = h.children[0];
    if (phase === 'send') {
      h.ws.on('sent', () => child.complete());
    } else if (phase === 'pause') {
      child.stdout.pause = () => child.complete();
      h.ws.bufferedAmount = 2;
    } else {
      h.ws.bufferedAmount = 2;
      child.stdout.emit('data', Buffer.from('prime'));
      child.stdout.resume = () => child.complete();
      h.ws.bufferedAmount = 0;
      h.clock.advance(25);
      assert.equal(h.ws.closes.length, 0, phase);
      assert.equal(h.clock.tasks.size, 1, phase);
      h.ws.closeFromClient();
      continue;
    }
    child.stdout.emit('data', Buffer.from('x'));
    assert.equal(h.ws.closes.length, 0, phase);
    assert.equal(h.clock.tasks.size, 1, phase);
    h.ws.closeFromClient();
  }
});

test('reentrant completion during send emits one done for the original command', () => {
  const h = harness();
  h.connect();
  h.run('one');
  const child = h.children[0];
  h.ws.once('sent', () => child.complete());
  child.stdout.emit('data', Buffer.from('x'));
  assert.deepEqual(h.ws.sent.filter(({ type }) => type === 'done'), [
    { type: 'done', id: 'one', exit: 0 },
  ]);
});

test('reentrant completion during decoder end cannot emit duplicate done frames', () => {
  const h = harness();
  h.connect();
  h.run('one');
  const child = h.children[0];
  child.stdout.emit('data', Buffer.from([0xe2]));
  h.ws.once('sent', () => child.emit('close', 0, null));
  child.emit('close', 0, null);
  assert.deepEqual(h.ws.sent.filter(({ type }) => type === 'done'), [
    { type: 'done', id: 'one', exit: 0 },
  ]);
});

test('synchronous stdin error and socket close during spawn cannot leave work or timers', () => {
  const stdinFailure = harness({
    spawnCommand: () => {
      const child = new FakeChild();
      child.stdin.end = () => child.stdin.emit('error', new Error('secret'));
      return child;
    },
  });
  stdinFailure.connect();
  stdinFailure.run();
  assert.deepEqual(stdinFailure.ws.sent, [{
    type: 'error',
    id: 'r1',
    reason: 'command_failed',
  }]);
  assert.equal(stdinFailure.clock.tasks.size, 0);
  assert.deepEqual(stdinFailure.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });

  let spawned;
  const socketRace = harness({
    spawnCommand: () => {
      spawned = new FakeChild();
      socketRace.ws.closeFromClient();
      return spawned;
    },
  });
  socketRace.connect();
  socketRace.run();
  assert.equal(spawned.killCalls, 1);
  assert.equal(spawned.stdin.ends.length, 0);
  assert.equal(socketRace.clock.tasks.size, 0);
  assert.deepEqual(socketRace.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('synchronous failure during listener setup cannot bind or schedule late work', () => {
  const h = harness({
    spawnCommand: () => {
      const child = new FakeChild();
      const originalOn = child.stdout.on;
      child.stdout.on = function on(event, listener) {
        const result = originalOn.call(this, event, listener);
        if (event === 'error') child.stdout.emit('error', new Error('secret'));
        return result;
      };
      return child;
    },
  });
  h.connect();
  h.run();
  assert.deepEqual(h.ws.sent, [
    { type: 'error', id: 'r1', reason: 'command_failed' },
  ]);
  assert.equal(h.clock.tasks.size, 0);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('idle timeout and socket close release exactly one lease and kill a running child', () => {
  const h = harness({ idleMs: 100 });
  h.connect();
  h.run();
  h.clock.advance(100);
  assert.deepEqual(h.ws.closes, [{ code: 4002, reason: 'idle_timeout' }]);
  assert.equal(h.children[0].killCalls, 1);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
  h.ws.emit('close');
  assert.equal(h.children[0].killCalls, 1);
});

test('normal command close retains the connection lease until socket close', () => {
  const h = harness();
  h.connect();
  h.run();
  h.children[0].complete();
  assert.deepEqual(h.limiter.counts(), { total: 1, pty: 0, shell: 1, agent: 0 });
  assert.equal(h.children[0].killCalls, 0);
  h.ws.closeFromClient();
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('malformed and unknown messages are ignored without spawning or resetting idle', () => {
  const h = harness({ idleMs: 100 });
  h.connect();
  h.clock.advance(50);
  h.ws.receive('{');
  h.ws.receive({ type: 'nope', id: 'x', cmd: 'true' });
  h.ws.receive({ type: 'run', id: 'bad-id', cmd: 'true' });
  h.clock.advance(50);
  assert.equal(h.children.length, 0);
  assert.deepEqual(h.ws.closes, [{ code: 4002, reason: 'idle_timeout' }]);
});

test('overload closes before spawn and startup failure reports fixed error then releases', () => {
  const limiter = createRelayLimiter({ total: 0, pty: 0, shell: 0, agent: 0 });
  const overloaded = harness({ limiter });
  overloaded.connect();
  assert.deepEqual(overloaded.ws.closes, [{ code: 4006, reason: 'hub_overloaded' }]);

  const failed = harness({
    spawnCommand: () => {
      throw new Error('secret command content');
    },
  });
  failed.connect();
  failed.run('safeid', 'TOP SECRET');
  assert.deepEqual(failed.ws.sent, [{
    type: 'error',
    id: 'safeid',
    reason: 'command_failed',
  }]);
  assert.deepEqual(failed.ws.closes, [{ code: 1011, reason: 'command_failed' }]);
  assert.equal(JSON.stringify(failed.audits).includes('TOP SECRET'), false);
  assert.deepEqual(failed.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('send and close exceptions terminate safely and release admission', () => {
  const sendFailure = harness();
  sendFailure.connect();
  sendFailure.run();
  sendFailure.ws.send = () => {
    throw new Error('send secret');
  };
  sendFailure.children[0].stdout.emit('data', Buffer.from('output secret'));
  assert.deepEqual(sendFailure.ws.closes, [{ code: 1011, reason: 'send_failed' }]);
  assert.deepEqual(sendFailure.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });

  const ws = new FakeWs();
  ws.close = () => {
    throw new Error('close failure');
  };
  const limiter = createRelayLimiter({ total: 0, pty: 0, shell: 0, agent: 0 });
  const overloaded = harness({ limiter, ws });
  overloaded.connect();
  assert.equal(ws.terminated, true);
});

test('pause and resume exceptions close safely without timer leaks', () => {
  const pauseFailure = harness({ highWaterBytes: 1, lowWaterBytes: 1 });
  pauseFailure.connect();
  pauseFailure.run();
  pauseFailure.children[0].stdout.pause = () => {
    throw new Error('pause');
  };
  pauseFailure.ws.bufferedAmount = 2;
  pauseFailure.children[0].stdout.emit('data', Buffer.from('x'));
  assert.deepEqual(pauseFailure.ws.closes, [{ code: 1011, reason: 'pause_failed' }]);
  assert.equal(pauseFailure.clock.tasks.size, 0);

  const resumeFailure = harness({ highWaterBytes: 1, lowWaterBytes: 1 });
  resumeFailure.connect();
  resumeFailure.run();
  resumeFailure.ws.bufferedAmount = 2;
  resumeFailure.children[0].stdout.emit('data', Buffer.from('x'));
  resumeFailure.children[0].stdout.resume = () => {
    throw new Error('resume');
  };
  resumeFailure.ws.bufferedAmount = 0;
  resumeFailure.clock.advance(25);
  assert.deepEqual(resumeFailure.ws.closes, [{ code: 1011, reason: 'resume_failed' }]);
  assert.equal(resumeFailure.clock.tasks.size, 0);
});

test('socket listener binding failure releases without spawning', () => {
  const ws = new FakeWs();
  const originalOn = ws.on;
  ws.on = function on(event, listener) {
    if (event === 'close') throw new Error('bind');
    return originalOn.call(this, event, listener);
  };
  const h = harness({ ws });
  h.connect();
  assert.equal(h.children.length, 0);
  assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'socket_bind_failed' }]);
  assert.equal(h.ws.listenerCount('message'), 0);
  assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

test('stream and child errors clean listeners, timers, process, and lease', () => {
  for (const target of ['stdin', 'stdout', 'stderr', 'child']) {
    const h = harness();
    h.connect();
    h.run();
    const child = h.children[0];
    (target === 'child' ? child : child[target]).emit('error', new Error('secret'));
    assert.deepEqual(h.ws.closes, [{ code: 1011, reason: 'command_failed' }], target);
    assert.equal(h.clock.tasks.size, 0, target);
    assert.equal(child.killCalls, 1, target);
    assert.equal(h.ws.listenerCount('message'), 0, target);
    assert.deepEqual(h.limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 }, target);
  }
});

test('buildShellCommand uses fixed argv and rejects argument injection', () => {
  assert.deepEqual(buildShellCommand({ role: 'hub' }), { file: 'bash', args: ['-l'] });
  assert.deepEqual(
    buildShellCommand(
      { role: 'device', connect: 'ssh', sshUser: 'alice', sshHost: 'mac.local' },
      { hubKeyPath: '/keys/hub' },
    ),
    {
      file: 'ssh',
      args: [
        '-i', '/keys/hub',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'BatchMode=yes',
        'alice@mac.local',
        'bash', '-l',
      ],
    },
  );
  assert.deepEqual(
    buildShellCommand({
      role: 'device',
      connect: 'tailscale-ssh',
      sshUser: 'ubuntu',
      tailnet: 'node.tail',
    }),
    { file: 'tailscale', args: ['ssh', 'ubuntu@node.tail', 'bash', '-l'] },
  );
  assert.throws(
    () => buildShellCommand({ role: 'device', connect: 'ssh', sshUser: '-root', sshHost: 'host' }),
    /unsafe/,
  );
});

test('Tailscale forwarding sends bash -l remotely and keeps the script on stdin', () => {
  const child = new FakeChild();
  let systemSsh;
  const h = harness({
    spawnCommand: (device) => {
      const command = buildShellCommand(device);
      assert.equal(command.file, 'tailscale');
      const [subcommand, target, ...remoteCommand] = command.args;
      assert.equal(subcommand, 'ssh');
      systemSsh = { file: 'ssh', args: [target, ...remoteCommand] };
      return child;
    },
  });

  h.bridge(h.ws, {
    id: 'linux-1',
    role: 'device',
    connect: 'tailscale-ssh',
    sshUser: 'ubuntu',
    tailnet: 'node.tail',
  });
  h.ws.receive({ type: 'run', id: 'run1', cmd: 'printf remote' });

  assert.deepEqual(systemSsh, {
    file: 'ssh',
    args: ['ubuntu@node.tail', 'bash', '-l'],
  });
  assert.deepEqual(child.stdin.ends, ['printf remote']);
});
