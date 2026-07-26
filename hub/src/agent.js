// Agent mode (v0.6) — the hub drives `claude -p` in bidirectional stream-json over SSH and
// relays its JSONL events to the phone as structured chat blocks. claude runs ON the device
// (its own auth); the hub only pipes. Proven by the T0 spike (designs/agent-spike-20260701).
// This module holds the event mapper, fixed command builder, and dependency-injected WS bridge.
import { assertSafeArg } from './pty.js';
import { StringDecoder } from 'node:string_decoder';

export const AGENT_PROMPT_BYTES = 65_536;
export const AGENT_FRAME_BYTES = 512 * 1024;
export const AGENT_OUTPUT_BYTES = 64 * 1024 * 1024;
export const AGENT_HIGH_WATER_BYTES = 256 * 1024;
export const AGENT_LOW_WATER_BYTES = 64 * 1024;
export const AGENT_DRAIN_POLL_MS = 25;
export const AGENT_BLOCKED_MS = 10_000;
export const AGENT_IDLE_MS = 30 * 60_000;
export const AGENT_GRACE_MS = 45_000;
const AGENT_LINE_BYTES = 1024 * 1024;

export function agentPromptFits(text) {
  return typeof text === 'string' && Buffer.byteLength(text, 'utf8') <= AGENT_PROMPT_BYTES;
}

export function queueAgentMessage(b, msg, limits) {
  const bytes = Buffer.byteLength(msg, 'utf8');
  if (b.outputBytes + bytes > limits.outputBytes) return 'output_limit';
  b.buf.push(msg);
  b.bufferedBytes += bytes;
  b.outputBytes += bytes;
  return b.bufferedBytes > limits.highWaterBytes ? 'pause' : 'queued';
}

function retireSocket(ws, code, reason) {
  try {
    ws.close(code, reason);
  } catch {
    try { ws.terminate?.(); } catch { /* already gone */ }
  }
}

function frameBuffer(raw) {
  if (Array.isArray(raw)) {
    const bytes = raw.reduce((total, part) => total + (part?.length ?? 0), 0);
    if (bytes > AGENT_FRAME_BYTES) return null;
    return Buffer.concat(raw, bytes);
  }
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof ArrayBuffer) return Buffer.from(raw);
  if (ArrayBuffer.isView(raw)) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  return Buffer.from(String(raw));
}

/**
 * Create the reconnecting Agent relay. The returned bridge owns live children by session id;
 * `deleteSession(id)` is used by the HTTP DELETE path to terminate one of them.
 */
