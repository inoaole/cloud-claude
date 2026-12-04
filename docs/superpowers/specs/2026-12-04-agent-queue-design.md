# 에이전트가 차례대로 (0.18.0) — design

Issue: #46 · Mockup (approved 2026-12-04): `2026-12-04-agent-queue-mockup.html`

## Intent

Running an agent must feel natural. Today the hub refuses work when its one workspace slot is taken, and
the app says so in three places ("…끝나면 다시 물어봐 주세요", "이미 하고 있는 일이 있어요…", "…다시 맡겨
주세요"). The owner wants that situation never to happen, and wants to see at a glance which agent is
doing what. A removed `+` still shows on the iPhone because the PWA only checks for a new version on a
cold start.

## Goals

- Nothing the owner sends is refused for being busy. It is kept, shown, and started on its own when its
  turn comes (first come, first served).
- A follow-up typed while an answer is being written is kept and sent when that answer ends.
- A "지금 하는 일" bar above the tab pill on every tab screen, and a sheet listing what runs, what waits,
  and what finished in the last 30 minutes. Each row opens its work. Home's doing line opens the same sheet.
- The app picks up a new version when it comes back to the foreground.

## Non-goals

- More than one agy at a time on the workspace (1 GB hub; ~272 MB per ask). Unchanged.
- Reordering the queue, ETAs, a push when a queued ask finishes (stock asks stay push-free).
- A new session status: "waiting" is derived (`pending` set, not running).

## Anti-goals

- A message silently lost (across a hub restart, a delete, a socket drop).
- Any refusal wording left in the app.
- Two workspace agys running at once.

## Approaches

1. **Queue on the hub (picked).** The session keeps its pending text in the DB; the worker starts the
   oldest pending session whose slot is free whenever a turn ends. Survives restarts, one place for all
   three entry points.
2. Queue in the app (retry until accepted). Lost when the app closes; three copies of the logic. Rejected.
3. Allow two at once. Swap on a 1 GB hub slows every agent; the owner asked not to run several. Rejected.

## Design

### Hub

- `agent_sessions` gains `pending TEXT`, `pending_at INTEGER`, `turn_ended_at INTEGER`
  (`pending`, `pendingAt`, `turnEndedAt` in the store).
- `workspaceBusy` counts only `running` sessions (a `starting` task no longer holds the slot: nothing is
  refused at creation any more, and two preparing tasks must not wait on each other). A task still
  without its clone (`repo`, no `baseSha`) still cannot take a turn.
- Worker:
  - `sendTurn(device, id, text)` never refuses: it appends `text` to the session's `pending` (joined with
    a blank line; `pendingAt` set only when it was empty), then `drain()`, then broadcasts `history` to
    that session.
  - `drain(devices?)`: sessions with `pending`, oldest `pendingAt` first; each one not `running`, not
    `busy(s)`, whose device is known, has `pending` cleared and its turn started with the pending text.
    Synchronous up to the status flip, so the next one in the same pass sees the slot taken. Called after
    every enqueue, `endTurn`, `stop`, `remove`, `cancel`, and by the server at startup (with the device
    list) and after the morning call.
  - The worker remembers each device it is handed (`attach`, `send`, `resume`, `drain(devices)`).
  - `history` carries `pending: string | null`. Socket `{type:'cancel'}` clears `pending`.
    The `{type:'status', state:'busy'}` reply is gone.
  - `endTurn` records `turnEndedAt`.
- `beginAsk` has no busy check; it continues or creates the ask and sends (always accepted).
  `POST /api/stocks/:symbol/ask` and task creation never answer 409 busy.
- `GET /api/now` → `{ jobs }`, from a pure `nowJobs({ sessions, devices, homeId, now })` (`hub/src/now.js`):
  `{ id, title, kind: 'home'|'stock'|'task'|'agent', deviceId, deviceName, character, state:
  'running'|'waiting'|'done', since, ok }`. Running first, then waiting by `pendingAt`, then done (newest
  first, `turnEndedAt` within 30 min).

### App

- `NowBar` (in `AppShell`'s dock above the tab pill, not on home): hidden when nothing runs or waits.
  Big avatar = the running job's character with a live dot; small overlapped avatar = the next waiting
  one. Line 1: running title + "하는 중"; line 2: who · N분째 · 다음 차례 <title>. Tap → `NowSheet`.
- `NowSheet` (existing `Sheet`): rows grouped as in the mockup; tap → home `/`, task
  `/machines/:device?session=:id`, ask `/stocks/:symbol/ask`.
- Characters: home and stock asks are the assistant (sprout, owner's color, name from `useMe`); tasks use
  their device's character (`DEFAULT_WORKER` when none).
- `AgentChat`: `history.pending` shows as an outlined bubble. While a turn runs: tag "이 답이 끝나면 이어서
  물어볼게요". While not running: a wait card naming the running job on the same device ("도토리가
  golf-ai를 하고 있어요 · 끝나면 바로 시작해요"), with 취소. The composer sends while busy when there is
  text (stop when empty). No `BUSY_TEXT`.
- `AskScreen`: no `BUSY`; opened without a question it shows the stock's existing ask (same title, not
  `error`), so the sheet's link lands in the conversation.
- `NewTask`: no busy wording.
- PWA: on `visibilitychange` → visible, `registration.update()`; on `controllerchange` (only if the page
  already had a controller) reload once.

## Left to the builder

Exact CSS within the Companion tokens and the mockup; polling interval for `/api/now` (≈15 s while
visible, plus on visibility); test names.
