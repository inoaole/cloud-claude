import { createTerminalSanitizer } from './terminal-sanitize.js';

const DRAIN_POLL_MS = 25;
const MAX_COLS = 500;
const MAX_ROWS = 300;

function isOpen(ws) {
  return Boolean(ws) && ws.readyState === (ws.OPEN ?? 1);
}

function schedule(timers, fn, delay) {
  const handle = timers.setTimeout(fn, delay);
  handle?.unref?.();
  return handle;
}

function makeSession({
  ws,
  device,
  release,
  limits,
  audit,
  timers,
}) {
  const sanitizer = createTerminalSanitizer();
  const outputBuffer = [];
  let bufferedBytes = 0;
  let outputBytes = 0;
  let inputBytes = 0;
  let released = false;
  let term = null;
  let termExited = false;
  let paused = false;
  let graceTimer = null;
  let idleTimer = null;
  let drainTimer = null;
  let blockedTimer = null;
  let dataSubscription = null;
  let exitSubscription = null;

  const session = {
    closed: false,
    ready: null,
    onClosed: null,
    ws: null,

    attach(nextWs) {
      if (session.closed) return;
      const previous = session.ws;
      session.ws = nextWs;
      clearGrace();
      wireWs(nextWs);

      if (previous && previous !== nextWs && isOpen(previous)) {
        previous.close(4001, 'replaced');
      }

      audit('pty_attach', { device: device.id });
      flushBuffer();
      if (term && currentQueuedBytes() >= limits.highWaterBytes) pauseTerm();
    },

    setTerm(nextTerm) {
      if (session.closed) {
        try { nextTerm.kill(); } catch { /* already gone */ }
        return false;
      }
      term = nextTerm;
      dataSubscription = term.onData((data) => deliver(data));
      exitSubscription = term.onExit(({ exitCode } = {}) => onTermExit(exitCode));
      audit('pty_open', { device: device.id });
      resetIdle();
      return true;
    },

    deliver,

    close(code, reason, { kill = true } = {}) {
      if (session.closed) return;
      session.closed = true;
      clearGrace();
      clearIdle();
      clearDrain();
      clearBlocked();
      dataSubscription?.dispose?.();
      exitSubscription?.dispose?.();

      const currentWs = session.ws;
      session.ws = null;
      if (kill && term && !termExited) {
        try { term.kill(); } catch { /* already gone */ }
      }
      if (code != null && isOpen(currentWs)) {
        try { currentWs.close(code, reason); } catch { /* socket already gone */ }
      }

      if (!released) {
        released = true;
        release();
      }
      audit('pty_close', {
        device: device.id,
        reason,
        inputBytes,
        outputBytes,
      });
      session.onClosed?.();
    },
  };

  function clearTimer(name) {
    const handle = name();
    if (handle != null) timers.clearTimeout(handle);
  }

  function clearGrace() {
    clearTimer(() => graceTimer);
    graceTimer = null;
  }

  function clearIdle() {
    clearTimer(() => idleTimer);
    idleTimer = null;
  }

  function clearDrain() {
    clearTimer(() => drainTimer);
    drainTimer = null;
  }

  function clearBlocked() {
    clearTimer(() => blockedTimer);
    blockedTimer = null;
  }

  function resetIdle() {
    clearIdle();
    if (session.closed) return;
    idleTimer = schedule(timers, () => {
      idleTimer = null;
      session.close(4002, 'idle_timeout');
    }, limits.idleMs);
  }

  function detach(detachedWs) {
    if (session.closed || session.ws !== detachedWs) return;
    session.ws = null;
    audit('pty_detach', { device: device.id });
    clearGrace();
    graceTimer = schedule(timers, () => {
      graceTimer = null;
      session.close(null, 'grace_expired');
    }, limits.graceMs);
  }

  function parseFrame(raw) {
    let text;
    try {
      if (typeof raw === 'string') text = raw;
      else if (Buffer.isBuffer(raw) || ArrayBuffer.isView(raw)) {
        text = Buffer.from(raw.buffer ?? raw, raw.byteOffset ?? 0, raw.byteLength).toString('utf8');
      } else if (raw instanceof ArrayBuffer) text = Buffer.from(raw).toString('utf8');
      else text = String(raw);
    } catch {
      return null;
    }

    if (Buffer.byteLength(text, 'utf8') > limits.inputBytes) {
      session.close(1009, 'input_too_large');
      return null;
    }

    try {
      const message = JSON.parse(text);
      return message && typeof message === 'object' && !Array.isArray(message)
        ? message
        : null;
    } catch {
      return null;
    }
  }

  function onMessage(raw) {
    if (session.closed) return;
    const message = parseFrame(raw);
    if (!message || session.closed || !term) return;

    if (message.type === 'stdin' && typeof message.data === 'string') {
      const bytes = Buffer.byteLength(message.data, 'utf8');
      if (bytes > limits.inputBytes) {
        session.close(1009, 'input_too_large');
        return;
      }
      inputBytes += bytes;
      resetIdle();
      try {
        term.write(message.data);
      } catch {
        session.close(1011, 'pty_write_failed');
      }
      return;
    }

    if (
      message.type === 'resize'
      && Number.isFinite(message.cols)
      && Number.isFinite(message.rows)
      && message.cols > 0
      && message.rows > 0
    ) {
      try {
        term.resize(
          Math.min(Math.floor(message.cols), MAX_COLS),
          Math.min(Math.floor(message.rows), MAX_ROWS),
        );
      } catch {
        session.close(1011, 'pty_resize_failed');
      }
    }
  }

  function wireWs(nextWs) {
    nextWs.on('message', (raw) => {
      if (session.ws === nextWs) onMessage(raw);
    });
    nextWs.on('close', () => detach(nextWs));
  }

  function currentQueuedBytes() {
    return session.ws && isOpen(session.ws)
      ? Number(session.ws.bufferedAmount) || 0
      : bufferedBytes;
  }

  function startDrainPoll() {
    if (session.closed || drainTimer != null) return;
    drainTimer = schedule(timers, () => {
      drainTimer = null;
      if (session.closed || !paused) return;
      if (currentQueuedBytes() <= limits.lowWaterBytes) {
        clearBlocked();
        try {
          term.resume();
          paused = false;
        } catch {
          session.close(1011, 'pty_resume_failed');
        }
        return;
      }
      startDrainPoll();
    }, DRAIN_POLL_MS);
  }

  function pauseTerm() {
    if (session.closed || !term || paused) return;
    try {
      term.pause();
      paused = true;
    } catch {
      session.close(1011, 'pty_pause_failed');
      return;
    }
    startDrainPoll();
    clearBlocked();
    blockedTimer = schedule(timers, () => {
      blockedTimer = null;
      session.close(4005, 'client_too_slow');
    }, limits.blockedMs);
  }

  function applyBackpressure() {
    if (!session.closed && currentQueuedBytes() >= limits.highWaterBytes) pauseTerm();
  }

  function queue(data, bytes) {
    outputBuffer.push({ data, bytes });
    bufferedBytes += bytes;
    applyBackpressure();
  }

  function flushBuffer() {
    while (!session.closed && outputBuffer.length && isOpen(session.ws)) {
      const item = outputBuffer[0];
      try {
        session.ws.send(item.data);
      } catch {
        detach(session.ws);
        break;
      }
      outputBuffer.shift();
      bufferedBytes -= item.bytes;
    }
    applyBackpressure();
  }

  function deliverSanitized(data) {
    if (session.closed || !data) return;
    const bytes = Buffer.byteLength(data, 'utf8');
    if (outputBytes + bytes > limits.outputBytes) {
      session.close(4003, 'output_limit');
      return;
    }
    outputBytes += bytes;

    if (isOpen(session.ws)) {
      try {
        session.ws.send(data);
      } catch {
        const failedWs = session.ws;
        detach(failedWs);
        queue(data, bytes);
        return;
      }
      applyBackpressure();
      return;
    }
    queue(data, bytes);
  }

  function deliver(data) {
    if (session.closed) return;
    deliverSanitized(sanitizer.push(data));
  }

  function onTermExit(exitCode) {
    if (session.closed) return;
    termExited = true;
    audit('pty_exit', { device: device.id, exitCode });
    deliverSanitized(sanitizer.flush());
    if (!session.closed) session.close(1000, 'session_ended', { kill: false });
  }

  session.attach(ws);
  return session;
}

