// Command-block relay (Chat mode). Each accepted command gets a fresh non-interactive
// login shell. The command is delivered only through stdin, and completion is based on
// the child process lifecycle rather than text that command output could forge.
import { StringDecoder } from 'node:string_decoder';
import { constants as osConstants } from 'node:os';
import { assertSafeArg } from './pty.js';

export const SHELL_COMMAND_BYTES = 65_536;
export const SHELL_COMMAND_OUTPUT_BYTES = 8 * 1024 * 1024;
export const SHELL_CONNECTION_OUTPUT_BYTES = 64 * 1024 * 1024;
export const SHELL_FRAME_BYTES = 512 * 1024;
export const SHELL_RUN_ID_BYTES = 128;
export const SHELL_RUN_ID_CHARS = SHELL_RUN_ID_BYTES;
export const SHELL_HIGH_WATER_BYTES = 256 * 1024;
export const SHELL_LOW_WATER_BYTES = 64 * 1024;
export const SHELL_DRAIN_POLL_MS = 25;
export const SHELL_BLOCKED_MS = 10_000;
export const SHELL_IDLE_MS = 30 * 60_000;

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
  spawnCommand,
  audit = () => {},
  timers = globalThis,
  now = Date.now,
  idleMs = SHELL_IDLE_MS,
  blockedMs = SHELL_BLOCKED_MS,
  highWaterBytes = SHELL_HIGH_WATER_BYTES,
  lowWaterBytes = SHELL_LOW_WATER_BYTES,
  commandOutputBytes = SHELL_COMMAND_OUTPUT_BYTES,
  connectionOutputBytes = SHELL_CONNECTION_OUTPUT_BYTES,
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
    let running = false;
    let lastInputAt = now();
    let commandBytes = 0;
    let connectionBytes = 0;
    let commandId = null;
    let childExitCode = null;
    let childSignal = null;
    let stdoutDecoder = null;
    let stderrDecoder = null;
    let stdoutEnded = false;
    let stderrEnded = false;
    let completing = false;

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
    const unwireSocket = () => {
      try { ws.off('message', onMessage); } catch { /* already gone */ }
      try { ws.off('close', onSocketClose); } catch { /* already gone */ }
      try { ws.off('error', onSocketError); } catch { /* already gone */ }
    };
    const unwireChild = () => {
      try { child?.stdout?.off('data', onStdout); } catch { /* already gone */ }
      try { child?.stdout?.off('end', onStdoutEnd); } catch { /* already gone */ }
      try { child?.stderr?.off('data', onStderr); } catch { /* already gone */ }
      try { child?.stderr?.off('end', onStderrEnd); } catch { /* already gone */ }
      try { child?.stdout?.off('error', onStreamError); } catch { /* already gone */ }
      try { child?.stderr?.off('error', onStreamError); } catch { /* already gone */ }
      try { child?.stdin?.off('error', onStreamError); } catch { /* already gone */ }
      try { child?.off('exit', onChildExit); } catch { /* already gone */ }
      try { child?.off('close', onChildClose); } catch { /* already gone */ }
      try { child?.off('error', onChildError); } catch { /* already gone */ }
    };
    const killChild = () => {
      if (!child) return;
      if (Number.isInteger(child.pid)) {
        try {
          process.kill(-child.pid, 'SIGTERM');
          return;
        } catch { /* child may not own a process group */ }
      }
      try { child.kill(); } catch { /* already gone */ }
    };
    const finish = (code, reason, { closeSocket = true, kill = true } = {}) => {
      if (closed) return;
      closed = true;
      clearIdle();
      clearPressureTimers();
      unwireSocket();
      unwireChild();
      if (kill) killChild();
      release();
      if (closeSocket && ws.readyState === (ws.OPEN ?? 1)) retireSocket(ws, code, reason);
      safeAudit('run_close', { device: device.id, reason, connectionBytes });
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
        if (closed) return false;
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
            const activeChild = child;
            activeChild?.stdout?.resume();
            if (closed || !running || child !== activeChild) return;
            activeChild?.stderr?.resume();
            if (closed || !running || child !== activeChild) return;
            paused = false;
          } catch {
            finish(1011, 'resume_failed');
          }
          return;
        }
        pollDrain();
      }, SHELL_DRAIN_POLL_MS);
    };
    const applyBackpressure = () => {
      if (
        closed
        || !child
        || paused
        || (Number(ws.bufferedAmount) || 0) <= highWaterBytes
      ) return;
      try {
        const activeChild = child;
        activeChild.stdout.pause();
        if (closed || !running || child !== activeChild) return;
        activeChild.stderr.pause();
        if (closed || !running || child !== activeChild) return;
        paused = true;
      } catch {
        finish(1011, 'pause_failed');
        return;
      }
      pollDrain();
      if (closed || !running || !paused) return;
      blockedTimer = schedule(() => {
        blockedTimer = null;
        if (closed || !paused) return;
        if ((Number(ws.bufferedAmount) || 0) < lowWaterBytes) {
          try {
            const activeChild = child;
            activeChild?.stdout?.resume();
            if (closed || !running || child !== activeChild) return;
            activeChild?.stderr?.resume();
            if (closed || !running || child !== activeChild) return;
            paused = false;
            if (drainTimer != null) timers.clearTimeout(drainTimer);
            drainTimer = null;
          } catch {
            finish(1011, 'resume_failed');
          }
          return;
        }
        finish(4005, 'client_too_slow');
      }, blockedMs);
    };
    const sendOutput = (chunk, decoder) => {
      if (closed || !running) return false;
      const raw = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const bytes = raw.length;
      if (
        connectionBytes + bytes > connectionOutputBytes
        || commandBytes + bytes > commandOutputBytes
      ) {
        finish(4003, 'output_limit');
        return false;
      }
      connectionBytes += bytes;
      commandBytes += bytes;
      const data = decoder.write(raw);
      return !data || send({ type: 'out', id: commandId, data });
    };
    const flushDecoder = (decoder) => {
      if (closed || !running || !decoder) return;
      const data = decoder.end();
      if (data) send({ type: 'out', id: commandId, data });
    };
    const onStdout = (chunk) => sendOutput(chunk, stdoutDecoder);
    const onStderr = (chunk) => {
      safeAudit('run_stderr', {
        device: device.id,
        bytes: typeof chunk?.length === 'number'
          ? chunk.length
          : Buffer.byteLength(String(chunk), 'utf8'),
      });
      sendOutput(chunk, stderrDecoder);
    };
    const onStdoutEnd = () => {
      if (stdoutEnded) return;
      stdoutEnded = true;
      flushDecoder(stdoutDecoder);
    };
    const onStderrEnd = () => {
      if (stderrEnded) return;
      stderrEnded = true;
      flushDecoder(stderrDecoder);
    };
    const onChildExit = (code, signal) => {
      childExitCode = code;
      childSignal = signal;
    };
    const mapExit = (code, signal) => {
      if (Number.isInteger(code)) return code;
      const signalNumber = signal && osConstants.signals?.[signal];
      return Number.isInteger(signalNumber) ? 128 + signalNumber : 128;
    };
    const onChildClose = (code, signal) => {
      if (closed || !running || completing) return;
      completing = true;
      onStdoutEnd();
      onStderrEnd();
      if (closed) return;
      const finishedId = commandId;
      const exit = mapExit(
        childExitCode ?? code,
        childSignal ?? signal,
      );
      unwireChild();
      child = null;
      commandId = null;
      running = false;
      paused = false;
      completing = false;
      clearPressureTimers();
      send({ type: 'done', id: finishedId, exit });
    };
    const reportCommandFailure = () => {
      if (closed) return;
      send({ type: 'error', id: commandId, reason: 'command_failed' });
      if (!closed) finish(1011, 'command_failed');
    };
    const onChildError = () => reportCommandFailure();
    const onStreamError = () => reportCommandFailure();
    const startCommand = (id, command) => {
      commandId = id;
      commandBytes = 0;
      childExitCode = null;
      childSignal = null;
      stdoutDecoder = new StringDecoder('utf8');
      stderrDecoder = new StringDecoder('utf8');
      stdoutEnded = false;
      stderrEnded = false;
      completing = false;
      running = true;
      try {
        child = spawnCommand(device);
        if (closed) {
          killChild();
          child = null;
          running = false;
          return;
        }
        const activeChild = child;
        const bind = (emitter, event, listener) => {
          emitter.on(event, listener);
          return !closed && running && child === activeChild;
        };
        if (!bind(activeChild.stdout, 'data', onStdout)) return;
        if (!bind(activeChild.stdout, 'end', onStdoutEnd)) return;
        if (!bind(activeChild.stderr, 'data', onStderr)) return;
        if (!bind(activeChild.stderr, 'end', onStderrEnd)) return;
        if (!bind(activeChild.stdout, 'error', onStreamError)) return;
        if (!bind(activeChild.stderr, 'error', onStreamError)) return;
        if (!bind(activeChild.stdin, 'error', onStreamError)) return;
        if (!bind(activeChild, 'exit', onChildExit)) return;
        if (!bind(activeChild, 'close', onChildClose)) return;
        if (!bind(activeChild, 'error', onChildError)) return;
        activeChild.stdin.end(command);
      } catch {
        reportCommandFailure();
        return;
      }
      if (closed) return;
      lastInputAt = now();
      scheduleIdle();
    };
    const onSocketClose = () => finish(null, 'socket_closed', { closeSocket: false });
    const onSocketError = () => finish(1011, 'socket_error');
    const onMessage = (raw) => {
      if (closed) return;
      let frame;
      try {
        if (Array.isArray(raw)) {
          const bytes = raw.reduce((total, part) => total + part.length, 0);
          if (bytes > SHELL_FRAME_BYTES) {
            finish(1009, 'input_too_large');
            return;
          }
          frame = Buffer.concat(raw, bytes);
        } else if (Buffer.isBuffer(raw)) {
          frame = raw;
        } else if (raw instanceof ArrayBuffer) {
          frame = Buffer.from(raw);
        } else if (ArrayBuffer.isView(raw)) {
          frame = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
        } else {
          frame = Buffer.from(String(raw));
        }
      } catch {
        return;
      }
      if (frame.length > SHELL_FRAME_BYTES) {
        finish(1009, 'input_too_large');
        return;
      }
      let message;
      try { message = JSON.parse(frame.toString()); } catch { return; }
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
      startCommand(message.id, message.cmd);
    };

    try {
      ws.on('message', onMessage);
      ws.on('close', onSocketClose);
      ws.on('error', onSocketError);
    } catch {
      finish(1011, 'socket_bind_failed');
      return;
    }
    safeAudit('run_open', { device: device.id });
    scheduleIdle();
  };
}

/** Build the fixed transport command for one isolated login shell (NO tty, NO shell string). */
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

export const isValidRunId = (id) => (
  typeof id === 'string'
  && id.length <= SHELL_RUN_ID_CHARS
  && /^[A-Za-z0-9]+$/.test(id)
);
