import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  issueWsToken,
  consumeWsToken,
  buildCommand,
  buildCaptureCommand,
  buildPtyCommands,
  originAllowed,
  terminalTaskFor,
} from './pty.js';

test('WS token is single-use and session-bound', () => {
  const { token, ttl } = issueWsToken('sid-1');
  assert.equal(ttl, 30);
  assert.equal(consumeWsToken(token), 'sid-1');
  assert.equal(consumeWsToken(token), null, 'second use is rejected');
});

test('WS token expires', () => {
  const t0 = 1_000_000;
  const { token } = issueWsToken('sid-2', t0);
  assert.equal(consumeWsToken(token, t0 + 31_000), null, 'expired token rejected');
});

test('consumeWsToken rejects unknown/empty tokens', () => {
  assert.equal(consumeWsToken(''), null);
  assert.equal(consumeWsToken('nope'), null);
});

test('buildCommand: hub → local tmux, no ssh hop', () => {
  const c = buildCommand({ id: 'hub', role: 'hub' }, { session: 'phone' });
  assert.deepEqual(c, { file: 'tmux', args: ['new', '-A', '-s', 'phone'] });
});

test('buildCommand: Mac → classic ssh with hub key + absolute tmux, fixed session', () => {
  const c = buildCommand(
    { id: 'macbook-pro', sshUser: 'dev', sshHost: '100.64.0.7', connect: 'ssh' },
    {
      hubKeyPath: '/home/ubuntu/.ssh/id_cloud_claude',
      macTmuxPath: '/opt/homebrew/bin/tmux',
      session: 'phone',
      connectTimeoutSec: 15,
    },
  );
  assert.equal(c.file, 'ssh');
  assert.ok(c.args.includes('-i') && c.args.includes('/home/ubuntu/.ssh/id_cloud_claude'));
  assert.ok(c.args.includes('ConnectTimeout=15'));
  assert.equal(c.args.at(-5), '/opt/homebrew/bin/tmux'); // tmux, then: new -A -s phone
  assert.deepEqual(c.args.slice(-3), ['-A', '-s', 'phone']);
  assert.equal(c.args.at(-6), 'dev@100.64.0.7'); // target precedes tmux
});

test('buildCommand: Linux peer → tailscale ssh', () => {
  const c = buildCommand({ id: 'box', connect: 'tailscale-ssh', sshUser: 'ubuntu', tailnet: 'box' });
  assert.equal(c.file, 'tailscale');
  assert.deepEqual(c.args, ['ssh', 'ubuntu@box', 'tmux', 'new', '-A', '-s', 'phone']);
});

test('buildCommand: rejects option-injection in device fields', () => {
  assert.throws(
    () => buildCommand({ id: 'x', connect: 'ssh', sshUser: '-oProxyCommand=calc', sshHost: '100.1.1.1' }, { hubKeyPath: '/k' }),
    /unsafe/,
  );
  assert.throws(
    () => buildCommand({ id: 'x', connect: 'ssh', sshUser: 'a', sshHost: 'host with space' }, { hubKeyPath: '/k' }),
    /unsafe/,
  );
});

test('buildCaptureCommand: hub uses local tmux with fixed capture argv', () => {
  const c = buildCaptureCommand(
    { id: 'hub', role: 'hub' },
    { session: 'phone', lines: 300 },
  );
  assert.deepEqual(c, {
    file: 'tmux',
    args: ['capture-pane', '-p', '-S', '-300', '-t', 'phone'],
  });
});

test('buildCaptureCommand: Linux peer uses tailscale ssh with fixed capture argv', () => {
  const c = buildCaptureCommand(
    { id: 'box', connect: 'tailscale-ssh', sshUser: 'ubuntu', tailnet: 'box' },
    { session: 'phone', lines: 300 },
  );
  assert.deepEqual(c, {
    file: 'tailscale',
    args: [
      'ssh', 'ubuntu@box', 'tmux',
      'capture-pane', '-p', '-S', '-300', '-t', 'phone',
    ],
  });
});

test('Tailscale forwarding starts PTY live and capture remote commands with tmux', () => {
  const device = {
    id: 'box',
    connect: 'tailscale-ssh',
    sshUser: 'ubuntu',
    tailnet: 'box',
  };
  const commands = [
    buildCommand(device, { session: 'phone' }),
    buildCaptureCommand(device, { session: 'phone', lines: 300 }),
  ];

  for (const command of commands) {
    const [subcommand, target, ...remoteCommand] = command.args;
    assert.equal(command.file, 'tailscale');
    assert.equal(subcommand, 'ssh');
    assert.equal(target, 'ubuntu@box');
    assert.equal(remoteCommand[0], 'tmux');
    assert.notEqual(remoteCommand[0], '--');
  }
});

test('buildCaptureCommand: Mac uses fixed argv and bounded lines', () => {
  const c = buildCaptureCommand(
    { id: 'mac', sshUser: 'dev', sshHost: '100.64.0.7', connect: 'ssh' },
    {
      hubKeyPath: '/k',
      macTmuxPath: '/opt/homebrew/bin/tmux',
      session: 'phone',
      lines: 300,
    },
  );
  assert.equal(c.file, 'ssh');
  assert.deepEqual(c.args.slice(-8), [
    'dev@100.64.0.7', '/opt/homebrew/bin/tmux',
    'capture-pane', '-p', '-S', '-300', '-t', 'phone',
  ]);
});

