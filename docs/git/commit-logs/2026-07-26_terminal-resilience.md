# Commit Log — 2026-07-26 · terminal resilience

- `feat(pty): sanitize streaming terminal output`
  Add a stateful terminal-output sanitizer that removes BEL- and ST-terminated OSC sequences
  across chunk boundaries, preserves non-OSC escape sequences, bounds oversized OSC payloads,
  and safely rejoins split Unicode surrogate pairs. The focused sanitizer suite passes all 3
  tests, and the full Hub suite passes all 91 tests.

- `fix(pty): close OSC sanitizer bypasses`
  Keep repeated ESC bytes pending as a fresh escape so they cannot reconstruct a forwarded OSC,
  and strip C1 OSC sequences terminated by C1 ST across every normal and oversized streaming
  state. Focused coverage passes all 11 sanitizer tests, and the full Hub suite passes all 99
  tests.

## Task 2 — Relay limiter and exact configuration

- `feat(hub): add device relay resource limits`
  Add a per-device relay limiter with total and PTY, shell, and Agent mode caps, idempotent
  release functions, and observable active counts. Configure the exact relay, reconnect,
  timeout, input/output, backpressure, and scrollback defaults through environment variables,
  with matching documented values in `.env.example`. Focused limiter and configuration coverage
  passes all 4 tests, and the full Hub suite passes all 103 tests.

- `fix(hub): reject inherited relay modes`
  Reject `toString`, `constructor`, and `__proto__` as invalid relay modes by checking only the
  counter object's own properties, so prototype-chain names cannot consume total capacity or
  corrupt counts. The regression test first failed all 3 inherited-name cases, then the combined
  Task 2 suite passed all 7 tests and the full Hub suite passed all 106 tests.

## Task 3 — Safe tmux capture and SSH timeout commands

- `feat(pty): add safe tmux scrollback capture`
  Add fixed-argv scrollback capture builders for local tmux, Tailscale SSH, and classic SSH,
  clamp capture depth to 1–2000 lines, reject unsafe SSH target fields, and apply a fixed
  connection timeout consistently to live and capture commands through shared composition.
  The focused PTY suite passes all 14 tests, and the full Hub suite passes all 112 tests.

## Task 4 — PTY session manager state machine

- `feat(pty): preserve terminal relays across reconnects`
  Add a dependency-injected, per-device PTY lifecycle manager with deterministic reconnect
  grace, active-client replacement, fixed close codes, exact limiter release, ordered replay,
  streaming OSC sanitization, byte and idle caps, and pause/resume backpressure. EventEmitter
  fakes and a fake clock cover normal, failure, and async capture race paths without real-time
  waits or open handles. The focused manager and sanitizer suite passes all 35 tests, and the
  full Hub suite passes all 136 tests.

- `fix(pty): harden websocket lifecycle failures`
  Reject resize dimensions that floor below one, make WebSocket listener adoption transactional,
  clean partial bindings and release admission on setup failure, preserve and replay unsent output
  after transport failure, and contain throwing close methods with terminate fallback. The focused
  manager and sanitizer suite passes all 40 tests, and the full Hub suite passes all 141 tests
  without open-handle warnings.

## Task 5 — Hub PTY lifecycle integration

- `refactor(hub): delegate terminal lifecycle to session manager`
  Replace the inline WebSocket-to-PTY lifecycle with one process-wide relay limiter and PTY
  manager, compose live and capture commands as fixed executable/argument arrays, and capture
  scrollback through `execFile` without shell interpolation. SIGTERM and SIGINT now close all
  managed PTYs before the HTTP server and exit only after the server close callback or a
  five-second deadline. A child-process regression covers repeated graceful shutdown signals;
  the focused terminal integration suite passes all 60 tests and the full Hub suite passes all
  142 tests.

- `fix(hub): harden terminal bridge and shutdown finalization`
  Contain PTY command and synchronous attachment failures after WebSocket upgrade, emit
  metadata-only audits, and close the upgraded socket with 1011 plus a guarded terminate
  fallback instead of allowing raw HTTP rejection. Move shutdown into an injected,
  deterministic finalizer that closes PTYs before the server, ignores repeated signals, clears
  the hard deadline after callbacks, exits 0 only on clean completion, and exits 1 on cleanup,
  callback, synchronous close, or deadline failure. The smoke test now lets the Hub bind an
  ephemeral port directly, the focused terminal integration suite passes all 69 tests, and the
  full Hub suite passes all 151 tests.

- `test(hub): bound shutdown smoke health checks`
  Give the child-process shutdown smoke a 25-second outer budget around its sequential
  listening, health, and shutdown deadlines, cap each health request at 500 milliseconds with an
  abort signal, and await child cleanup on failed paths. Focused shutdown and lifecycle coverage
  passes all 11 tests, and the full Hub suite passes all 152 tests.

## Task 6 — Frontend terminal reconnection

