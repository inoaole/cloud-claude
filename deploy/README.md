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
AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true
```

The CLI's user-bin path is included for local and SSH agent launches. A device can
override `agentProvider` and `agentModel` in `devices.json`; provider/model are fixed
when a session is created. Existing Claude support remains available by setting
`AGENT_PROVIDER=claude`, then restarting the hub.

Interactive coding sessions keep CLI permission checks and use `accept-edits`, without
globally approving tools.

Before changing production defaults, verify streaming text, a file-tool operation,
two turns in the same process, and transcript replay after WebSocket reconnect. Keep
an owner-only backup of changed source and `.env`. Publish the frontend to a fresh
directory and select it with `PWA_DIR` so the previous frontend remains available
for rollback. A single verified Gemini command session peaked at approximately
267 MiB RSS on this roughly 1 GiB host; avoid launching many simultaneous sessions.

Front (once): `sudo tailscale serve --bg 8787` → `https://cloud-claude-hub.<tailnet>.ts.net/`.

## Assistant tools and morning message (0.13.0)

The home chat is the assistant. It answers from the hub's own data through an MCP endpoint inside
the hub process (`POST /mcp`, bearer token). The data is the day log and note, stocks, devices,
tasks, and four read-only looks at a device: list a folder, read a file, git state, process names.
Paths that hold credentials (`.ssh`, `.env`, keys, …) are refused on the device by their resolved
path.

Once, on the hub as `ubuntu`:
```bash
openssl rand -hex 32                     # put it in ~/cloud-claude/.env as HUB_MCP_TOKEN=…, then deploy
agy mcp add --header "Authorization: Bearer <that token>" hub http://127.0.0.1:8787/mcp
agy mcp list                             # hub  http  enabled
```
- The home session runs with `HOME_AGENT_MODEL` (default `gemini-4-hydrogen-low`, ~13 s for a
  lookup; `gemini-4-neon-high` took ~33 s). Its agy may call `mcp(hub/*)` and read the tool
  schemas under `~/.gemini/antigravity-cli/mcp/hub/`. Commands, file writes and URLs are denied.
  Background tasks deny `mcp(*)`.
- Each day the home chat starts a fresh agy conversation. The chat on the phone runs on.
- The morning message needs no cron. The hub checks every 10 minutes. It sends at most once a day:
  when today's stock briefing arrives, or from 09:00 at the latest, and only if something changed.
  It uses one `agy -p` call, or a fixed sentence when the weekly quota is under 10 %.
- If the assistant answers empty with "Blocked", compare the schema path above with
  `ls ~/.gemini/antigravity-cli/mcp/` on the hub.

## Code tab and approvals (0.14.0)

A task from the code tab runs on its device like before (tmux, `agy`), with more allowed:
`git add`/`commit`/`switch`/`checkout -b`, `mkdir`, and the usual test and build commands
(`npm test`, `npm run test|build|lint`, `npx vitest|tsc`, `node --test`, `pytest`, `go test`,
`cargo test`). `git push`, `rm` and installs are denied by rule, so the task says it could not.

**The worker cannot push.** Every turn starts without git credentials (`WORKER_ENV` in
`hub/src/worker-commands.js`). The credential helpers (keychain, gh) are reset, ssh remotes get
`false` for ssh, and nothing may prompt. Known gap: code the worker writes and then runs can still
push on purpose, by clearing those variables or by calling `gh`. Closing it needs a separate OS
user for the worker.

**The hub pushes after you allow it.** When a task turn ends well, the hub reads the repo once:
its diff stat against where the task began, and whether the branch has a commit `origin` lacks. If
it has, an approval opens, pinned to that commit. A "…에 올려도 될까요" push goes out, and a card
shows in home and in the task. Allow runs `git push origin <sha>:refs/heads/<branch>` on the
device, over the hub's ssh login, as the device's user and with its credentials. It never force
pushes. If "올리기" was unchecked for the task, the hub pushes without asking.

**On a Mac (0.14.1):** over ssh, macOS keeps the login keychain locked ("User interaction is not
allowed"). agy's login and git's credentials live there, so a task started over ssh could not log in
and a push could not authenticate. Tasks therefore run on their own tmux server, `tmux -L cc`. On a
Mac that server is started in the login session by a LaunchAgent, and the hub's push runs inside it
(`tmux -L cc run-shell`). Install it once on each Mac:
```bash
cp deploy/macos/cloud-claude-tmux.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/cloud-claude-tmux.plist
tmux -L cc ls                            # keep: 1 windows
```
Without it a Mac refuses to start a task ("This Mac's login-session tmux is not running"). Killing
that server (`tmux -L cc kill-server`) also ends running tasks; `launchctl kickstart
gui/$(id -u)/com.cloud-claude.tmux` (or logging in again) starts it. Do not start `tmux -L cc` by hand
over ssh: that server has a locked keychain and the original failure comes back without a refusal.

What this changes on a Mac: tasks now run where the login keychain is open. Code a task writes and
then runs (`npm test` in a repo) could read a token from the keychain (`gh auth token`, `security`)
and push on its own. That is the known gap above, now real on Macs; before 0.14.1 no task could run
there at all. The full fix is still a separate macOS user for tasks.

The hub pushes as the Mac's **active gh account**, the same as `git push` in your terminal. Switch first
(`gh auth switch --user …`) when the repo belongs to the other account, or the card shows
"denied to <account>". Check without pushing, from the hub:
```bash
ssh -i ~/.ssh/<hub key> <user>@<mac> 'export PATH=/opt/homebrew/bin:$PATH; tmux -L cc run-shell "cd <a repo> && git push --dry-run origin HEAD"'
```
Before deploying 0.14.1, no task may be running. Turns started earlier sit on the default tmux socket.
The hub, now looking on `-L cc`, stops watching them, but they keep running and keep writing to the
same log, so a later turn could read their result as its own. Check on the hub and on each device:
```bash
tmux ls 2>/dev/null | grep '^cc-'        # must print nothing; otherwise wait, or tmux kill-session -t =cc-<id>
```

- New in the code tab: 확인이 필요해요 / 하는 중 (last three steps) / 끝난 일 (files changed and bars).
- 새 작업 lists git projects found under `~` on reachable devices (5 levels, dot-folders skipped).
- 터미널 열기 in a task opens tmux `cct-<id>` in the task's folder. Deleting the task closes it.
- A new stock briefing whose checks hit a stop rule sends one "손절 규칙에 닿았어요" push.

## Removed in 0.12.0: Projects brief runner

The Projects tab and `hub/src/brief.js` are gone. On the hub, delete the 2-hourly cron line that
ran it (`crontab -e`, the `cc-brief.lock` line) and, if you like, `data/briefs/`, `brief.log`,
`projects.json` and `~/.gemini/config/agents/cloud-claude-brief.md`.
