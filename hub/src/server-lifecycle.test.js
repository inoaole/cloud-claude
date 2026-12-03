import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPtyBridge, createShutdownHandler, jsonErrorHandler } from './server-lifecycle.js';

class FakeTimers {
  now = 0;
  nextId = 1;
  tasks = new Map();
  cleared = [];

  setTimeout(fn, delay) {
    const handle = this.nextId++;
    this.tasks.set(handle, { fn, at: this.now + delay });
    return handle;
  }

  clearTimeout(handle) {
    this.cleared.push(handle);
    this.tasks.delete(handle);
  }

  advance(ms) {
    const target = this.now + ms;
    while (true) {
      const next = [...this.tasks.entries()]
        .filter(([, task]) => task.at <= target)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) break;
      const [handle, task] = next;
      this.tasks.delete(handle);
      this.now = task.at;
      task.fn();
    }
    this.now = target;
  }
}

function shutdownHarness(overrides = {}) {
  const order = [];
  const exits = [];
  const timers = new FakeTimers();
  let closeCallback;
  const server = {
    close(callback) {
      order.push('server.close');
      closeCallback = callback;
    },
    ...overrides.server,
  };
  const ptySessions = {
    closeAll() {
      order.push('ptySessions.closeAll');
    },
    ...overrides.ptySessions,
  };
  const shutdown = createShutdownHandler({
    server,
    ptySessions,
    timers,
    deadlineMs: 5_000,
    exit: (code) => exits.push(code),
  });
  return {
    shutdown,
    order,
    exits,
    timers,
    get closeCallback() { return closeCallback; },
  };
}

test('PTY command failure closes only the upgraded WebSocket with 1011', () => {
  const closes = [];
  const rawWrites = [];
  const audits = [];
  let attachCalls = 0;
  const bridgePty = createPtyBridge({
    config: { marker: 'config' },
    buildCommands: () => { throw new Error('terminal-content-secret'); },
    ptySessions: { attach: () => { attachCalls += 1; } },
    audit: (event, metadata) => audits.push({ event, metadata }),
  });
  const ws = {
    close: (code, reason) => closes.push({ code, reason }),
    write: (data) => rawWrites.push(data),
  };

  bridgePty(ws, { id: 'unsafe-device' });

  assert.deepEqual(closes, [{ code: 1011, reason: 'command_failed' }]);
  assert.equal(attachCalls, 0);
  assert.deepEqual(rawWrites, [], 'an upgraded socket must not receive a raw HTTP rejection');
  assert.deepEqual(audits, [{
    event: 'pty_command_error',
    metadata: { device: 'unsafe-device' },
  }]);
  assert.doesNotMatch(JSON.stringify(audits), /terminal-content-secret/);
});

test('PTY command failure terminates the upgraded socket when close throws', () => {
  let terminated = 0;
  const bridgePty = createPtyBridge({
    config: {},
    buildCommands: () => { throw new Error('invalid device command'); },
    ptySessions: { attach: () => assert.fail('attach must not run') },
    audit: () => {},
  });
  const ws = {
    close: () => { throw new Error('close failed'); },
    terminate: () => { terminated += 1; },
  };

  assert.doesNotThrow(() => bridgePty(ws, { id: 'device-1' }));
  assert.equal(terminated, 1);
});

test('PTY command failure still closes the upgraded socket when audit throws', () => {
  const closes = [];
  const bridgePty = createPtyBridge({
    config: {},
    buildCommands: () => { throw new Error('invalid device command'); },
    ptySessions: { attach: () => assert.fail('attach must not run') },
    audit: () => { throw new Error('audit unavailable'); },
  });

  assert.doesNotThrow(() => bridgePty({
    close: (code, reason) => closes.push({ code, reason }),
  }, { id: 'device-1' }));
  assert.deepEqual(closes, [{ code: 1011, reason: 'command_failed' }]);
});

