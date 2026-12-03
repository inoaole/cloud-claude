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

Since 0.15.0 tasks run in the hub workspace (next section), not on a Mac: over ssh, macOS keeps the
login keychain locked, so agy could not log in and git could not authenticate there.

- New in the code tab: 확인이 필요해요 / 하는 중 (last three steps) / 끝난 일 (files changed and bars).
- 터미널 열기 in a task opens tmux `cct-<id>` in the task's folder. Deleting the task closes it.
- A new stock briefing whose checks hit a stop rule sends one "손절 규칙에 닿았어요" push.

## Coding tasks in the hub workspace (0.15.0)

Coding tasks run on the hub as `ccworker`, a user with no GitHub token. The hub (`ubuntu`) keeps
bare mirrors of your repos in `/srv/cc-mirrors` and gives each task its own clone in
`/home/ccworker/work`. agy runs there as `ccworker` (`sudo -n -u ccworker -H`, which resets the
environment, so `.env` values never reach it). When you allow a push, the hub fetches that exact commit
from the task's clone, with upload-pack running as `ccworker`, and pushes it from its mirror with the
token. The hub never runs git as itself inside a task's clone, so the worker cannot leave it hooks or
config. The worker cannot push: it has no token, cannot read `.env`, and installs and `git push` are
denied.

Once, on the hub as `ubuntu`, after deploying 0.15.0 (the script arrives with it):
1. Give the hub a GitHub token in `~/cloud-claude/.env` as `HUB_GH_TOKEN=…` (or the existing
   `GITHUB_TOKEN=…`; never commit it). Prefer a separate bot account invited as a collaborator
   (Write) on the repos tasks may touch, with a classic `repo` token: pushes then show as the bot, and
   branch protection (public repos, or a paid plan) can keep it off `main`. 새 작업 lists only repos the token may push to.
2. `cd ~/cloud-claude && CC_GIT_NAME=… CC_GIT_EMAIL=…@users.noreply.github.com ./deploy/hub-workspace.sh`.
   This creates the user, the folders, the worker's git identity and its file-based agy login
   setting, copies agy, and checks that the worker can see neither `.env` nor the hub's environment.
3. Log agy in once as the worker: `sudo -u ccworker -H bash -lc agy`. Open the URL and paste the code
   back. Check with `sudo -n -u ccworker -H bash -lc 'agy usage'`.
4. Add the device to `devices.json`:
   `{ "id": "workspace", "label": "작업 공간", "role": "hub", "runAs": "ccworker", "os": "linux", "agentProvider": "gemini" }`
   0.16.0: a device entry may carry its worker's character, for example
   `"character": { "kind": "acorn", "color": "natural" }` on `workspace` and
   `"character": { "kind": "cloud", "color": "natural" }` on `macbook-pro`
   (kinds `acorn`, `cloud`, `bean`; colors `natural`, `steel`, or the five assistant colors).
5. Restart the hub (`sudo systemctl restart cloud-claude-hub`) for the new `.env` value. 새 작업 then
   lists the repos the token may push to; the hub also refuses any other repo.

Commands (0.15.2): a workspace task may run any command, read and write any file it can reach and use
URLs; `git push`, `rm`, installs and the hub MCP are denied (agy says it could not and goes on). Every
action kind needs a rule: headless agy ends the whole turn on an action that matches none. A Mac task
keeps the narrow read-only-plus-commit list.

Limits:
- A task starts from what is on GitHub. Uncommitted work on a Mac is not there.
- No `node_modules` and no installs, so a task usually cannot run tests yet.
- One workspace task turn at a time (1 GB hub). The home chat still answers alongside it.
- The Mac keeps only the assistant's read-only looks (files, git state, processes).
- Known gaps (one user, accepted): all tasks share the `ccworker` user, so a task (or text injected into
  it) can change that user's `~/.profile`, `~/.local/bin` or other tasks' clones and so affect later
  tasks and the diff/branch an approval card shows; and it can read every repo mirrored in
  `/srv/cc-mirrors` and send it out (network egress is open). Fix if it matters: run agy and git from
  root-owned paths without a login shell, one user per task, and egress rules.
- Keep **Tailscale SSH off** on the hub and on devices it can reach: a task's commands run on the hub's
  tailnet identity, which Tailscale SSH would accept regardless of the local user. Checked off on every
  node on 2026-12-03; plain ssh needs a key `ccworker` cannot read.

## Removed in 0.12.0: Projects brief runner

The Projects tab and `hub/src/brief.js` are gone. On the hub, delete the 2-hourly cron line that
ran it (`crontab -e`, the `cc-brief.lock` line) and, if you like, `data/briefs/`, `brief.log`,
`projects.json` and `~/.gemini/config/agents/cloud-claude-brief.md`.

## 0.17.0: stocks on Toss

- The stocks tab reads the Toss Securities Open API from the hub (`hub/src/toss.js`).
  - It reads only: prices, candles, stocks, exchange rate, holdings, accounts, market calendar.
  - Order paths are not in the client, and any other path throws before a request is made.
- Set `TOSSINVEST_CLIENT_ID`, `TOSSINVEST_CLIENT_SECRET` and `TOSSINVEST_ACCOUNT` in the hub `.env`.
  - These are the same values the briefing runner uses.
  - The hub's public IP must be on Toss's allowed-IP list.
- "AI에게 묻기" runs agy as the workspace user in `CC_ASK_ROOT` (default `/home/ccworker/ask`).
  - It is allowed web search and page reads only.
  - It takes the workspace's one-agy-at-a-time slot.