- `feat(frontend): reconnect terminal without losing xterm state`
  Keep one xterm and FitAddon while replacing WebSockets with fresh single-use tokens and exact
  1/2/4-second retries for network loss or service restart only. Guard token promises, timers,
  and socket handlers against stale work and unmount; preserve input, binary/string output,
  focus, and resize behavior; and show fixed local close messages with a manual retry after
  non-retryable closes or exhausted automatic attempts. Add the reconnecting console status and
  add Vite proxy plus Workbox exclusions for the Task 6 route prefixes `/run`, `/agent`,
  `/devices`, `/sessions`, `/rollup`, and `/note`. The focused
  Terminal and Machines suites pass all 24 tests, the full frontend suite passes all 56 tests,
  and the TypeScript/Vite production build succeeds.

- `fix(frontend): announce console connection status`
  Expose the transient DeviceConsole connection label as a polite status live region so
  Connecting, Reconnecting, Connected, and Disconnected state changes are announced without
  interrupting the current task. The focused accessibility regression first failed because the
  status role was absent, then passed 1 of 1 tests after the semantic-only fix.

## Task 7 — Shell relay resource bounds

- `docs(shell): design isolated per-run command execution`
  Specify one limiter lease per Chat WebSocket and one fresh fixed-transport process per command,
  with user script only on stdin and completion derived exclusively from process close after stdio
  drains. Lock raw stdout/stderr accounting, frame and run-ID bounds, exact shell backpressure,
  reentrant cleanup, and CommandChat concurrent-rejection behavior before implementation.

- `feat(shell): bound command relay resources`
  Move Chat-mode shell lifecycle into a dependency-injected bridge that acquires the shared shell
  relay lease before spawn and releases it exactly once on every normal, timeout, overload, cap,
  socket, child, stream, and exception path. Enforce exact 64 KiB UTF-8 command, 8 MiB
  per-command output, and 64 MiB cumulative connection-output limits; reject concurrent commands
  without closing the active command; and reset only the per-command counter at a matching
  sentinel. Add strict 256 KiB/64 KiB pause-resume backpressure with 25 ms polling and a
  ten-second 4005 deadline, metadata-only stderr auditing, anchored sentinel parsing, split UTF-8
  decoding, and guarded cleanup for spawn, listener, write, send, pause, resume, close, and
  synchronous error races. Use an internal cryptographically random completion token so command
  output cannot forge a sentinel, account and preserve output between commands, and contain
  WebSocket errors. The focused shell suite passes all 37 tests, the full Hub suite passes all
  183 tests, and the focused CommandChat suite passes all 3 tests.

- `fix(shell): isolate each command process`
  Replace the injectable persistent-shell sentinel protocol with one fresh fixed-argv transport
  child per accepted command, deliver the user script only through stdin, and derive completion
  from actual process exit plus `close` after stdout and stderr drain. Count raw bytes from both
  streams exactly once against 8 MiB command and 64 MiB connection caps, bound run IDs to 128
  alphanumeric characters and raw frames to 512 KiB, and make shell flow-control constants
  independent of PTY configuration. Recheck the blocked deadline and guard synchronous
  send/pause/resume/end/setup races without leaking listeners, timers, children, or the
  connection lease. CommandChat now retires concurrent and startup-failed blocks with fixed local
  messages. Real Bash injection/background regressions and deterministic boundary/error coverage
  pass all 33 focused shell tests and all 179 Hub tests; CommandChat passes all 5 focused tests,
  the frontend passes all 58 tests and typecheck, and the production build succeeds.

- `fix(shell): correct Tailscale remote argv`
  Remove the post-destination `--` that Tailscale SSH forwards as part of the remote command, so
  Linux peers receive exactly `bash -l` while the user script remains stdin-only. Exact builder
  coverage and a Tailscale-to-system-SSH forwarding model guard the argv and stdin boundary.
  The focused shell suite passes all 34 tests, the full Hub suite passes all 180 tests, and the
  focused CommandChat suite plus frontend typecheck pass unchanged.

## Task 8 — Agent limits without event loss

- `feat(agent): apply bounded lossless output flow control`
  Move Agent lifecycle ownership into a dependency-injected bridge that acquires the shared
  Agent relay lease before spawn and releases it exactly once across exit, deletion, grace,
  idle, admission, spawn, stream, socket, send, pause, and resume paths. Enforce exact 64 KiB
  UTF-8 prompts, bounded raw frames, independent 64 MiB raw and serialized lifetime output
  accounting, and ordered byte-counted replay without dropping protocol events. Pause stdout
  while detached or above fixed 256 KiB backpressure, drain below 64 KiB on unrefed 25 ms polls,
  and terminate the process group after ten blocked seconds with a specific status. Completed
  results enter a 30-minute idle state that valid input clears; expiry reports `idle_timeout`.
  Agent stderr audits now contain byte metadata only. Deterministic lifecycle tests cover exact
  boundaries, split multibyte output, reconnect ordering, deadline rechecks, reentrant callbacks,
  and cleanup races. The focused Agent/session tests, all 198 Hub tests, focused Agent frontend
  tests, all 58 frontend tests, and frontend typecheck pass.

