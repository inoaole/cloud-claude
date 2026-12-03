# Gemini provider for cloud-claude

Approved in the conversation: replace the server's Claude default with Google AI Pro through Antigravity CLI, keep Claude available for rollback, and transfer the existing local Antigravity authentication to the user's Ubuntu server without printing credentials.

## Design

Keep the Node hub, WebSocket protocol, session lifecycle, transcript replay, and device SSH transport. Select `claude` or `gemini` through server configuration, snapshot that choice on each session, and translate Antigravity NDJSON into the existing phone events. Gemini uses `agy --input-format stream-json --output-format stream-json --model gemini-4-neon-high --mode accept-edits`; it must not disable permission checks globally. Executable lookup includes `$HOME/.local/bin`.

The periodic project brief runner uses the selected provider independently of interactive sessions. Its Gemini invocation receives only the supplied data and a deny policy for all supported file, command, web, and MCP actions; it must not inherit GitHub, Discord, or hub credentials. Keep the existing validation and stale-result behavior. The collector and shared schema recognize `agy`. Phone copy refers to the AI rather than claiming every session is Claude.

## Authentication and deployment

Use the user's existing Antigravity credential only on their Ubuntu server. Transfer over SSH with no token in command arguments, logs, source, or Git. Use the CLI's supported credential persistence where available and owner-only permissions. Back up deployed source and environment before replacing files. Install the official Linux CLI, verify a minimal Gemini response, verify both-turn streaming and tool execution, then deploy the tested hub and frontend. Enable Gemini only after authentication works. Leave Claude installed.

## Acceptance

Existing Claude tests pass. Gemini tests cover startup, input, streaming text, tool states, result errors, duration units, malformed data, and consecutive turns. The brief runner's tool-denial and secret isolation are tested. Build and existing tests pass. A real authenticated WebSocket session on the production hub completes two Gemini turns and replays history after reconnect. Health remains good after restart. Verify a single session's memory on the approximately 1 GB host.
