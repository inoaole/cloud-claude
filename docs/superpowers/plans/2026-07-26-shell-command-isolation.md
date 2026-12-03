# Shell Command Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace sentinel-framed persistent shells with isolated per-run transport children and
close every reviewed accounting, protocol, backpressure, and UI gap.

**Architecture:** Hold one limiter lease per WebSocket and spawn at most one fixed-transport child
per accepted run. Write only the user script to stdin, derive completion from child lifecycle,
raw-count both output streams, and surface concurrent rejection in CommandChat.

**Tech Stack:** Node.js ESM, `node:child_process`, `node:test`, EventEmitter fakes, React,
TypeScript, Vitest.

## Global Constraints

- Exact command/output limits are 65,536 bytes, 8 MiB per command, and 64 MiB per connection.
- Exact shell backpressure values are 256 KiB high, 64 KiB low, 25 ms poll, and 10 seconds blocked.
- Run IDs are ASCII alphanumeric with a maximum length of 128; raw frames are at most 512 KiB.
- No trusted completion token or wrapper enters attacker-controlled shell grammar.
- No command/output/exception content in audit logs and no new dependency.

---

### Task 1: Isolated per-run process lifecycle

**Files:**
- Modify: `hub/src/shell.js`
- Modify: `hub/src/shell.test.js`
- Modify: `hub/src/server.js`

**Interfaces:**
- Consumes: `buildShellCommand(device, opts)` fixed `{ file, args }`.
- Produces: `createShellBridge({ limiter, spawnCommand, audit, timers, now })`.

- [ ] **Step 1: Write failing adversarial and lifecycle tests**

Add real Bash tests that spawn `bash -l`, write only the test script to stdin, end stdin, and
assert child lifecycle reports: function/`printf` overrides cannot forge completion,
brace/redirection syntax completes, `false` exits nonzero, and background inherited output is
received before `close`. Add fake-child tests proving one child per run, no sentinel parsing, and
no `done` before `close`.

- [ ] **Step 2: Verify RED**

Run: `cd hub && node --test src/shell.test.js`

Expected: failures show the current persistent sentinel wrapper accepts forged completion and the
bridge does not spawn/close one transport child per run.

- [ ] **Step 3: Implement isolated children**

Replace persistent initialization with a connection session that calls:

```js
const child = spawnCommand(device);
child.stdin.end(command);
```

Track actual exit code/signal, finalize only on `close`, flush both stream decoders, send one
`done`, remove per-command listeners, and retain the connection lease until connection cleanup.
In `server.js`, inject a fresh `spawn(file, args, { env: process.env })` from the existing builder.

- [ ] **Step 4: Verify GREEN**

Run: `cd hub && node --test src/shell.test.js`

Expected: all adversarial and lifecycle tests pass without open handles.

### Task 2: Raw accounting, bounded protocol, and exact flow control

**Files:**
- Modify: `hub/src/shell.js`
- Modify: `hub/src/shell.test.js`

**Interfaces:**
- Produces: `SHELL_RUN_ID_BYTES = 128`, `SHELL_FRAME_BYTES = 512 * 1024`,
  `SHELL_HIGH_WATER_BYTES = 256 * 1024`, `SHELL_LOW_WATER_BYTES = 64 * 1024`,
  `SHELL_BLOCKED_MS = 10_000`.

- [ ] **Step 1: Write failing boundary/race tests**

Cover invalid UTF-8 raw byte charging on both streams, exact cap and one-byte-over behavior,
run-ID 128/129 boundaries, pre-parse frame close 1009, stdout/stderr callback order, deadline drain
recheck, PTY-config independence, and synchronous finish triggered by send/pause/resume/end.

- [ ] **Step 2: Verify RED**

Run: `cd hub && node --test src/shell.test.js`

Expected: reviewed raw-accounting, frame, deadline, and reentrancy cases fail.

- [ ] **Step 3: Implement bounded protocol and reentrancy guards**

Charge `chunk.length` before decoding and close 4003 before forwarding an over-cap chunk. Decode
each stream independently, never charge decoder flush output twice, and forward callbacks in
observed order. Check raw frame length before parsing. Recheck `closed`, `running`, and
`bufferedAmount` after every potentially reentrant operation and before scheduling a timer.

- [ ] **Step 4: Verify GREEN**

Run: `cd hub && node --test src/shell.test.js`

Expected: focused tests pass with no live fake timers or listeners.

### Task 3: CommandChat concurrent rejection

**Files:**
- Modify: `frontend/src/screens/CommandChat.tsx`
- Modify: `frontend/src/screens/CommandChat.test.tsx`
- Modify if needed: `frontend/src/screens/CommandChat.module.css`

**Interfaces:**
- Consumes: `{ type: 'error', id, reason: 'command_running' }`.
- Produces: rejected block state and fixed local “Another command is already running.” copy.

- [ ] **Step 1: Write failing concurrent submission test**

Submit two commands before the first completes, emit `command_running` for the second ID, and
assert the second block renders rejected local copy rather than `running…`.

- [ ] **Step 2: Verify RED**

Run: `cd frontend && npm test -- --run src/screens/CommandChat.test.tsx`

Expected: the second block remains `running…`.

- [ ] **Step 3: Implement rejection handling**

Add a `rejected` block status. Map only the fixed `command_running` reason to fixed local copy and
render a failure-style `not run` status; never render a server-provided reason string.

- [ ] **Step 4: Verify GREEN**

Run: `cd frontend && npm test -- --run src/screens/CommandChat.test.tsx`

Expected: all CommandChat tests pass.

### Task 4: Verification and release evidence

**Files:**
- Modify: `docs/git/commit-logs/2026-07-26_terminal-resilience.md`
- Modify: `.superpowers/sdd/task-7-report.md`

- [ ] **Step 1: Run final gates**

Run:

```text
cd hub && node --test src/shell.test.js
cd hub && npm test
cd frontend && npm test -- --run src/screens/CommandChat.test.tsx
cd frontend && npm test -- --run
cd frontend && npm run typecheck
cd frontend && npm run build
git diff --check
```

- [ ] **Step 2: Record exact results and commit**

Append a logical fix entry with test counts, update the Task 7 report, stage only Task 7 files,
run `git diff --cached --check`, and commit with a scoped shell-resilience subject.