test('buildCaptureCommand: clamps line count and defaults invalid values', () => {
  const device = { id: 'hub', role: 'hub' };
  const capturedStart = (lines) => buildCaptureCommand(device, { lines }).args.at(3);

  assert.equal(capturedStart(-10), '-1');
  assert.equal(capturedStart(5000), '-2000');
  assert.equal(capturedStart('not-a-number'), '-300');
  assert.equal(capturedStart(undefined), '-300');
});

test('buildCaptureCommand: rejects unsafe classic and tailscale ssh targets', () => {
  assert.throws(
    () => buildCaptureCommand(
      { id: 'mac', connect: 'ssh', sshUser: 'dev', sshHost: '-oProxyCommand=calc' },
      { hubKeyPath: '/k' },
    ),
    /unsafe/,
  );
  assert.throws(
    () => buildCaptureCommand(
      { id: 'box', connect: 'tailscale-ssh', sshUser: 'bad user', tailnet: 'box' },
    ),
    /unsafe/,
  );
});

test('buildPtyCommands composes live and capture commands from shared config', () => {
  const commands = buildPtyCommands(
    { id: 'mac', sshUser: 'dev', sshHost: '100.64.0.7', connect: 'ssh' },
    {
      hubKeyPath: '/hub/key',
      macTmuxPath: '/custom/tmux',
      ptySession: 'phone',
      ptyLimits: { connectMs: 14_001, scrollbackLines: 450 },
    },
  );

  for (const command of [commands.live, commands.capture]) {
    assert.equal(command.file, 'ssh');
    assert.ok(command.args.includes('/hub/key'));
    assert.ok(command.args.includes('/custom/tmux'));
    assert.ok(command.args.includes('ConnectTimeout=15'));
    assert.equal(command.args.at(-1), 'phone');
  }
  assert.deepEqual(commands.live.args.slice(-4), ['new', '-A', '-s', 'phone']);
  assert.deepEqual(
    commands.capture.args.slice(-6),
    ['capture-pane', '-p', '-S', '-450', '-t', 'phone'],
  );
});

test('originAllowed: same host only', () => {
  assert.equal(originAllowed('https://cloud-claude-hub.tail.ts.net', 'cloud-claude-hub.tail.ts.net'), true);
  assert.equal(originAllowed('https://evil.example', 'cloud-claude-hub.tail.ts.net'), false);
  assert.equal(originAllowed('', 'host'), false);
  assert.equal(originAllowed('not a url', 'host'), false);
});

test('buildCommand adds -c cwd for a task terminal', () => {
  const hub = { id: 'hub', role: 'hub' };
  assert.deepEqual(buildCommand(hub, { session: 'cct-abcdefgh', cwd: '/r/app' }).args, ['new', '-A', '-s', 'cct-abcdefgh', '-c', '/r/app']);
  const mac = { id: 'mac', sshUser: 'u', sshHost: 'h' };
  assert.deepEqual(buildCommand(mac, { session: 'cct-abcdefgh', cwd: '/r/app', hubKeyPath: '/k' }).args.slice(-6), ['/opt/homebrew/bin/tmux', 'new', '-A', '-s', 'cct-abcdefgh', '-c', '/r/app'].slice(-6));
});

test('buildCommand refuses an unsafe cwd', () => {
  assert.throws(() => buildCommand({ id: 'hub', role: 'hub' }, { session: 's', cwd: '/r/a b' }));
  assert.throws(() => buildCommand({ id: 'hub', role: 'hub' }, { session: 's', cwd: 'rel' }));
});

test('buildPtyCommands with a task uses its own tmux session and folder', () => {
  const cfg = { hubKeyPath: '/k', ptySession: 'phone', ptyLimits: { connectMs: 15000, scrollbackLines: 300 } };
  const c = buildPtyCommands({ id: 'hub', role: 'hub' }, cfg, { id: 'abcdefgh', cwd: '/r/app' });
  assert.deepEqual(c.live.args, ['new', '-A', '-s', 'cct-abcdefgh', '-c', '/r/app']);
  assert.ok(c.capture.args.includes('cct-abcdefgh'));
  assert.throws(() => buildPtyCommands({ id: 'hub', role: 'hub' }, cfg, { id: 'bad id!', cwd: '/r/app' }));
});

test('Final I2: a session without a folder opens the device terminal, not a broken task one', () => {
  assert.equal(terminalTaskFor({ id: 'abcdefgh', deviceId: 'mac', cwd: null }, 'mac'), null);
  assert.deepEqual(terminalTaskFor({ id: 'abcdefgh', deviceId: 'mac', cwd: '/r/app' }, 'mac'), { id: 'abcdefgh', cwd: '/r/app' });
  assert.equal(terminalTaskFor({ id: 'abcdefgh', deviceId: 'other', cwd: '/r/app' }, 'mac'), undefined);
  assert.equal(terminalTaskFor(null, 'mac'), undefined);
});

test('a runAs device terminal is tmux as that user', () => {
  const d = { id: 'workspace', role: 'hub', runAs: 'ccworker' };
  assert.deepEqual(buildCommand(d, { session: 'cct-abcdefgh', cwd: '/home/ccworker/work/x' }),
    { file: 'sudo', args: ['-n', '-u', 'ccworker', '-H', 'tmux', 'new', '-A', '-s', 'cct-abcdefgh', '-c', '/home/ccworker/work/x'] });
  const cap = buildCaptureCommand(d, { session: 's' });
  assert.equal(cap.file, 'sudo');
  assert.deepEqual(cap.args.slice(0, 5), ['-n', '-u', 'ccworker', '-H', 'tmux']);
});
