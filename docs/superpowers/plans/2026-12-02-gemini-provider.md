# Gemini provider implementation plan

> Execute inline with the executing-plans workflow. The user approved implementation and deployment, including transfer of their existing authentication.

**Goal:** Run cloud-claude's AI sessions and project summaries with Gemini through the Google AI Pro Antigravity CLI.

**Architecture:** Preserve the hub's existing WebSocket events and SSH transport. Add provider-specific CLI arguments and an Antigravity stream translator, with provider selection snapshotted per session. Keep Claude as the code default and activate Gemini in the production environment after verification.

**Tech Stack:** Node.js, node:test, React/TypeScript, Vitest, Antigravity CLI, SSH, systemd.

## Global constraints

- No new runtime dependencies.
- No credential contents in repository, command arguments, or logs.
- Keep permission checks; briefs deny file, command, web, and MCP access.
- Preserve existing device reachability and unrelated server services.

## Tasks

- [x] Install official `agy` on Ubuntu and securely transfer existing local authentication. Verify `agy models` and a minimal Neon response before enabling the provider.
- [x] Add failing tests to `hub/src/agent.test.js` for Gemini commands and input, and `hub/src/gemini.test.js` for actual NDJSON events. Run `node --test hub/src/agent.test.js hub/src/gemini.test.js`, confirm missing-provider failures, then implement `hub/src/gemini.js` and extend `hub/src/agent.js`.
- [x] Add a session-provider snapshot regression in `hub/src/sessions.test.js`; extend `hub/src/sessions.js`, `hub/src/config.js`, and the `/sessions` and agent bridge paths in `hub/src/server.js`. Exercise both providers and reconnect behavior.
- [x] Add brief-runner regressions in `hub/src/brief.test.js` for Gemini invocation, error reporting, restrictive permissions, and environment isolation. Extend `hub/src/brief.js` while preserving the validated brief output and caching behavior.
- [x] Add an `agy` session-observation test and schema-validation test; update `collector/src/scan.js`, `shared/schema.js`, and the frontend session tool union. Replace Claude-specific phone copy with provider-neutral wording.
- [x] Run hub/shared/collector tests, frontend tests, and the frontend build. Review the diff for stream duplication, stale sessions, command injection, permission changes, and token leakage.
- [x] Back up deployed source/environment, deploy only changed files plus the built frontend, set Gemini defaults, restart the hub, and exercise authenticated production session creation, two turns, reconnect replay, and cleanup. Verify health and memory. Update deployment docs with the actual supported auth and rollback procedure.

## Verification evidence

- 2026-12-02: 222 Node tests and 81 frontend tests passed; TypeScript/Vite production build passed.
- Independent code review passed after adding regression coverage for interrupted tool calls and structured errors.
- Production: `gemini-4-neon-high` completed a file-tool operation and two turns with retained context; authenticated WebSocket reconnect replayed both turns successfully.
- Actual restricted brief invocation returned JSON without revealing a canary file or executing an injected write.
- Deployed source/environment backup: `/home/ubuntu/cloud-claude-backups/gemini-20261201-162522`.
- Production defaults: `AGENT_PROVIDER=gemini`, `AGENT_MODEL=gemini-4-neon-high`, `BRIEF_PROVIDER=gemini`. Authentication file permissions verified as `600`.