export function createAgentBridge({
  limiter,
  spawnAgent,
  setStatus = () => {},
  audit = () => {},
  timers = globalThis,
  now = Date.now,
  killGroup = (pid, signal) => process.kill(-pid, signal),
  limits: configuredLimits = {},
}) {
  const limits = {
    graceMs: AGENT_GRACE_MS,
    idleMs: AGENT_IDLE_MS,
    blockedMs: AGENT_BLOCKED_MS,
    outputBytes: AGENT_OUTPUT_BYTES,
    highWaterBytes: AGENT_HIGH_WATER_BYTES,
    lowWaterBytes: AGENT_LOW_WATER_BYTES,
    ...configuredLimits,
  };
  const bridges = new Map();

  const schedule = (fn, delay) => {
    const handle = timers.setTimeout(fn, delay);
    handle?.unref?.();
    return handle;
  };
  const safeAudit = (event, metadata) => {
    try { audit(event, metadata); } catch { /* audit cannot own relay cleanup */ }
  };
  const safeStatus = (id, status) => {
    try { setStatus(id, status); } catch { /* stale/deleted session */ }
  };
  const socketOpen = (ws) => Boolean(ws && ws.readyState === (ws.OPEN ?? 1));

  function clearTimer(b, name) {
    if (b[name] != null) timers.clearTimeout(b[name]);
    b[name] = null;
  }

  function release(b) {
    if (b.released) return;
    b.released = true;
    try { b.releaseLease(); } catch { /* limiter release is best-effort and idempotent */ }
  }

  function signalChild(b, signal, final = false) {
    if (!b.child || (final && b.killRequested)) return;
    if (final) b.killRequested = true;
    if (Number.isInteger(b.child.pid)) {
      try {
        killGroup(b.child.pid, signal);
        return;
      } catch { /* fake/non-group child or already gone */ }
    }
    try { b.child.kill(signal); } catch { /* already gone */ }
  }

  function unwireSocket(b) {
    const binding = b.socketBinding;
    b.socketBinding = null;
    if (!binding) return;
    try { binding.ws.off('message', binding.onMessage); } catch { /* already gone */ }
    try { binding.ws.off('close', binding.onClose); } catch { /* already gone */ }
    try { binding.ws.off('error', binding.onError); } catch { /* already gone */ }
  }

  function unwireChild(b) {
    try { b.child?.stdout?.off('data', b.onStdout); } catch { /* already gone */ }
    try { b.child?.stdout?.off('error', b.onStreamError); } catch { /* already gone */ }
    try { b.child?.stderr?.off('data', b.onStderr); } catch { /* already gone */ }
    try { b.child?.stderr?.off('error', b.onStreamError); } catch { /* already gone */ }
    try { b.child?.stdin?.off('error', b.onStreamError); } catch { /* already gone */ }
    try { b.child?.off('exit', b.onExit); } catch { /* already gone */ }
    try { b.child?.off('error', b.onChildError); } catch { /* already gone */ }
  }

  function sendControl(b, message) {
    if (!socketOpen(b.ws)) return false;
    try {
      const activeWs = b.ws;
      activeWs.send(JSON.stringify(message));
      return !b.closed && b.ws === activeWs;
    } catch {
      return false;
    }
  }

  function finish(b, reason, {
    code = null,
    closeSocket = true,
    kill = true,
    statusEvent = null,
  } = {}) {
    if (b.closed) return;
    b.closed = true;
    clearTimer(b, 'graceTimer');
    clearTimer(b, 'idleTimer');
    clearTimer(b, 'drainTimer');
    clearTimer(b, 'blockedTimer');
    if (statusEvent && socketOpen(b.ws)) {
      try { b.ws.send(JSON.stringify({ type: 'status', state: statusEvent })); } catch { /* close below */ }
    }
    unwireSocket(b);
    unwireChild(b);
    if (kill) signalChild(b, 'SIGTERM', true);
    release(b);
    const ownsSession = bridges.get(b.session.id) === b;
    if (ownsSession) {
      bridges.delete(b.session.id);
      safeStatus(
        b.session.id,
        reason.endsWith('_failed') || reason.endsWith('_error') ? 'error' : 'exited',
      );
    }
    if (closeSocket && socketOpen(b.ws)) retireSocket(b.ws, code ?? 1011, reason);
    safeAudit('agent_close', {
      id: b.session.id,
      reason,
      rawOutputBytes: b.rawOutputBytes,
      outputBytes: b.outputBytes,
    });
  }

  function canResume(b) {
    return socketOpen(b.ws)
      && b.bufferedBytes < limits.lowWaterBytes
      && (Number(b.ws.bufferedAmount) || 0) < limits.lowWaterBytes;
  }

  function resume(b) {
    if (b.closed || !b.paused || !canResume(b)) return false;
    try {
      const activeChild = b.child;
      activeChild.stdout.resume();
      if (b.closed || b.child !== activeChild) return false;
      b.paused = false;
      clearTimer(b, 'drainTimer');
      clearTimer(b, 'blockedTimer');
      return true;
    } catch {
      finish(b, 'resume_failed', { code: 1011 });
      return false;
    }
  }

  function pollDrain(b) {
    if (b.closed || !b.paused || b.drainTimer != null) return;
    b.drainTimer = schedule(() => {
      b.drainTimer = null;
      if (b.closed || !b.paused) return;
      if (socketOpen(b.ws) && (Number(b.ws.bufferedAmount) || 0) < limits.lowWaterBytes) {
        flush(b);
      }
      if (!resume(b)) pollDrain(b);
    }, AGENT_DRAIN_POLL_MS);
  }

  function pause(b) {
    if (b.closed || b.paused) return;
    try {
      const activeChild = b.child;
      activeChild.stdout.pause();
      if (b.closed || b.child !== activeChild) return;
      b.paused = true;
    } catch {
      finish(b, 'pause_failed', { code: 1011 });
      return;
    }
    pollDrain(b);
    b.blockedTimer = schedule(() => {
      b.blockedTimer = null;
      if (b.closed || !b.paused) return;
      if (socketOpen(b.ws) && (Number(b.ws.bufferedAmount) || 0) < limits.lowWaterBytes) {
        flush(b);
      }
      if (resume(b)) return;
      finish(b, 'client_too_slow', {
        code: 4005,
        statusEvent: 'client_too_slow',
      });
    }, limits.blockedMs);
  }

  function applyBackpressure(b) {
    if (
      b.closed
      || b.paused
      || !b.ws
      || b.bufferedBytes > limits.highWaterBytes
      || (Number(b.ws.bufferedAmount) || 0) > limits.highWaterBytes
    ) {
      if (!b.closed && !b.paused && (
        !b.ws
        || b.bufferedBytes > limits.highWaterBytes
        || (Number(b.ws?.bufferedAmount) || 0) > limits.highWaterBytes
      )) pause(b);
      return;
    }
  }

  function flush(b) {
    if (b.closed || !socketOpen(b.ws) || b.flushing || b.buf.length === 0) return;
    if ((Number(b.ws.bufferedAmount) || 0) > limits.highWaterBytes) {
      pause(b);
      return;
    }
    b.flushing = true;
    const activeWs = b.ws;
    let sent = 0;
    let sentBytes = 0;
    try {
      while (sent < b.buf.length && socketOpen(activeWs) && b.ws === activeWs) {
        const message = b.buf[sent];
        activeWs.send(message);
        if (b.closed || b.ws !== activeWs) break;
        sent += 1;
        sentBytes += Buffer.byteLength(message, 'utf8');
        if ((Number(activeWs.bufferedAmount) || 0) > limits.highWaterBytes) break;
      }
    } catch {
      b.flushing = false;
      finish(b, 'send_failed', { code: 1011 });
      return;
    }
    if (!b.closed && b.ws === activeWs && sent > 0) {
      b.buf.splice(0, sent);
      b.bufferedBytes -= sentBytes;
    }
    b.flushing = false;
    applyBackpressure(b);
  }

  function deliver(b, message) {
    if (b.closed) return false;
    const outcome = queueAgentMessage(b, message, limits);
    if (outcome === 'output_limit') {
      finish(b, 'output_limit', { code: 4003, statusEvent: 'output_limit' });
      return false;
    }
    flush(b);
    if (outcome === 'pause') pause(b);
    else applyBackpressure(b);
    return !b.closed;
  }

  function scheduleIdle(b) {
    clearTimer(b, 'idleTimer');
    b.resultAt = now();
    safeStatus(b.session.id, 'idle');
    b.idleTimer = schedule(() => {
      b.idleTimer = null;
      if (b.closed || b.resultAt == null) return;
      const remaining = limits.idleMs - Math.max(0, now() - b.resultAt);
      if (remaining > 0) {
        b.idleTimer = schedule(() => scheduleIdleExpiry(b), remaining);
        return;
      }
      finish(b, 'idle_timeout', { code: 4002, statusEvent: 'idle_timeout' });
    }, limits.idleMs);
  }

  function scheduleIdleExpiry(b) {
    b.idleTimer = null;
    if (b.closed || b.resultAt == null) return;
    const remaining = limits.idleMs - Math.max(0, now() - b.resultAt);
    if (remaining > 0) {
      b.idleTimer = schedule(() => scheduleIdleExpiry(b), remaining);
      return;
    }
    finish(b, 'idle_timeout', { code: 4002, statusEvent: 'idle_timeout' });
  }

  function onStdout(b, chunk) {
    if (b.closed) return;
    let raw;
    try { raw = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); } catch { return; }
    if (b.rawOutputBytes + raw.length > limits.outputBytes) {
      finish(b, 'output_limit', { code: 4003, statusEvent: 'output_limit' });
      return;
    }
    b.rawOutputBytes += raw.length;
    b.lineBuf += b.decoder.write(raw);
    let newline;
    while (!b.closed && (newline = b.lineBuf.indexOf('\n')) >= 0) {
      const line = b.lineBuf.slice(0, newline);
      b.lineBuf = b.lineBuf.slice(newline + 1);
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      const messages = mapEvent(event);
      for (const message of messages) {
        if (!deliver(b, JSON.stringify(message))) break;
      }
      if (!b.closed && event?.type === 'result') scheduleIdle(b);
    }
    if (!b.closed && Buffer.byteLength(b.lineBuf, 'utf8') > AGENT_LINE_BYTES) {
      b.lineBuf = b.lineBuf.slice(-4096);
    }
  }

  function attachSocket(b, ws, reattach) {
    if (b.closed) {
      retireSocket(ws, 1011, 'session_exited');
      return;
    }
    clearTimer(b, 'graceTimer');
    unwireSocket(b);
    b.ws = ws;

    const onMessage = (raw) => {
      if (b.closed || b.ws !== ws) return;
      let frame;
      try { frame = frameBuffer(raw); } catch { return; }
      if (!frame || frame.length > AGENT_FRAME_BYTES) {
        finish(b, 'input_too_large', { code: 1009 });
        return;
      }
      let message;
      try { message = JSON.parse(frame.toString('utf8')); } catch { return; }
      if (message?.type === 'user' && typeof message.text === 'string') {
        if (!agentPromptFits(message.text)) {
          finish(b, 'input_too_large', { code: 1009 });
          return;
        }
        clearTimer(b, 'idleTimer');
        b.resultAt = null;
        try {
          b.child.stdin.write(wrapUserMessage(message.text));
          if (!b.closed) safeStatus(b.session.id, 'running');
        } catch {
          finish(b, 'stdin_failed', { code: 1011 });
        }
      } else if (message?.type === 'stop') {
        signalChild(b, 'SIGINT');
        safeAudit('agent_stop', { id: b.session.id });
      }
    };
    const onClose = () => {
      if (b.closed || b.ws !== ws) return;
      unwireSocket(b);
      b.ws = null;
      pause(b);
      if (b.closed) return;
      b.graceTimer = schedule(() => {
        b.graceTimer = null;
        finish(b, 'grace_expired', { closeSocket: false });
      }, limits.graceMs);
      safeAudit('agent_detach', { id: b.session.id });
    };
    const onError = () => finish(b, 'socket_error', { code: 1011 });
    b.socketBinding = { ws, onMessage, onClose, onError };
    try {
      ws.on('message', onMessage);
      ws.on('close', onClose);
      ws.on('error', onError);
    } catch {
      finish(b, 'socket_bind_failed', { code: 1011 });
      return;
    }
    if (reattach && !sendControl(b, { type: 'status', state: 'reattached' })) {
      finish(b, 'send_failed', { code: 1011 });
      return;
    }
    flush(b);
    resume(b);
    applyBackpressure(b);
    safeAudit(reattach ? 'agent_reattach' : 'agent_open', {
      id: b.session.id,
      device: b.device.id,
    });
  }

  const bridge = (ws, device, session) => {
    const existing = bridges.get(session.id);
    if (existing && !existing.closed && existing.child?.exitCode == null) {
      attachSocket(existing, ws, true);
      return;
    }

    const releaseLease = limiter.acquire('agent');
    if (!releaseLease) {
      retireSocket(ws, 4006, 'hub_overloaded');
      return;
    }

    let child;
    try {
      child = spawnAgent(device, session);
    } catch {
      try { releaseLease(); } catch { /* limiter owns idempotence */ }
      safeStatus(session.id, 'error');
      try { ws.send(JSON.stringify({ type: 'error', reason: 'spawn' })); } catch { /* close below */ }
      retireSocket(ws, 1011, 'spawn_failed');
      safeAudit('agent_spawn_error', { id: session.id });
      return;
    }

    const b = {
      child,
      device,
      session,
      ws: null,
      buf: [],
      bufferedBytes: 0,
      outputBytes: 0,
      rawOutputBytes: 0,
      lineBuf: '',
      decoder: new StringDecoder('utf8'),
      graceTimer: null,
      idleTimer: null,
      drainTimer: null,
      blockedTimer: null,
      resultAt: null,
      releaseLease,
      released: false,
      paused: false,
      closed: false,
      flushing: false,
      killRequested: false,
      socketBinding: null,
      onStdout: null,
      onStderr: null,
      onStreamError: null,
      onExit: null,
      onChildError: null,
    };
    b.onStdout = (chunk) => onStdout(b, chunk);
    b.onStderr = (chunk) => safeAudit('agent_stderr', {
      id: session.id,
      bytes: typeof chunk?.length === 'number'
        ? chunk.length
        : Buffer.byteLength(String(chunk), 'utf8'),
    });
    b.onStreamError = () => finish(b, 'stream_error', { code: 1011 });
    b.onChildError = () => finish(b, 'child_error', { code: 1011 });
    b.onExit = (code) => {
      if (b.closed) return;
      sendControl(b, { type: 'exit', code });
      finish(b, 'exited', { closeSocket: false, kill: false });
      safeAudit('agent_exit', { id: session.id, code });
    };
    bridges.set(session.id, b);
    safeStatus(session.id, 'running');

    try {
      const bind = (emitter, event, listener) => {
        emitter.on(event, listener);
        if (b.closed) throw new Error('closed during bind');
      };
      bind(child.stdout, 'data', b.onStdout);
      bind(child.stdout, 'error', b.onStreamError);
      bind(child.stderr, 'data', b.onStderr);
      bind(child.stderr, 'error', b.onStreamError);
      bind(child.stdin, 'error', b.onStreamError);
      bind(child, 'exit', b.onExit);
      bind(child, 'error', b.onChildError);
      attachSocket(b, ws, false);
    } catch {
      finish(b, 'spawn_failed', { code: 1011 });
    }
  };

  bridge.deleteSession = (id) => {
    const b = bridges.get(id);
    if (!b) return false;
    finish(b, 'session_deleted', { code: 1000 });
    return true;
  };
  bridge.closeAll = () => {
    for (const b of [...bridges.values()]) {
      finish(b, 'shutdown', { code: 1001 });
    }
  };
  bridge.size = () => bridges.size;
  return bridge;
}