test('synchronous PTY attach failure cannot escape to raw HTTP rejection', () => {
  const closes = [];
  const rawWrites = [];
  const audits = [];
  const bridgePty = createPtyBridge({
    config: {},
    buildCommands: () => ({
      live: { file: 'tmux', args: ['new'] },
      capture: { file: 'tmux', args: ['capture-pane'] },
    }),
    ptySessions: { attach: () => { throw new Error('attach exploded'); } },
    audit: (event, metadata) => audits.push({ event, metadata }),
  });

  assert.doesNotThrow(() => bridgePty({
    close: (code, reason) => closes.push({ code, reason }),
    write: (data) => rawWrites.push(data),
  }, { id: 'device-1' }));
  assert.deepEqual(closes, [{ code: 1011, reason: 'attach_failed' }]);
  assert.deepEqual(rawWrites, []);
  assert.deepEqual(audits, [{
    event: 'pty_attach_error',
    metadata: { device: 'device-1' },
  }]);
});

test('shutdown closes PTYs before the server, is idempotent, and clears its deadline', () => {
  const h = shutdownHarness();

  h.shutdown();
  h.shutdown();

  assert.deepEqual(h.order, ['ptySessions.closeAll', 'server.close']);
  assert.deepEqual(h.exits, []);
  assert.equal(h.timers.tasks.size, 1);

  h.closeCallback();
  h.closeCallback(new Error('late duplicate callback'));

  assert.deepEqual(h.exits, [0]);
  assert.equal(h.timers.tasks.size, 0);
  assert.deepEqual(h.timers.cleared, [1]);
});

test('shutdown exits 1 when the server close callback reports an error', () => {
  const h = shutdownHarness();

  h.shutdown();
  h.closeCallback(new Error('server close failed'));

  assert.deepEqual(h.exits, [1]);
  assert.equal(h.timers.tasks.size, 0);
});

test('shutdown contains a synchronous server.close throw and exits 1 once', () => {
  const h = shutdownHarness({
    server: {
      close() {
        h.order.push('server.close');
        throw new Error('close exploded');
      },
    },
  });

  assert.doesNotThrow(() => h.shutdown());
  h.shutdown();

  assert.deepEqual(h.order, ['ptySessions.closeAll', 'server.close']);
  assert.deepEqual(h.exits, [1]);
  assert.equal(h.timers.tasks.size, 0);
});

test('shutdown treats PTY cleanup failure as nonzero but still closes the server', () => {
  const h = shutdownHarness({
    ptySessions: {
      closeAll() {
        h.order.push('ptySessions.closeAll');
        throw new Error('cleanup exploded');
      },
    },
  });

  assert.doesNotThrow(() => h.shutdown());
  h.closeCallback();

  assert.deepEqual(h.order, ['ptySessions.closeAll', 'server.close']);
  assert.deepEqual(h.exits, [1]);
});

test('shutdown hard deadline exits 1 once and ignores a late close callback', () => {
  const h = shutdownHarness();

  h.shutdown();
  h.timers.advance(4_999);
  assert.deepEqual(h.exits, []);

  h.timers.advance(1);
  assert.deepEqual(h.exits, [1]);
  assert.equal(h.timers.tasks.size, 0);

  h.closeCallback();
  h.shutdown();
  assert.deepEqual(h.exits, [1]);
  assert.deepEqual(h.order, ['ptySessions.closeAll', 'server.close']);
});

test('jsonErrorHandler: bad JSON 400, too large 413, other 500, never a stack', () => {
  const res = () => ({ code: 0, body: null, headersSent: false, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const audits = [];
  const h = jsonErrorHandler((e, x) => audits.push({ e, x }));
  const cases = [
    [Object.assign(new SyntaxError('Unexpected token'), { status: 400, type: 'entity.parse.failed' }), 400, 'bad_json'],
    [Object.assign(new Error('too big'), { status: 413, type: 'entity.too.large' }), 413, 'too_large'],
    [Object.assign(new Error('nope'), { status: 400 }), 400, 'bad_request'],
    [new Error('boom at /secret/path'), 500, 'server_error'],
  ];
  for (const [err, code, error] of cases) {
    const r = res();
    h(err, {}, r, () => assert.fail('next'));
    assert.equal(r.code, code);
    assert.deepEqual(r.body, { error });
  }
  assert.equal(audits.length, 1);
  const sent = res();
  sent.headersSent = true;
  let passed = null;
  h(new Error('late'), {}, sent, (e) => { passed = e; });
  assert.equal(passed.message, 'late');
});
