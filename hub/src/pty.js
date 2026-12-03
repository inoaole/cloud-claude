// Terminal relay helpers (Sprint 3). The WS bridge itself lives in server.js; this module
// holds the two testable, IO-free pieces: short-lived WS tokens and the spawn-command
// builder. NO shell is ever involved — node-pty spawns (file, args) directly, and the tmux
// session name is fixed, so there is no command-injection surface.
import crypto from 'node:crypto';
import { assertCwd } from './agent.js';
import { taskTerminalName } from './worker-commands.js';

const TOKEN_TTL_MS = 30_000;
const tokens = new Map(); // token -> { sid, exp }

/** Issue a short-lived, single-use WS token bound to an authenticated session. */
export function issueWsToken(sid, now = Date.now()) {
  const token = crypto.randomBytes(24).toString('base64url');
  tokens.set(token, { sid, exp: now + TOKEN_TTL_MS });
  return { token, ttl: TOKEN_TTL_MS / 1000 };
}

/** Consume a WS token → its sid, or null if unknown/expired. Single-use (deleted on read). */
export function consumeWsToken(token, now = Date.now()) {
  const entry = token && tokens.get(token);
  if (!entry) return null;
  tokens.delete(token);
  return now <= entry.exp ? entry.sid : null;
}

/** Drop expired tokens (called periodically). Exposed for tests. */
export function sweepTokens(now = Date.now()) {
  for (const [t, e] of tokens) if (now > e.exp) tokens.delete(t);
}

/**
 * Build the node-pty spawn command for a device — always `(file, args)`, never a shell
 * string. Target = one of: the hub itself (local tmux), a Linux peer (Tailscale SSH), or a
 * Mac (classic SSH over the tailnet with the hub key + explicit tmux path). Session name is
 * fixed (`opts.session`), so `attach || new` re-attaches the one phone session.
 */
// Defense-in-depth: fields that get interpolated into an ssh/tailscale target must not be
// mistakable for CLI options (leading '-') or contain whitespace/control chars. devices.json
// is admin-controlled, but an SSH command builder should never trust its inputs blindly.
export function assertSafeArg(value, field) {
  if (typeof value !== 'string' || value === '') throw new Error(`device ${field} missing`);
  if (value.startsWith('-') || /[\s\x00-\x1f]/.test(value)) throw new Error(`device ${field} unsafe: ${value}`);
  return value;
}

const tmuxCaptureArgs = (session, lines) => [
  'capture-pane',
  '-p',
  '-S',
  `-${Math.min(Math.max(Number(lines) || 300, 1), 2000)}`,
  '-t',
  session,
];

const asLocal = (device, args) => (device.runAs
  ? { file: 'sudo', args: ['-n', '-u', assertSafeArg(device.runAs, 'runAs'), '-H', 'tmux', ...args] }
  : { file: 'tmux', args });

export function buildCommand(device, opts = {}) {
  const session = opts.session || 'phone';
  // A task's terminal starts in the task's folder (stage 4). -c only applies when tmux creates it.
  const tmuxArgs = ['new', '-A', '-s', session, ...(opts.cwd != null ? ['-c', assertCwd(opts.cwd)] : [])];

  if (device.role === 'hub') {
    // We're running ON the hub — spawn tmux locally, no SSH hop (as the workspace user if it has one).
    return asLocal(device, tmuxArgs);
  }

  if (device.connect === 'tailscale-ssh') {
    const user = assertSafeArg(device.sshUser || 'ubuntu', 'sshUser');
    const host = assertSafeArg(device.tailnet || device.sshHost, 'tailnet');
    return { file: 'tailscale', args: ['ssh', `${user}@${host}`, 'tmux', ...tmuxArgs] };
  }

  // Mac / classic SSH over the tailnet. Non-login ssh lacks Homebrew's PATH, so tmux is
  // invoked by absolute path. Hub key only; strict-but-TOFU host key; no password prompts.
  const user = assertSafeArg(device.sshUser, 'sshUser');
  const host = assertSafeArg(device.sshHost || device.tailnet, 'sshHost');
  const target = `${user}@${host}`;
  const tmux = opts.macTmuxPath || '/opt/homebrew/bin/tmux';
  return {
    file: 'ssh',
    args: [
      '-i', opts.hubKeyPath,
      '-tt',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'BatchMode=yes',
      '-o', `ConnectTimeout=${opts.connectTimeoutSec || 15}`,
      '-o', 'ServerAliveInterval=20',
      target,
      tmux, ...tmuxArgs,
    ],
  };
}

export function buildCaptureCommand(device, opts = {}) {
  const session = opts.session || 'phone';
  const args = tmuxCaptureArgs(session, opts.lines);

  if (device.role === 'hub') return asLocal(device, args);

  if (device.connect === 'tailscale-ssh') {
    const user = assertSafeArg(device.sshUser || 'ubuntu', 'sshUser');
    const host = assertSafeArg(device.tailnet || device.sshHost, 'tailnet');
    return { file: 'tailscale', args: ['ssh', `${user}@${host}`, 'tmux', ...args] };
  }

  const user = assertSafeArg(device.sshUser, 'sshUser');
  const host = assertSafeArg(device.sshHost || device.tailnet, 'sshHost');
  return {
    file: 'ssh',
    args: [
      '-i', opts.hubKeyPath,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'BatchMode=yes',
      '-o', `ConnectTimeout=${opts.connectTimeoutSec || 15}`,
      `${user}@${host}`,
      opts.macTmuxPath || '/opt/homebrew/bin/tmux',
      ...args,
    ],
  };
}

/** `task` = {id, cwd}: that task's own terminal, in its folder, instead of the device's shared one. */
export function buildPtyCommands(device, config, task = null) {
  const shared = {
    hubKeyPath: config.hubKeyPath,
    macTmuxPath: config.macTmuxPath,
    session: task ? taskTerminalName(task.id) : config.ptySession,
    cwd: task ? task.cwd : undefined,
    connectTimeoutSec: Math.ceil(config.ptyLimits.connectMs / 1000),
  };
  return {
    live: buildCommand(device, shared),
    capture: buildCaptureCommand(device, {
      ...shared,
      lines: config.ptyLimits.scrollbackLines,
    }),
  };
}

/** Is this WS Origin allowed? Must exactly match the host serving the page (same-origin). */
export function originAllowed(origin, host) {
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** For `/pty?task=<id>`: undefined = refuse (unknown, or another device's task); null = a session
    with no folder, which gets the device's own terminal; else that task's terminal. */
export function terminalTaskFor(session, deviceId) {
  if (!session || session.deviceId !== deviceId) return undefined;
  return session.cwd ? { id: session.id, cwd: session.cwd } : null;
}