// Fixed claude flags (verified 2.1.170): --print keeps the process alive reading stream-json
// user messages; --include-partial-messages gives token-level deltas for the typing feel.
const CLAUDE_FLAGS = [
  '-p',
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--include-partial-messages',
  '--verbose',
];

/** Validate a working directory: absolute, no traversal, no shell metacharacters, and (if
    allowedRoots given) under one of them. Throws on anything suspicious (codex #5/#14). */
export function assertCwd(cwd, allowedRoots) {
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) throw new Error('cwd must be an absolute path');
  if (cwd.includes('..') || /[\s;&|$`'"\\<>(){}\x00-\x1f]/.test(cwd)) throw new Error(`cwd unsafe: ${cwd}`);
  if (Array.isArray(allowedRoots) && allowedRoots.length &&
      !allowedRoots.some((r) => cwd === r || cwd.startsWith(r.endsWith('/') ? r : `${r}/`))) {
    throw new Error(`cwd outside allowed roots: ${cwd}`);
  }
  return cwd;
}

/** POSIX single-quote a string so it survives a remote shell re-parse. */
function sq(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

/**
 * Build the spawn command to run claude on a device. The device runs `cd <cwd> && exec claude …`
 * via a login shell (for PATH). Key correctness points:
 *  - NO `-tt`: a pty would echo our stream-json stdin back into claude's stdout and corrupt the
 *    event stream. We pipe stdin/stdout cleanly instead.
 *  - Cleanup: closing the local ssh EOFs claude's stdin and `claude -p --input-format stream-json`
 *    exits on EOF — so no orphan on the device (Stop = kill the ssh, D4 v0.6 = coarse brake).
 *  - ssh flattens argv after the host, so the remote command is ONE shell-quoted string.
 *  - cwd validated (assertCwd) + device fields via assertSafeArg → no injection.
 */
export function buildAgentCommand(device, cwd, opts = {}) {
  // cwd is optional: null/undefined → run in the device's login home (no `cd`).
  const cdPart = cwd != null ? `cd ${sq(assertCwd(cwd, opts.allowedRoots))} && ` : '';
  const mode = opts.permissionMode || 'acceptEdits';
  const claudeCmd = ['claude', ...CLAUDE_FLAGS, '--permission-mode', mode].join(' ');
  // A non-login zsh user's brew PATH isn't on bash's login PATH, so `claude` isn't found —
  // Prepend the common bin dirs for non-interactive agent sessions.
  const inner = `export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; ${cdPart}exec ${claudeCmd}`;

  if (device.role === 'hub') {
    return { file: 'bash', args: ['-lc', inner] }; // local; detached spawn gives its own group
  }
  if (device.connect === 'tailscale-ssh') {
    const user = assertSafeArg(device.sshUser || 'ubuntu', 'sshUser');
    const host = assertSafeArg(device.tailnet || device.sshHost, 'tailnet');
    return { file: 'tailscale', args: ['ssh', `${user}@${host}`, '--', 'bash', '-lc', inner] };
  }
  const user = assertSafeArg(device.sshUser, 'sshUser');
  const host = assertSafeArg(device.sshHost || device.tailnet, 'sshHost');
  return {
    file: 'ssh',
    args: ['-i', opts.hubKeyPath, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'BatchMode=yes',
      '-o', 'ServerAliveInterval=20', `${user}@${host}`, `bash -lc ${sq(inner)}`],
  };
}

/** One user turn, as a stream-json line for claude's stdin (schema verified in the spike). */
export function wrapUserMessage(text) {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`;
}

/** tool_result content is a string or an array of {type:'text',text}. Normalize to a string. */
function normalizeToolContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('');
  return '';
}