export function createPtySessionManager({
  spawnPty,
  capture,
  limiter,
  audit = () => {},
  timers = globalThis,
  limits,
}) {
  const sessions = new Map();

  async function initialize(session, { command, captureCommand, device }) {
    let snapshot = '';
    try {
      snapshot = await capture(captureCommand);
    } catch {
      if (!session.closed) audit('pty_capture_failed', { device: device.id });
    }
    if (session.closed) return;

    let term;
    try {
      term = spawnPty(command);
    } catch {
      session.close(1011, 'spawn_failed', { kill: false });
      return;
    }
    try {
      if (!session.setTerm(term)) return;
    } catch {
      session.close(1011, 'spawn_failed');
      return;
    }
    if (snapshot) session.deliver(snapshot);
  }

  function attach({ ws, device, command, captureCommand }) {
    const old = sessions.get(device.id);
    if (old && !old.closed) {
      old.attach(ws);
      return old.ready;
    }

    const release = limiter.acquire('pty');
    if (!release) {
      ws.close(4006, 'hub_overloaded');
      return Promise.resolve();
    }

    const session = makeSession({
      ws,
      device,
      release,
      limits,
      audit,
      timers,
    });
    sessions.set(device.id, session);
    session.onClosed = () => {
      if (sessions.get(device.id) === session) sessions.delete(device.id);
    };
    session.ready = initialize(session, { command, captureCommand, device });
    return session.ready;
  }

  return {
    attach,
    closeAll: () => {
      for (const session of [...sessions.values()]) session.close(1001, 'shutdown');
    },
    size: () => sessions.size,
  };
}