- `fix(agent): drain terminal events before exit`
  Delay terminal cleanup until child stdout end/close flushes the streaming decoder and every
  ordered result/output plus exit event drains through the single byte-accounted protocol queue.
  Preserve the full 45-second detach grace at low volume, apply strict high/low watermark
  equality, retain the bridge and lease through terminal backpressure, and force ordered terminal
  delivery with safe close fallback at the blocked deadline. Bound raw Agent frames at exactly
  65,536 bytes and route reattach, spawn-error, status, and exit messages through the same queue.
  AgentChat now finalizes active turns with fixed local output-limit, slow-client, idle-timeout,
  process-exit, and socket-close messages while preserving completed turns. A final regression
  covers stdout ending before child exit while a backed-up socket later drains. The focused
  Agent/session suite passes all 47 tests, the full Hub suite passes all 207 tests, the focused
  Agent frontend suite passes all 12 tests, the full frontend passes all 63 tests, and typecheck
  plus the production build succeed.

- `fix(agent): adopt reattached sockets transactionally`
  Wire a replacement Agent WebSocket completely before promoting it, then remove every listener
  from the previous transport and retire it with 4001 `replaced`. A throwing old close falls back
  to terminate without interrupting queued-output drain through the new socket. Failed candidate
  listener registration rolls back cleanly to the previous live client, same-socket attachment is
  idempotent, and stale sockets cannot submit input. Deterministic repeated-takeover cleanup keeps
  exactly one child, bridge, and limiter lease. The focused Agent/session suite passes all 50
  tests, the full Hub suite passes all 210 tests, and the focused Agent frontend suite passes all
  12 tests.

## Task 9 — Terminal-resilience verification

- `docs: record terminal resilience milestone`
  Record evidence for all six Sprint 4 automated resilience and safety outcomes: bounded tmux
  capture plus stable-xterm reconnect, 45-second detach grace, lossless high/low-water
  backpressure, PTY/Shell/Agent relay and byte caps, streaming OSC sanitization, metadata-only
  audits, and managed PTY/Agent shutdown cleanup. Fresh complete gates pass Hub 214/214, shared
  11/11, collector 27/27, and frontend 64/64 tests; frontend typecheck and the production build
  succeed with `frontend/dist` emitted. The project Playwright script builds the frontend, starts
  the local Hub, waits for `/healthz`, and passes its iPhone 15 Pro unlock/gating smoke 1/1
  without a Mac mini. Real-iPhone network-flap, scrollback, and output-flood acceptance remains
  explicitly pending for the release phase.

- `fix(device): correct Tailscale remote argv`
  Remove the post-destination `--` from Tailscale PTY live, PTY capture, and Agent commands
  because Tailscale forwards every argument after the destination into system SSH's remote
  command. Exact argv and forwarding-model regressions prove the remote command now begins with
  `tmux` or `bash` rather than `--`, while Agent prompts remain on stdin and device target
  validation stays unchanged. The corrected expectations and regressions first failed 5 of 62
  tests, then passed 62/62; the combined PTY/PTY-session/Agent/session set passes 96/96 and the
  pre-commit full Hub suite passes 213/213.

- `docs: refresh terminal resilience verification evidence`
  Refresh the post-fix milestone evidence to Hub 214/214, shared 11/11, collector 27/27, and
  frontend 64/64, with frontend typecheck and production build successful and the real local-Hub
  Playwright smoke passing 1/1. Clarify the shipped PTY low-water behavior as resuming at or below
  64 KiB and record that Tailscale forwarding begins the remote command with `tmux` or `bash`.
  Live-iPhone acceptance remains pending for release.

- `fix(agent): preserve Tailscale remote shell boundary`
  Pass Agent mode exactly one post-destination remote command string to Tailscale SSH, matching
  classic SSH's `bash -lc '<quoted inner>'` boundary. This prevents OpenSSH's space-joining of
  separate remote arguments from exposing the PATH-export semicolon and subsequent `cd`/`claude`
  command to the outer remote shell. The forwarding regression proves one exact remote string,
  keeps prompts on stdin, and executes an analogous local shell to verify PATH, cwd, and Agent
  argv remain inside the inner bash. Corrected expectations first failed 2 of 48 Agent tests,
  then passed 48/48; combined Agent/PTY/session coverage passes 97/97 and the pre-commit Hub suite
  passes 214/214.

- `docs: refresh Agent boundary verification evidence`
  Record the final post-boundary-fix gates: Hub 214/214, shared 11/11, collector 27/27, and
  frontend 64/64 tests, with frontend typecheck clean, the production build transforming 80
  modules and emitting `frontend/dist`, and the real local-Hub Playwright smoke passing 1/1 in
  4.5 seconds. Clarify that Agent mode gives Tailscale exactly one shell-quoted post-destination
  remote string, so OpenSSH cannot expose the inner PATH export, cwd change, or `claude` argv to
  the outer shell. Real-iPhone network-flap, scrollback, and output-flood acceptance remains
  explicitly pending for release.
