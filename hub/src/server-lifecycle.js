function closeUpgradedSocket(ws, code, reason) {
  try {
    ws.close(code, reason);
  } catch {
    try { ws.terminate?.(); } catch { /* socket already gone */ }
  }
}

export function createPtyBridge({
  config,
  buildCommands,
  ptySessions,
  audit,
}) {
  function fail(ws, device, event, reason) {
    try { audit(event, { device: device.id }); } catch { /* audit sink unavailable */ }
    closeUpgradedSocket(ws, 1011, reason);
  }

  /** `task` = {id, cwd} opens that task's terminal (stage 4). */
  return function bridgePty(ws, device, task = null) {
    let commands;
    try {
      commands = buildCommands(device, config, task);
    } catch {
      fail(ws, device, 'pty_command_error', 'command_failed');
      return;
    }
    try {
      void ptySessions.attach({
        ws,
        device,
        command: commands.live,
        captureCommand: commands.capture,
        key: task ? `${device.id}:${task.id}` : device.id,
      });
    } catch {
      fail(ws, device, 'pty_attach_error', 'attach_failed');
    }
  };
}

export function createShutdownHandler({
  server,
  ptySessions,
  exit,
  timers = globalThis,
  deadlineMs = 5_000,
}) {
  let started = false;
  let finalized = false;
  let hardDeadline = null;

  // Exit status contract: 0 means PTY cleanup and the server close callback both succeeded.
  // Cleanup errors, close errors/throws, and the hard deadline all finalize once with status 1.
  function finalize(code) {
    if (finalized) return;
    finalized = true;
    if (hardDeadline != null) {
      timers.clearTimeout(hardDeadline);
      hardDeadline = null;
    }
    exit(code);
  }

  return function shutdown() {
    if (started) return;
    started = true;

    let cleanupFailed = false;
    try {
      ptySessions.closeAll();
    } catch {
      cleanupFailed = true;
    }

    hardDeadline = timers.setTimeout(() => finalize(1), deadlineMs);
    try {
      server.close((error) => finalize((error || cleanupFailed) ? 1 : 0));
    } catch {
      finalize(1);
    }
  };
}

/** Last express handler: errors answer JSON, never express's HTML page with a stack trace. */
export function jsonErrorHandler(audit = () => {}) {
  return (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number(err?.status ?? err?.statusCode) || 500;
    if (status >= 500) {
      audit('server_error', { msg: String(err?.message || err) });
      return res.status(500).json({ error: 'server_error' });
    }
    const error = err?.type === 'entity.parse.failed' ? 'bad_json' : err?.type === 'entity.too.large' ? 'too_large' : 'bad_request';
    return res.status(status).json({ error });
  };
}
