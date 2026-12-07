// Agent mode (v0.6) — the hub drives `claude -p` in bidirectional stream-json over SSH and
// relays its JSONL events to the phone as structured chat blocks. claude runs ON the device
// (its own auth); the hub only pipes. Proven by the T0 spike (designs/agent-spike-20260701).
// This module holds the event mapper, fixed command builder, and dependency-injected WS bridge.
import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertSafeArg } from './pty.js';
import { config } from './config.js';
import { StringDecoder } from 'node:string_decoder';
import { createGeminiMapper } from './gemini.js';

export function assertAgentProvider(provider) {
  if (!['claude', 'gemini'].includes(provider)) throw new Error('unknown agent provider');
  return provider;
}

export function createEventMapper(provider = 'claude') {
  return assertAgentProvider(provider) === 'gemini' ? createGeminiMapper() : mapEvent;
}

export const AGENT_PROMPT_BYTES = 65_536;
export const AGENT_FRAME_BYTES = 65_536;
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
  return b.bufferedBytes >= limits.highWaterBytes ? 'pause' : 'queued';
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
 *
 * `transcript` ({ append(sessionId, event), read(sessionId) }) keeps the chat on the SESSION.
 * With one, a detached child keeps working: its output is recorded instead of queued for a
 * socket that is gone, it is reaped only after `idleMs` of silence, and every attach starts
 * with a `{type:'history'}` replay. Without one the socket queue is the only record, so a
 * detached child gets the short `graceMs` window and is then killed.
 */
