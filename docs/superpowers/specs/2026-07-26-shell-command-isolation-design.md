# Shell Command Isolation Design

## Goal

Make Chat-mode command completion, output limits, and one-command admission impossible for user
shell syntax to forge or bypass while preserving local, classic SSH, and Tailscale SSH devices.

## Architecture

The WebSocket owns one `relayLimiter.acquire('shell')` lease for its whole lifetime, but it does
not own a persistent shell. Each accepted `run` message starts one fresh transport child using the
existing fixed executable/argument builder. The user script is the only data written to that
child's stdin, followed by EOF. It is never interpolated into an argv element, wrapper, sentinel,
initialization script, or trusted shell grammar.

Node observes completion out-of-band. The command is running from successful spawn until the
child's `close` event, which occurs after the child's stdio streams close. The `exit` event records
the actual exit code or signal, but cannot send `done`. `close` flushes both streaming decoders in
the order their callbacks arrive, then sends one `done`. Background descendants that retain a
pipe therefore delay `done` and remain subject to output, idle, blocked-client, socket-close, and
fatal cleanup.

## Output and limits

Raw stdout and stderr chunk lengths are charged exactly once before decoding:

- 8 MiB per command;
- 64 MiB cumulatively per WebSocket connection.

Both streams are forwarded as `out` frames using their observed Node callback order. Each stream
has its own streaming UTF-8 decoder so split sequences decode correctly; invalid sequences still
consume their original raw byte count. Decoder flush output is forwarding only and is not charged
again. The implementation documents that ordering is the inter-stream arrival order observed by
Node, because separate OS pipes cannot promise source-level ordering.

The child stdout and stderr streams pause once `ws.bufferedAmount` is above 256 KiB. A 25 ms poll
resumes both only below 64 KiB. The ten-second deadline rechecks the low watermark before closing
4005, covering the race where draining happens immediately before the deadline callback.

## Input and protocol

Commands remain limited to 65,536 UTF-8 bytes. Run IDs are ASCII alphanumeric and at most 128
characters. A raw WebSocket message is limited to 512 KiB before `JSON.parse`, covering JSON
escaping overhead while bounding parser input. An oversized first command/frame closes 1009.
While a child is running, any otherwise valid `run` message receives the fixed
`command_running` error without spawning or killing the active child.

`CommandChat` handles that error by marking the matching block rejected with fixed local text,
so no rejected block remains in the running state.

## Lifecycle and errors

Every terminal path is idempotent. Socket close/error, idle timeout, output cap, blocked timeout,
spawn/setup/write/decoder/send/pause/resume failure, and initialization reentrancy kill the
current child if present, clear listeners/timers, and release the connection lease exactly once.
Per-command close removes only command listeners/state and keeps the connection lease for the
next run. Spawn failure closes 1011 with fixed local protocol semantics.

All shell audits contain lifecycle metadata and byte counts only. No command, stdout, stderr,
decoded output, exception message, or completion secret is logged. No dependency is added.

## Verification

Hub tests use deterministic child/socket/clock fakes plus real Bash adversarial integration cases
for function/`printf` overrides, braces/redirection, false exit status, and background inherited
output. Frontend coverage submits two commands and verifies a server rejection retires the second
block. Final gates are focused shell, full Hub, focused CommandChat, full frontend, typecheck, and
production build.
