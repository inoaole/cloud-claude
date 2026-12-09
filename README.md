<div align="center">

<img src="frontend/public/icons/icon.svg" width="88" alt="cloud-claude icon">

# cloud-claude

**A personal AI agent that lives on my phone.**<br>
It knows my day from my own machines, works on my code while I'm away,<br>
and asks me before anything leaves.

[![CI](https://github.com/inoaole/cloud-claude/actions/workflows/ci.yml/badge.svg)](https://github.com/inoaole/cloud-claude/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-0.19.0-0066cc)
![tests](https://img.shields.io/badge/tests-848%20passing-2ea44f)
![self-hosted](https://img.shields.io/badge/self--hosted-tailnet%20only-555)

<img src="docs/assets/app-0.19.png" width="100%" alt="cloud-claude on iPhone: the assistant, the code tab and a running task">

</div>

---

I'm a developer with four machines, two coding agents and not enough hours. My day already
leaves evidence everywhere — commits, agent sessions, terminals — so instead of journaling or
SSH-ing in from a café, I built one app that collects it, answers questions about it, and takes
work off my hands. It runs on my own hardware, inside my private network, for exactly one user.

## What it does

<table>
<tr>
<td width="33%" valign="top">

**Ask about my day**

"What did I do today?" The assistant answers from the hub's own data — commits, agent
sessions, device state — through MCP tools, and shows the source under every answer.
Once a morning it sends a short note, only if something changed.

</td>
<td width="33%" valign="top">

**Hand off coding work**

Pick a repo, describe the task, close the app. A worker clones it into an isolated
workspace, edits, tests and commits. A push notification says when it's done.
Messages never get "busy": they queue and run in order.

</td>
<td width="33%" valign="top">

**Approve what leaves**

Nothing reaches GitHub on its own. When a task has commits, an approval card appears
with the diff stats. Allow, and the hub pushes exactly that commit. Deny, and nothing
happens.

</td>
</tr>
</table>

Also on the phone: every **machine** as a chat, a shell or a full tmux terminal; a
**stocks** tab that reads my brokerage account and lets me ask the AI about one ticker with
sources; and a **verdicts** screen inside the stocks tab where I blind-check claims my research bot makes — I judge
the claim against its source first, and only then see what the AI verifier said.

## How it works

```mermaid
flowchart LR
  phone["iPhone PWA"] -- "HTTPS · WSS<br/>tailnet only" --> hub

  subgraph hub["Hub · one Node 20 process · SQLite"]
    timeline[("timeline")]
    tools["MCP tools ×10"]
    queue["agent queue"]
    approvals["approvals"]
  end

  collector["collector on each Mac<br/>launchd · every 3 min"] -- "/ingest<br/>per-device token" --> timeline
  tools -- "ssh · fixed scripts" --> macs["my machines"]
  queue -- "sudo -u ccworker<br/>no git credentials" --> worker["task clone"]
  approvals -- "push the approved sha" --> github[("GitHub")]
```

- **Collector.** Not a daemon: launchd starts a fresh process every 3 minutes that diffs git
  repos against a watermark, notes running `claude` / `codex` / `tmux` sessions, posts to the
  hub and exits. Events have deterministic ids and wait in an on-disk outbox when the hub is
  down, so retries dedupe instead of duplicating.
- **Assistant.** The home chat runs an agent (Gemini through the Antigravity CLI) that reads the hub through a small JSON-RPC MCP endpoint: `timeline`, `devices`, `tasks`,
  `stocks`, plus `device_ls` / `read` / `git` / `processes` / `find` on my machines.
- **Worker.** Coding tasks run on the hub in a per-task clone owned by `ccworker`, a Linux user
  with no tokens. Sessions survive the app closing and the hub restarting: each turn lives in
  its own tmux session and the hub resumes reading its log where it left off.
- **Hub.** One Node process under systemd on a 1 GB box. Every model call takes one shared
  lock, so the assistant, tasks and the morning briefing never run two LLMs at once.

## Design decisions

| Decision | Why |
|---|---|
| **Block only what can't be undone.** Agents may run commands, read and write files and browse; `rm`, `git push` and package installs are denied. | Per-tool allowlists turned every task into a permission negotiation. The line that matters is reversibility. |
| **The worker can't push, even if it tries.** It runs as a separate OS user with git credentials stripped; the hub fetches the pinned commit from the task clone and pushes it from its own mirror. No force push. | A prompt-injected agent with a token is a supply-chain incident. Without one it's a bad commit I can decline. |
| **Device lookups refuse credential paths** — checked on the path as typed *and* after resolving symlinks, case-insensitively. | A symlink in an allowed folder must not lead to `~/.ssh`. |
| **A broken sensor never looks like a quiet day.** Today shows `no data — offline` or `sensor issue` instead of an empty day; activity times are always `~` estimates. | An empty answer read as "nothing happened" is the most dangerous kind of wrong. |
| **Queue, never refuse.** A message sent while the workspace is busy waits in the conversation and starts on its own, even across hub restarts. | "Busy, try again" on a phone means the thought is lost. |
| **Tailnet only.** Served with `tailscale serve`, never Funnel. PIN session for the phone, per-device bearer tokens that can only post that device's events, single-use tokens for every WebSocket. | The repo is public. The system is not. |

## Stack

| Part | Choice |
|---|---|
| **Hub** | Node 20 · express · ws · node-pty · better-sqlite3 (WAL) · web-push · systemd |
| **App** | React 18 · TypeScript · Vite PWA · CSS Modules · xterm.js — no UI framework |
| **Collector** | plain Node · launchd `StartInterval` |
| **Agents** | Antigravity CLI (Gemini) · Claude Code, over `stream-json` |
| **Network** | Tailscale |

```
hub/        auth, relays, ingest, MCP tools, agent queue, approvals
frontend/   the PWA
collector/  git scan · session scan · heartbeat · outbox
shared/     one event schema, imported by both sides
deploy/     systemd unit, launchd plist, setup notes
```

Tests need no infrastructure: `npm test` in `hub/`, `collector/` and `frontend/`,
`node --test` in `shared/`. CI runs all four plus the production build on every PR.
Setup: [`deploy/README.md`](deploy/README.md) · [`collector/README.md`](collector/README.md).

## Status

**v0.19.0** · 848 tests · 37 merged PRs since July 2026, built solo with coding agents.
Feature PRs get a full-branch review by a separate model before merge, and each PR
description records what changed and how it was checked.

Built for exactly one user. Fork the ideas, not the config.