export function createAgentBridge({
  limiter,
  spawnAgent,
  transcript = null,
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

  function unwireBinding(binding) {
    if (!binding) return;
    try { binding.ws.off('message', binding.onMessage); } catch { /* already gone */ }
    try { binding.ws.off('close', binding.onClose); } catch { /* already gone */ }
    try { binding.ws.off('error', binding.onError); } catch { /* already gone */ }
  }

  function unwireSocket(b) {
    const binding = b.socketBinding;
    b.socketBinding = null;
    unwireBinding(binding);
  }

  function unwireChild(b) {
    try { b.child?.stdout?.off('data', b.onStdout); } catch { /* already gone */ }
    try { b.child?.stdout?.off('end', b.onStdoutEnd); } catch { /* already gone */ }
    try { b.child?.stdout?.off('close', b.onStdoutEnd); } catch { /* already gone */ }
    try { b.child?.stdout?.off('error', b.onStreamError); } catch { /* already gone */ }
    try { b.child?.stderr?.off('data', b.onStderr); } catch { /* already gone */ }
    try { b.child?.stderr?.off('error', b.onStreamError); } catch { /* already gone */ }
    try { b.child?.stdin?.off('error', b.onStreamError); } catch { /* already gone */ }
    try { b.child?.off('exit', b.onExit); } catch { /* already gone */ }
    try { b.child?.off('error', b.onChildError); } catch { /* already gone */ }
  }

  function finish(b, reason, {
    code = null,
    closeSocket = true,
    kill = true,
  } = {}) {
    if (b.closed) return;
    b.closed = true;
    clearTimer(b, 'graceTimer');
    clearTimer(b, 'idleTimer');
    clearTimer(b, 'drainTimer');
    clearTimer(b, 'blockedTimer');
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

  function startBlockedTimer(b) {
    if (b.closed || b.blockedTimer != null) return;
    b.blockedTimer = schedule(() => {
      b.blockedTimer = null;
      if (b.closed) return;
      if (socketOpen(b.ws) && (Number(b.ws.bufferedAmount) || 0) < limits.lowWaterBytes) {
        flush(b);
      }
      if (b.terminal) {
        maybeFinalizeTerminal(b);
        if (b.closed) return;
      } else if (resume(b)) {
        return;
      }
      if (transcript && !b.terminal && b.socketBinding) {
        // The socket is too slow, not the Agent: drop the socket and let the transcript
        // take the output, exactly as if the phone had hung up.
        const { ws, onClose } = b.socketBinding;
        onClose();
        retireSocket(ws, 4005, 'client_too_slow');
        return;
      }
      terminateWithStatus(b, 'client_too_slow', 4005);
    }, limits.blockedMs);
  }

  function canResume(b) {
    if (transcript && !b.ws) return b.bufferedBytes < limits.lowWaterBytes;
    return socketOpen(b.ws)
      && b.bufferedBytes < limits.lowWaterBytes
      && (Number(b.ws.bufferedAmount) || 0) < limits.lowWaterBytes;
  }

  function resume(b) {
    if (b.closed || !b.paused || !canResume(b)) return false;
    if (b.stdoutEnded) {
      b.paused = false;
      clearTimer(b, 'blockedTimer');
      return true;
    }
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
    if (b.closed || (!b.paused && !b.terminal) || b.drainTimer != null) return;
    b.drainTimer = schedule(() => {
      b.drainTimer = null;
      if (b.closed || (!b.paused && !b.terminal)) return;
      if (socketOpen(b.ws) && (Number(b.ws.bufferedAmount) || 0) < limits.lowWaterBytes) {
        flush(b);
      }
      if (b.paused) resume(b);
      if (b.terminal) maybeFinalizeTerminal(b);
      if (!b.closed && (b.paused || b.terminal)) pollDrain(b);
    }, AGENT_DRAIN_POLL_MS);
  }

  function pause(b) {
    if (b.closed || b.paused) return;
    if (b.stdoutEnded) {
      b.paused = true;
      startBlockedTimer(b);
      pollDrain(b);
      return;
    }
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
    startBlockedTimer(b);
  }

  function applyBackpressure(b) {
    if (b.closed || b.paused) return;
    if (
      b.bufferedBytes >= limits.highWaterBytes
      || (socketOpen(b.ws) && (Number(b.ws.bufferedAmount) || 0) >= limits.highWaterBytes)
    ) pause(b);
  }

  function flush(b, force = false) {
    if (b.closed || !socketOpen(b.ws) || b.flushing || b.buf.length === 0) return;
    if (!force && (Number(b.ws.bufferedAmount) || 0) >= limits.highWaterBytes) {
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
        if (!force && (Number(activeWs.bufferedAmount) || 0) >= limits.highWaterBytes) break;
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
    if (b.terminal) maybeFinalizeTerminal(b);
  }

  function queueProtocol(b, message) {
    if (b.closed) return false;
    const serialized = JSON.stringify(message);
    const outcome = queueAgentMessage(b, serialized, limits);
    if (outcome === 'output_limit') {
      if (b.handlingOutputLimit) return false;
      b.handlingOutputLimit = true;
      queueAgentMessage(
        b,
        JSON.stringify({ type: 'status', state: 'output_limit' }),
        limits,
      );
      flush(b, true);
      finish(b, 'output_limit', { code: 4003 });
      return false;
    }
    flush(b);
    applyBackpressure(b);
    return !b.closed;
  }

  function terminateWithStatus(b, state, code) {
    if (b.closed) return;
    queueProtocol(b, { type: 'status', state });
    if (b.closed) return;
    flush(b, true);
    finish(b, state, { code });
  }

  function maybeFinalizeTerminal(b) {
    if (b.closed || !b.terminal || !socketOpen(b.ws)) return;
    if (
      b.buf.length === 0
      && (Number(b.ws.bufferedAmount) || 0) < limits.lowWaterBytes
    ) {
      finish(b, b.terminalReason, {
        code: b.terminalCode,
        kill: b.terminalKill,
      });
      return;
    }
    pollDrain(b);
    startBlockedTimer(b);
  }

  function beginTerminal(b, reason, {
    code = 1000,
    kill = false,
    message = null,
  } = {}) {
    if (b.closed || b.terminal) return;
    if (transcript && !b.ws) {
      // Nobody to drain to, and the transcript already has the chat.
      finish(b, reason, { closeSocket: false, kill });
      return;
    }
    b.terminal = true;
    b.terminalReason = reason;
    b.terminalCode = code;
    b.terminalKill = kill;
    clearTimer(b, 'idleTimer');
    if (socketOpen(b.ws)) clearTimer(b, 'graceTimer');
    if (kill) signalChild(b, 'SIGTERM', true);
    if (message) queueProtocol(b, message);
    if (b.closed) return;
    flush(b);
    maybeFinalizeTerminal(b);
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
      terminateWithStatus(b, 'idle_timeout', 4002);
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
    terminateWithStatus(b, 'idle_timeout', 4002);
  }

  function armDetached(b) {
    clearTimer(b, 'graceTimer');
    b.graceTimer = schedule(() => {
      b.graceTimer = null;
      finish(b, transcript ? 'detached_idle' : 'grace_expired', { closeSocket: false });
    }, transcript ? limits.idleMs : limits.graceMs);
  }

  function deliver(b, message) {
    transcript?.append(b.session.id, message);
    if (!transcript || b.ws) return queueProtocol(b, message);
    if (b.graceTimer != null) armDetached(b); // still working: push the reaper out
    return true;
  }

  // One provider event → protocol messages. The mapped `result` (not the raw event, whose
  // shape differs per provider) is what ends a turn and starts the idle clock.
  function relayEvent(b, event) {
    let sawResult = false;
    for (const message of b.mapEvent(event)) {
      if (!deliver(b, message)) break;
      if (message.type === 'result') sawResult = true;
    }
    if (!b.closed && sawResult) scheduleIdle(b);
  }

  // Sent outside the accounted queue: a replay is not Agent output and must not eat the cap.
  function sendHistory(b, ws, alive) {
    if (!transcript) return;
    const events = transcript.read(b.session.id);
    try {
      ws.send(JSON.stringify({ type: 'history', events, running: alive && isTurnInFlight(events) }));
    } catch { /* socket gone; the close handler owns cleanup */ }
  }

  function processAgentLines(b, final = false) {
    let newline;
    while (!b.closed && (newline = b.lineBuf.indexOf('\n')) >= 0) {
      const line = b.lineBuf.slice(0, newline);
      b.lineBuf = b.lineBuf.slice(newline + 1);
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      relayEvent(b, event);
    }
    if (final && !b.closed && b.lineBuf.trim()) {
      const line = b.lineBuf;
      b.lineBuf = '';
      let event;
      try { event = JSON.parse(line); } catch { event = null; }
      if (event) relayEvent(b, event);
    }
    if (!b.closed && Buffer.byteLength(b.lineBuf, 'utf8') > AGENT_LINE_BYTES) {
      b.lineBuf = b.lineBuf.slice(-4096);
    }
  }

  function onStdout(b, chunk) {
    if (b.closed || b.stdoutEnded) return;
    let raw;
    try { raw = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); } catch { return; }
    if (b.rawOutputBytes + raw.length > limits.outputBytes) {
      terminateWithStatus(b, 'output_limit', 4003);
      return;
    }
    b.rawOutputBytes += raw.length;
    b.lineBuf += b.decoder.write(raw);
    processAgentLines(b);
  }

  function maybeCompleteChild(b) {
    if (b.closed || b.terminal || !b.exitSeen || !b.stdoutEnded) return;
    beginTerminal(b, 'agent_exited', {
      code: 1000,
      message: { type: 'exit', code: b.exitCode, signal: b.exitSignal },
    });
    safeAudit('agent_exit', {
      id: b.session.id,
      code: b.exitCode,
      signal: b.exitSignal,
    });
  }

  function onStdoutEnd(b) {
    if (b.closed || b.stdoutEnded) return;
    b.stdoutEnded = true;
    b.lineBuf += b.decoder.end();
    processAgentLines(b, true);
    maybeCompleteChild(b);
  }

  function attachSocket(b, ws, reattach) {
    if (b.closed) {
      retireSocket(ws, 1011, 'session_exited');
      return;
    }
    if (b.ws === ws && b.socketBinding?.ws === ws) return;
    const previousWs = b.ws;
    const previousBinding = b.socketBinding;

    const onMessage = (raw) => {
      if (b.closed || b.terminal || b.ws !== ws) return;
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
        // Recorded, not echoed: the sender already rendered this turn, but the transcript
        // needs it to tell one turn from the next when the chat is rebuilt.
        transcript?.append(b.session.id, { type: 'user', text: message.text });
        try {
          b.child.stdin.write(wrapUserMessage(message.text, b.session.provider));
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
      if (transcript) {
        // Whatever was still queued is already in the transcript; the next attach replays it.
        b.buf = [];
        b.bufferedBytes = 0;
        if (b.terminal) {
          finish(b, b.terminalReason, { closeSocket: false, kill: b.terminalKill });
          return;
        }
        resume(b);
      }
      applyBackpressure(b);
      armDetached(b);
      safeAudit('agent_detach', { id: b.session.id });
    };
    const onError = () => {
      if (b.closed || b.ws !== ws) return;
      finish(b, 'socket_error', { code: 1011 });
    };
    const nextBinding = { ws, onMessage, onClose, onError };
    try {
      ws.on('message', onMessage);
      ws.on('close', onClose);
      ws.on('error', onError);
    } catch {
      unwireBinding(nextBinding);
      retireSocket(ws, 1011, 'socket_bind_failed');
      if (!previousBinding) {
        finish(b, 'socket_bind_failed', { closeSocket: false });
      }
      return;
    }
    if (b.closed) {
      unwireBinding(nextBinding);
      retireSocket(ws, 1011, 'session_exited');
      return;
    }

    b.ws = ws;
    b.socketBinding = nextBinding;
    clearTimer(b, 'graceTimer');
    if (previousBinding && previousWs !== ws) {
      unwireBinding(previousBinding);
      if (socketOpen(previousWs)) retireSocket(previousWs, 4001, 'replaced');
    }
    sendHistory(b, ws, reattach);
    if (reattach) queueProtocol(b, { type: 'status', state: 'reattached' });
    if (b.closed) return;
    flush(b);
    resume(b);
    if (b.terminal) maybeFinalizeTerminal(b);
    applyBackpressure(b);
    safeAudit(reattach ? 'agent_reattach' : 'agent_open', {
      id: b.session.id,
      device: b.device.id,
    });
  }

  function createBridgeState(child, ws, device, session, releaseLease) {
    return {
      child,
      device,
      session,
      ws,
      buf: [],
      bufferedBytes: 0,
      outputBytes: 0,
      rawOutputBytes: 0,
      lineBuf: '',
      mapEvent: null,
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
      handlingOutputLimit: false,
      killRequested: false,
      terminal: false,
      terminalReason: null,
      terminalCode: null,
      terminalKill: false,
      exitSeen: false,
      exitCode: null,
      exitSignal: null,
      stdoutEnded: false,
      socketBinding: null,
      onStdout: null,
      onStdoutEnd: null,
      onStderr: null,
      onStreamError: null,
      onExit: null,
      onChildError: null,
    };
  }

  const bridge = (ws, device, session) => {
    const existing = bridges.get(session.id);
    if (existing && !existing.closed) {
      attachSocket(existing, ws, true);
      return;
    }

    const releaseLease = limiter.acquire('agent');
    if (!releaseLease) {
      retireSocket(ws, 4006, 'hub_overloaded');
      return;
    }

    const b = createBridgeState(null, ws, device, session, releaseLease);
    bridges.set(session.id, b);
    let child;
    try {
      b.mapEvent = createEventMapper(session.provider); // per session: Gemini's mapper is stateful
      child = spawnAgent(device, session);
    } catch {
      queueProtocol(b, { type: 'error', reason: 'spawn' });
      finish(b, 'spawn_failed', { code: 1011 });
      safeAudit('agent_spawn_error', { id: session.id });
      return;
    }
    b.child = child;

    b.ws = null;
    b.onStdout = (chunk) => onStdout(b, chunk);
    b.onStdoutEnd = () => onStdoutEnd(b);
    b.onStderr = (chunk) => safeAudit('agent_stderr', {
      id: session.id,
      bytes: typeof chunk?.length === 'number'
        ? chunk.length
        : Buffer.byteLength(String(chunk), 'utf8'),
    });
    b.onStreamError = () => finish(b, 'stream_error', { code: 1011 });
    b.onChildError = () => finish(b, 'child_error', { code: 1011 });
    b.onExit = (code, signal) => {
      if (b.closed) return;
      b.exitSeen = true;
      b.exitCode = code;
      b.exitSignal = signal ?? null;
      maybeCompleteChild(b);
    };
    safeStatus(session.id, 'running');

    try {
      const bind = (emitter, event, listener) => {
        emitter.on(event, listener);
        if (b.closed) throw new Error('closed during bind');
      };
      bind(child.stdout, 'data', b.onStdout);
      bind(child.stdout, 'end', b.onStdoutEnd);
      bind(child.stdout, 'close', b.onStdoutEnd);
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
export function sq(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

/** The server runs one agy at a time (1 GB), shared with the briefing through this lock file. `flock -w`:
    a human's turn waits for the briefing, but a lock held by a surviving agy grandchild fails the turn instead of hanging it. The lock lives on this machine, so it is applied only where the file
    exists (never on a dev Mac). agy keeps the lock fd, so the lock holds as long as agy runs. */
export function lockedArgv(file, args, lockPath, exists = existsSync) {
  return exists(lockPath) ? { file: 'flock', args: ['-w', '300', lockPath, file, ...args] } : { file, args };
}
export function lockedShell(cmd, lockPath, exists = existsSync) {
  // fd form: the shell (or an `exec`'d agy) stays the process that gets signalled, and agy inherits fd 9,
  // so the lock holds exactly as long as agy runs. `flock <cmd>` would put flock between sudo and agy.
  return exists(lockPath) ? `exec 9<${sq(lockPath)} && flock -w 1800 9 && ${cmd}` : cmd;
}
/** (cmd) => cmd under the lock when the agy runs on the hub machine; remote devices have their own memory. */
export const hubLock = (device) => (cmd) => (device.role === 'hub' ? lockedShell(cmd, config.llmLock) : cmd);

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
  const provider = assertAgentProvider(opts.provider ?? 'claude');
  const mode = opts.permissionMode || 'acceptEdits';
  let command = ['claude', ...CLAUDE_FLAGS, '--permission-mode', mode].join(' ');
  if (provider === 'gemini') {
    const model = opts.model || 'gemini-4-neon-high';
    if (!/^[a-zA-Z0-9_.-]+$/.test(model)) throw new Error('unsafe agent model');
    command = ['agy', '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model, '--mode', 'accept-edits'].join(' ');
  }
  // A non-login zsh user's brew PATH isn't on bash's login PATH, so `claude` isn't found —
  // Prepend the common bin dirs for non-interactive agent sessions (`agy` lives in ~/.local/bin).
  const inner = `export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"; ${cdPart}exec ${command}`;

  return deviceCommand(device, inner, opts);
}

/** Run a shell string on a device: locally for the hub, else over (Tailscale) ssh as ONE quoted arg. */
export function deviceCommand(device, inner, opts = {}) {
  if (device.role === 'hub') {
    // The hub workspace (0.15.0): the same machine as another user. sudo's env_reset keeps the hub's
    // environment (its .env secrets) away from that user; never add -E here.
    if (device.runAs) return { file: 'sudo', args: ['-n', '-u', assertSafeArg(device.runAs, 'runAs'), '-H', 'bash', '-lc', inner] };
    return { file: 'bash', args: ['-lc', inner] }; // local; detached spawn gives its own group
  }
  if (device.connect === 'tailscale-ssh') {
    const user = assertSafeArg(device.sshUser || 'ubuntu', 'sshUser');
    const host = assertSafeArg(device.tailnet || device.sshHost, 'tailnet');
    return { file: 'tailscale', args: ['ssh', `${user}@${host}`, `bash -lc ${sq(inner)}`] };
  }
  const user = assertSafeArg(device.sshUser, 'sshUser');
  const host = assertSafeArg(device.sshHost || device.tailnet, 'sshHost');
  return {
    file: 'ssh',
    args: ['-i', opts.hubKeyPath, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'BatchMode=yes',
      '-o', 'ServerAliveInterval=20', `${user}@${host}`, `bash -lc ${sq(inner)}`],
  };
}

/**
 * Is the last turn in a transcript still open?
 *
 * Every turn ends with a `result`. Anything after that with no `result` is work
 * still in flight — which is now the normal case, because the claude child keeps
 * running after the phone detaches. The client uses this to decide between "claude
 * is working…" and "Stopped"; getting it wrong either strands a spinner forever or
 * invites a second prompt on top of a running turn.
 */
export function isTurnInFlight(events) {
  if (!Array.isArray(events) || events.length === 0) return false;
  return events[events.length - 1]?.type !== 'result';
}

/** One user turn, as a stream-json line for claude's stdin (schema verified in the spike). */
export function wrapUserMessage(text, provider = 'claude') {
  if (assertAgentProvider(provider) === 'gemini') return `${JSON.stringify({ event: 'user', message: { content: text } })}\n`;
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

// ── One-shot Gemini call with every tool refused (moved from the Projects brief runner) ──
// For stage 3's morning briefing: untrusted text goes in, so the process gets nothing to call.

/** Only what the CLI needs. Hub secrets and other tokens never reach the model's process. */
export function childEnv(env, provider = 'claude') {
  const out = {};
  const keys = provider === 'gemini' ? ['PATH', 'HOME', 'LANG', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'] : ['PATH', 'HOME', 'LANG', 'CLAUDE_CODE_OAUTH_TOKEN'];
  for (const k of keys) if (env[k] !== undefined) out[k] = env[k];
  return out;
}

/** `agy -p` once, input on stdin, JSON envelope unwrapped. `agent` names an agy agent profile, if any. */
export function runGemini(prompt, input, spawnFn = spawn, agent = null, model = config.agentModel, lockPath = config.llmLock) {
  return new Promise((resolve, reject) => {
    const settings = {
      agentMode: '', toolPermission: 'strict',
      permissions: { deny: ['read_file', 'write_file', 'command', 'mcp', 'read_url', 'execute_url'].map((action) => `${action}(*)`) },
    };
    const args = ['-p', prompt, '--model', model, ...(agent ? ['--agent', agent] : []),
      '--disable-slash-commands', '--output-format', 'json', '--settings', JSON.stringify(settings), '--print-timeout', '5m'];
    const cmd = lockedArgv(path.join(os.homedir(), '.local/bin/agy'), args, lockPath);
    // detached: own process group, so the timeout kills flock and the agy it forked together.
    const child = spawnFn(cmd.file, cmd.args, { env: childEnv(process.env, 'gemini'), cwd: os.tmpdir(), detached: true });
    let out = '';
    // The wait for the lock counts toward these 5 minutes; a caller that times out falls back (morning: template text).
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }, 5 * 60_000);
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.stdin.on('error', () => {});
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`Gemini CLI exit ${code}`));
      try {
        const envelope = JSON.parse(out);
        if (envelope.status !== 'SUCCESS' || typeof envelope.response !== 'string') throw new Error(envelope.error || 'Gemini returned an invalid response');
        resolve(envelope.response);
      } catch (err) { reject(err); }
    });
    child.stdin.end(input);
  });
}


/** The weekly Gemini quota left (0–1) from `agy usage --json`, or null when it cannot be read.
    Costs no tokens. The smallest `remaining_fraction` among weekly buckets. */
export function agyUsage(execFn = execFile) {
  return new Promise((resolve) => {
    try {
      execFn(path.join(os.homedir(), '.local/bin/agy'), ['usage', '--json'], { timeout: 15_000, env: childEnv(process.env, 'gemini') }, (err, stdout) => {
        if (err) return resolve(null);
        try {
          const fractions = JSON.parse(String(stdout)).command.data.groups
            .flatMap((g) => g.buckets ?? [])
            .filter((b) => String(b.id).includes('weekly') && Number.isFinite(b.remaining_fraction))
            .map((b) => b.remaining_fraction);
          resolve(fractions.length ? Math.min(...fractions) : null);
        } catch { resolve(null); }
      });
    } catch { resolve(null); }
  });
}
