// Command-block relay (Chat mode). Unlike /pty (a live tmux stream), this runs a persistent
// non-interactive login shell on the device and delimits each command with a sentinel, so the
// UI can show one command = one output block + exit code. No tty → no echo, no color noise,
// but no live TUIs (vim/htop) — that's what Terminal mode is for.
import { StringDecoder } from 'node:string_decoder';
import { randomBytes } from 'node:crypto';
import { assertSafeArg } from './pty.js';

const SENTINEL_RE = /^__CC_END_([A-Za-z0-9]+)_(\d+)__$/;

export const SHELL_COMMAND_BYTES = 65_536;
export const SHELL_COMMAND_OUTPUT_BYTES = 8 * 1024 * 1024;
export const SHELL_CONNECTION_OUTPUT_BYTES = 64 * 1024 * 1024;

export const commandFits = (cmd) => (
  typeof cmd === 'string'
  && Buffer.byteLength(cmd, 'utf8') <= SHELL_COMMAND_BYTES
);

function retireSocket(ws, code, reason) {
  try {
    ws.close(code, reason);
  } catch {
    try { ws.terminate?.(); } catch { /* already gone */ }
  }
}

export function createShellBridge({
  limiter,
  spawnShell,
  audit = () => {},
  timers = globalThis,
  now = Date.now,
  idleMs = 30 * 60_000,
  blockedMs = 10_000,
  highWaterBytes = 256 * 1024,
  lowWaterBytes = 64 * 1024,
  commandOutputBytes = SHELL_COMMAND_OUTPUT_BYTES,
  connectionOutputBytes = SHELL_CONNECTION_OUTPUT_BYTES,
  createRunToken = () => randomBytes(16).toString('hex'),
}) {
  return (ws, device) => {
    const releaseLease = limiter.acquire('shell');
    if (!releaseLease) {
      retireSocket(ws, 4006, 'hub_overloaded');
      return;
    }

    let released = false;
    let closed = false;
    let child = null;
    let idleTimer = null;
    let drainTimer = null;
    let blockedTimer = null;
    let paused = false;
    let buf = '';
    let curId = null;
    let outputId = null;
    let runToken = null;
    let running = false;
    let lastInputAt = now();
    let commandBytes = 0;
    let connectionBytes = 0;
    const decoder = new StringDecoder('utf8');

    const safeAudit = (event, metadata) => {
      try { audit(event, metadata); } catch { /* audit must not break relay cleanup */ }
    };
    const release = () => {
      if (released) return;
      released = true;
      releaseLease();
    };
    const clearIdle = () => {
      if (idleTimer != null) timers.clearTimeout(idleTimer);
      idleTimer = null;
    };
    const clearPressureTimers = () => {
      if (drainTimer != null) timers.clearTimeout(drainTimer);
      if (blockedTimer != null) timers.clearTimeout(blockedTimer);
      drainTimer = null;
      blockedTimer = null;
    };
    const unwire = () => {
      try { ws.off('message', onMessage); } catch { /* already gone */ }
      try { ws.off('close', onSocketClose); } catch { /* already gone */ }
      try { ws.off('error', onSocketError); } catch { /* already gone */ }
      try { child?.stdout?.off('data', onStdout); } catch { /* already gone */ }
      try { child?.stderr?.off('data', onStderr); } catch { /* already gone */ }
      try { child?.stdout?.off('error', onStreamError); } catch { /* already gone */ }
      try { child?.stderr?.off('error', onStreamError); } catch { /* already gone */ }
      try { child?.stdin?.off('error', onStreamError); } catch { /* already gone */ }
      try { child?.off('exit', onChildExit); } catch { /* already gone */ }
      try { child?.off('error', onChildError); } catch { /* already gone */ }
    };
    const finish = (code, reason, { closeSocket = true, kill = true } = {}) => {
      if (closed) return;
      closed = true;
      clearIdle();
      clearPressureTimers();
      unwire();
      if (kill && child) {
        try { child.kill(); } catch { /* already gone */ }
      }
      release();
      if (closeSocket && ws.readyState === (ws.OPEN ?? 1)) retireSocket(ws, code, reason);
      safeAudit('run_close', { device: device.id, reason });
    };
    const scheduleIdle = () => {
      clearIdle();
      const elapsed = Math.max(0, now() - lastInputAt);
      const remaining = Math.max(0, idleMs - elapsed);
      idleTimer = timers.setTimeout(() => {
        idleTimer = null;
        finish(4002, 'idle_timeout');
      }, remaining);
      idleTimer?.unref?.();
    };
    const send = (message) => {
      if (closed || ws.readyState !== (ws.OPEN ?? 1)) return false;
      try {
        ws.send(JSON.stringify(message));
        applyBackpressure();
        return true;
      } catch {
        finish(1011, 'send_failed');
        return false;
      }
    };
    const schedule = (fn, delay) => {
      const handle = timers.setTimeout(fn, delay);
      handle?.unref?.();
      return handle;
    };
    const pollDrain = () => {
      if (closed || !paused || drainTimer != null) return;
      drainTimer = schedule(() => {
        drainTimer = null;
        if (closed || !paused) return;
        if ((Number(ws.bufferedAmount) || 0) < lowWaterBytes) {
          if (blockedTimer != null) timers.clearTimeout(blockedTimer);
          blockedTimer = null;
          try {
            child.stdout.resume();
            paused = false;
          } catch {
            finish(1011, 'resume_failed');
          }
          return;
        }
        pollDrain();
      }, 25);
    };
    const applyBackpressure = () => {
      if (closed || paused || (Number(ws.bufferedAmount) || 0) <= highWaterBytes) return;
      try {
        child.stdout.pause();
        paused = true;
      } catch {
        finish(1011, 'pause_failed');
        return;
      }
      pollDrain();
      blockedTimer = schedule(() => {
        blockedTimer = null;
        finish(4005, 'client_too_slow');
      }, blockedMs);
    };
    const sendOutput = (data) => {
      const bytes = Buffer.byteLength(data, 'utf8');
      if (
        connectionBytes + bytes > connectionOutputBytes
        || (outputId != null && commandBytes + bytes > commandOutputBytes)
      ) {
        finish(4003, 'output_limit');
        return false;
      }
      connectionBytes += bytes;
      if (outputId == null) {
        applyBackpressure();
        return true;
      }
      commandBytes += bytes;
      return send({ type: 'out', id: outputId, data });
    };
    const couldBeSentinel = (line) => {
      if (!runToken) return false;
      const prefix = `__CC_END_${runToken}_`;
      if (prefix.startsWith(line)) return true;
      if (!line.startsWith(prefix)) return false;
      return /^\d{0,3}(?:_|__)?$/.test(line.slice(prefix.length));
    };
    const onStdout = (chunk) => {
      if (closed) return;
      buf += decoder.write(chunk);
      let nl;
      while (!closed && (nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        const sentinel = matchSentinel(line);
        if (running && sentinel && sentinel.id === runToken) {
          send({ type: 'done', id: curId, exit: sentinel.exit });
          curId = null;
          runToken = null;
          running = false;
          commandBytes = 0;
        } else {
          sendOutput(`${line}\n`);
        }
      }
      if (!closed && buf && !couldBeSentinel(buf)) {
        const pendingBytes = Buffer.byteLength(buf, 'utf8');
        if (
          connectionBytes + pendingBytes > connectionOutputBytes
          || (outputId != null && commandBytes + pendingBytes > commandOutputBytes)
        ) finish(4003, 'output_limit');
      }
    };
    const onChildExit = () => {
      if (closed) return;
      buf += decoder.end();
      if (buf) sendOutput(buf);
      finish(1000, 'shell_ended', { kill: false });
    };
    const onChildError = () => finish(1011, 'shell_error');
    const onStreamError = () => finish(1011, 'shell_error');
    const onStderr = (chunk) => {
      safeAudit('run_stderr', {
        device: device.id,
        bytes: typeof chunk?.length === 'number'
          ? chunk.length
          : Buffer.byteLength(String(chunk), 'utf8'),
      });
    };
    const onSocketClose = () => finish(null, 'socket_closed', { closeSocket: false });
    const onSocketError = () => finish(1011, 'socket_error');
    const onMessage = (raw) => {
      if (closed) return;
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (
        !message
        || message.type !== 'run'
        || !isValidRunId(message.id)
        || typeof message.cmd !== 'string'
      ) return;
      if (running) {
        send({ type: 'error', id: message.id, reason: 'command_running' });
        return;
      }
      if (!commandFits(message.cmd)) {
        finish(1009, 'input_too_large');
        return;
      }
      try {
        runToken = createRunToken(message.id);
        if (!isValidRunId(runToken)) throw new Error('invalid run token');
        curId = message.id;
        outputId = message.id;
        running = true;
        child.stdin.write(wrapCommand(runToken, message.cmd));
      } catch {
        finish(1011, 'write_failed');
        return;
      }
      if (closed) return;
      lastInputAt = now();
      scheduleIdle();
    };

    try {
      ws.on('message', onMessage);
      ws.on('close', onSocketClose);
      ws.on('error', onSocketError);
    } catch {
      finish(1011, 'socket_bind_failed');
      return;
    }
    try {
      child = spawnShell(device);
      child.stdout.on('data', onStdout);
      child.stderr.on('data', onStderr);
      child.stdout.on('error', onStreamError);
      child.stderr.on('error', onStreamError);
      child.stdin.on('error', onStreamError);
      child.on('exit', onChildExit);
      child.on('error', onChildError);
      child.stdin.write(SHELL_INIT);
      if (closed) return;
      safeAudit('run_open', { device: device.id });
      scheduleIdle();
    } catch {
      finish(1011, 'spawn_failed');
    }
  };
}

/** Build the spawn command for a persistent login shell on the device (NO tty, NO shell string). */
export function buildShellCommand(device, opts = {}) {
  if (device.role === 'hub') {
    return { file: 'bash', args: ['-l'] }; // we're on the hub — local shell
  }
  if (device.connect === 'tailscale-ssh') {
    const user = assertSafeArg(device.sshUser || 'ubuntu', 'sshUser');
    const host = assertSafeArg(device.tailnet || device.sshHost, 'tailnet');
    return { file: 'tailscale', args: ['ssh', `${user}@${host}`, '--', 'bash', '-l'] };
  }
  const user = assertSafeArg(device.sshUser, 'sshUser');
  const host = assertSafeArg(device.sshHost || device.tailnet, 'sshHost');
  return {
    file: 'ssh',
    args: ['-i', opts.hubKeyPath, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'BatchMode=yes',
      `${user}@${host}`, 'bash', '-l'],
  };
}

// Sent once on connect so brew tools resolve even in a bare login shell.
export const SHELL_INIT = 'export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" 2>/dev/null\n';

/**
 * Wrap a user command so its output is self-delimiting: run it in a group with stdin from
 * /dev/null (so it can't swallow our control stream), stderr merged into stdout (ordered),
 * then print an exit sentinel. `id` must be alphanumeric (validated at the WS boundary).
 */
export function wrapCommand(id, cmd) {
  return `{ ${cmd}\n} </dev/null 2>&1; __rc=$?; printf '\\n__CC_END_${id}_%s__\\n' "$__rc"\n`;
}

/** If a line IS an exit sentinel, return { id, exit }; else null. */
export function matchSentinel(line) {
  const m = SENTINEL_RE.exec(line);
  return m ? { id: m[1], exit: Number(m[2]) } : null;
}

export const isValidRunId = (id) => typeof id === 'string' && /^[A-Za-z0-9]+$/.test(id);
