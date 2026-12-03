# Hub deployment

The hub (Oracle Ubuntu) runs the Node server as a **systemd service** (`cloud-claude-hub`) so it
survives crashes and reboots. tailscale serve fronts it as tailnet-only HTTPS.

## Install the service (one-time)
```bash
# from the repo on the hub (~/cloud-claude):
sudo cp deploy/cloud-claude-hub.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cloud-claude-hub
```

## Native modules
The hub uses two native addons — `node-pty` (terminal relay) and `better-sqlite3` (Sprint 5
timeline). Both compile on the hub (needs `build-essential`). After a `hub/package.json` dependency
change, run `npm install` in `hub/` on the hub (node 20) so the addons rebuild before restart.

## Deploy an update

From the repo root on the Mac, with the committed tree you want on the hub:
```bash
./deploy/deploy.sh            # tests, build, backup, copy, switch, restart, verify — or roll back
```
It needs the `hub` ssh alias (`~/.ssh/config`: the hub's public IP, user `ubuntu`, the Mac's
`id_ed25519_cloud_claude_hub` key), so it works without Tailscale.

What it does and why, since each step was once done by hand and once got missed:
- **The app is served from `PWA_DIR`** (`.env`), a folder under `frontend/releases/`, not from
  `frontend/dist`. Each deploy makes a new `release-<time>-<sha>` folder and points `PWA_DIR` at
  it. (2026-12-03: `dist` was replaced but `PWA_DIR` still named the old release, so the hub ran
  0.11.0 while the phone got the old screens.) The newest three releases are kept.
- Backups go to `~/cc-backups/` on the hub: `code-<time>.tgz` (hub, shared, deploy, `.env`,
  VERSION; last five) and `timeline-<time>.db` (sqlite3 `.backup`; last three).
- `npm install` runs only when `hub/package-lock.json` changed; the systemd unit is copied and
  reloaded only when `deploy/cloud-claude-hub.service` changed.
- After the restart it checks that `/healthz` reports `VERSION` and that the served
  `index.html` loads the bundle it just built. Any failure from the first copy on restores the
  code backup (including `.env`, so the previous `PWA_DIR`) and restarts. The db is not restored.
- Logs: `ssh hub journalctl -u cloud-claude-hub -f` (or `~/cloud-claude/hub.log`).

CI (`.github/workflows/ci.yml`) runs the same tests and build on every PR; it never deploys.

## Background agent and push (0.11.0)

Gemini sessions run each turn in tmux on the target device, so a task keeps going when the app
closes or the hub restarts. Turn files live on the device in `~/.cloud-claude/agent/<session>/`
(`turn.in`, `log.ndjson`, `err.log`); deleting the session in the app deletes the folder.

Every device that runs tasks (the hub and the MacBook Pro) needs `tmux` and a signed-in `agy`
on the PATH that `bash -lc` sees (`/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin` are
added for you).

After pulling 0.11.0 on the hub:
```bash
cd ~/cloud-claude/hub && npm install            # adds web-push
npx web-push generate-vapid-keys                # once; copy both keys into ~/cloud-claude/.env:
#   VAPID_PUBLIC_KEY=...
#   VAPID_PRIVATE_KEY=...                       # hub only; never commit
sudo cp ~/cloud-claude/deploy/cloud-claude-hub.service /etc/systemd/system/   # adds KillMode=process
sudo systemctl daemon-reload && sudo systemctl restart cloud-claude-hub
```
Then on the phone (the Home Screen app, iOS 16.4+): Settings → Notifications → Task finished.
Without the VAPID keys the hub logs one warning at boot and sends no notifications.

## Gemini through Google AI Pro (Antigravity CLI)

Install the official `agy` Linux CLI as the hub's `ubuntu` service user. The verified
version is `1.5.21`. Sign in with the subscriber's personal Google account, then verify
`~/.local/bin/agy models`. Keep the credentials on that user's machine; never put them
in this repository or in command arguments.

On this headless host the CLI uses its file credential backend. The authenticated
profile is at `~/.gemini/antigravity-cli/antigravity-oauth-token` (directory mode `700`,
file mode `600`). The user's existing profile was transferred from their Mac keychain
over SSH without printing its contents. Do not copy the entire Mac configuration or
conversation directory. The credential is sensitive and must not be included in logs.

Set these non-secret values in the hub's root `.env`:

```dotenv
AGENT_PROVIDER=gemini
AGENT_MODEL=gemini-4-neon-high
BRIEF_PROVIDER=gemini
AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true
```

The CLI's user-bin path is included for local and SSH agent launches. A device can
override `agentProvider` and `agentModel` in `devices.json`; provider/model are fixed
when a session is created. Existing Claude support remains available by setting
`AGENT_PROVIDER=claude` and `BRIEF_PROVIDER=claude`, then restarting the hub.

Install the restricted brief agent before enabling Gemini summaries:

```bash
install -d -m 700 ~/.gemini/config/agents
install -m 600 deploy/agents/cloud-claude-brief.md ~/.gemini/config/agents/cloud-claude-brief.md
```

The brief runner excludes unrelated credentials, disables inherited customizations
and MCP, and denies file, shell, web, and MCP access. Its stdout JSON envelope is
unwrapped before the existing output validation. Interactive coding sessions keep
CLI permission checks and use `accept-edits`, without globally approving tools.

Before changing production defaults, verify streaming text, a file-tool operation,
two turns in the same process, and transcript replay after WebSocket reconnect. Keep
an owner-only backup of changed source and `.env`. Publish the frontend to a fresh
directory and select it with `PWA_DIR` so the previous frontend remains available
for rollback. A single verified Gemini command session peaked at approximately
267 MiB RSS on this roughly 1 GiB host; avoid launching many simultaneous sessions.

Front (once): `sudo tailscale serve --bg 8787` → `https://cloud-claude-hub.<tailnet>.ts.net/`.

## Projects brief runner (PM view)

The hub never calls an LLM on a request. `hub/src/brief.js` summarises Discord and reviews this
week's PRs with `claude -p`, writing `data/briefs/<project>.json` (or `$BRIEFS_DIR`).

One-time:
```bash
# hub .env — same value as ~/penalty-bot/.env
CLAUDE_CODE_OAUTH_TOKEN=...
# projects.json — mabc entry
"schedule": { "repo": "example-team/team-outline", "path": "기획/schedule.json" }
```
The bot token (`<bot account>`) needs **Read** on `example-team/team-outline`.

Versions come from **GitHub milestones** on the penalty-bot `repos` (title `0.1.0 — MVP` → version
`0.1.0`, due date required). Issues attached to a milestone are its features; owner = assignee,
else the author. `schedule.json` only holds the timeline's phase bands: `{ "phases": [...] }`.

Cron (every 2h):
```bash
0 */2 * * * cd /home/ubuntu/cloud-claude && /usr/bin/flock -n /tmp/cc-brief.lock /usr/bin/node hub/src/brief.js >> brief.log 2>&1
```
If the runner stops, the phone shows "요약이 갱신되지 않음" after 6 hours — never a quiet day.