/**
 * Map one claude stream-json event to zero-or-more WS events for the phone. An assistant message
 * carries an array of content blocks (thinking / text / tool_use), so it can fan out. Unknown /
 * chrome events (system hooks, rate_limit) map to nothing. Never throws on a malformed event.
 */
export function mapEvent(evt) {
  const out = [];
  try {
    const t = evt?.type;
    if (t === 'assistant' && Array.isArray(evt.message?.content)) {
      for (const c of evt.message.content) {
        if (c.type === 'text' && c.text) out.push({ type: 'assistant', text: c.text });
        else if (c.type === 'thinking' && (c.thinking || c.text)) out.push({ type: 'thinking', text: c.thinking ?? c.text });
        else if (c.type === 'tool_use') out.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input ?? {} });
      }
    } else if (t === 'user' && Array.isArray(evt.message?.content)) {
      for (const c of evt.message.content) {
        if (c.type === 'tool_result') {
          out.push({ type: 'tool_result', id: c.tool_use_id, ok: !c.is_error, output: normalizeToolContent(c.content) });
        }
      }
    } else if (t === 'stream_event') {
      // partial-message delta (token streaming). Surface text deltas for the typing feel.
      const d = evt.event?.delta;
      if (d?.type === 'text_delta' && d.text) out.push({ type: 'assistant_delta', text: d.text });
    } else if (t === 'result') {
      out.push({ type: 'result', ok: !evt.is_error, ms: evt.duration_ms ?? null, text: evt.result ?? null });
    } else if (t === 'system' && evt.subtype === 'init') {
      out.push({ type: 'status', state: 'ready' });
    }
  } catch {
    /* malformed event → emit nothing, keep the session alive (codex #17) */
  }
  return out;
}
