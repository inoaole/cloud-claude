# 에이전트가 차례대로 (0.18.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nothing is refused for being busy: the hub keeps what was sent and starts it when the slot frees. The app shows a "지금 하는 일" bar and sheet, and picks up new versions when it comes back to the foreground.

**Architecture:** The pending text lives on the session row (`pending`, `pending_at`). `worker.drain()` starts the oldest pending session whose slot is free whenever anything changes. A pure `nowJobs()` feeds `GET /api/now`, which `NowBar`/`NowSheet` poll. `AgentChat` renders `history.pending`.

**Tech Stack:** Node 20 + Express + better-sqlite3 (`node --test`); React 18 + Vite + CSS Modules + vitest; vite-plugin-pwa.

**Spec:** `docs/superpowers/specs/2026-12-04-agent-queue-design.md` (mockup `2026-12-04-agent-queue-mockup.html`) · Issue #46

## Global Constraints

- Workflow: branch `feat/agent-queue` off `main`. Commits and the PR say `Refs #46` (the PR says `Closes #46`). Before push run `gh auth switch --user inoaole`; afterwards switch back to jong0917.
- Tests: all four packages must pass: `hub`, `collector`, `frontend`, `shared`.
- `hub/package.json` version is 0.18.0. Add a stage row to `docs/WORKFLOW.md`.
- No emoji. Korean 해요체 copy. Companion tokens only (DESIGN.md Companion section); at most one action blue.
- Exact copy:
  - Bar: `<title> 하는 중` / `<who> · N분째 · 다음 차례 <title>`.
  - Sheet: title `지금 하는 일`, subtitle `작업 공간은 한 번에 하나씩, 끝나면 다음 일을 바로 시작해요`.
  - Sheet groups: `기기`, `방금 끝남`.
  - States: `하는 중`, `다음 차례`, `끝남`.
  - Follow-up tag: `이 답이 끝나면 이어서 물어볼게요`.
  - Wait card: `<who>가 <title>를 하고 있어요` (no-job fallback `앞 일이 끝나면 바로 시작해요`), then `끝나면 바로 시작해요. 다시 보내지 않아도 돼요.` and the button `취소`.
- No refusal copy may remain. These strings must all be gone:
  - `작업 공간에서 다른 일을 하고 있어요`
  - `이미 하고 있는 일이 있어요`
  - `작업 공간에서 다른 작업이 돌고 있어요`
- Only one workspace agy may run at a time. Never print secrets. `git add` paths one by one.

## Review Focus

1. Hub restart with a pending session: `drain(devices)` at startup must start it even though the worker never saw that device (Task 2 test).
2. Deleting a session that is waiting: it must not start later, and the next waiting one must move up (Task 2 test).
3. Two workspace sessions waiting when the running one ends: only the oldest starts (Task 2 test).
4. The app's optimistic turn when the hub queues instead: the `history` with `pending` replaces it, with no ghost "running" turn (Task 5 test).
5. A waiting session whose device is gone or disabled stays waiting without throwing, and sessions behind it on known devices still start (Task 2 test).

---

### Task 1: Session fields and a slot held only by running work

**Files:**
- Modify: `hub/src/db.js` (addColumn block, ~line 90)
- Modify: `hub/src/sessions.js` (`UPDATABLE`, `toSession`)
- Modify: `hub/src/workspace.js` (`workspaceBusy`)
- Test: `hub/src/sessions.test.js`, `hub/src/workspace.test.js`

**Interfaces:**
- Produces: the session gains `pending: string|null`, `pendingAt: number|null` and `turnEndedAt: number|null`, all updatable through `store.update`. `workspaceBusy(sessions, session)` counts only `status === 'running'`.

- [ ] **Step 1: Failing tests**
  - `sessions.test.js` › `pending, pendingAt and turnEndedAt round-trip and start null`: create → all three are `null`. Then `update(id, { pending: 'a', pendingAt: 5, turnEndedAt: 9 })` → `get` returns them.
  - `workspace.test.js` › `a starting session no longer holds the workspace; a running one does`:
    - `workspaceBusy([{ id: 'a', kind: 'stock', status: 'starting' }], { id: null, kind: 'stock' })` is `false`.
    - The same with `status: 'running'` is `true`.
    - `workspaceBusy([], { id: 'x', repo: 'o/r', baseSha: null })` is still `true`.
  - Update any existing workspace test that asserts `starting` holds the slot. That rule is now reversed by spec.
- [ ] **Step 2: Run them and watch them fail.** Run `cd hub && node --test src/sessions.test.js src/workspace.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `addColumn` for `pending TEXT`, `pending_at INTEGER` and `turn_ended_at INTEGER`.
  - Map the three new fields in `UPDATABLE` and `toSession`.
  - In `workspaceBusy`, drop `|| s.status === 'starting'` and update its comment.
- [ ] **Step 4: Run and watch them pass.** Run `cd hub && npm test`. Expected: all pass.
- [ ] **Step 5: Commit.** `git add hub/src/db.js hub/src/sessions.js hub/src/workspace.js hub/src/sessions.test.js hub/src/workspace.test.js`, then `git commit -m "feat(hub): sessions keep pending text; only running work holds the workspace (Refs #46)"`.

### Task 2: The worker queues instead of refusing

**Files:**
- Modify: `hub/src/worker.js` (`sendTurn`, `endTurn`, `stop`, `remove`, `attach` message handler, returned API)
- Test: `hub/src/worker.test.js`

**Interfaces:**
- Consumes: Task 1 fields.
- Produces:
  - `worker.send(device, id, text) → boolean`: `false` only when the session does not exist.
  - `worker.drain(devices?: Device[]) → void`.
  - `history` messages are `{ type: 'history', events, running, pending }`.
  - A socket `{ type: 'cancel' }` clears `pending`.
  - `endTurn` sets `turnEndedAt`.

- [ ] **Step 1: Failing tests.** Rewrite the three old tests that expect a refusal (`a second message while a turn runs is refused…`, `busy(session) refuses…`, `send starts a turn without a socket; refuses while running or busy`) and add new ones:
  - `a second message while a turn runs is kept as pending and sent when the turn ends`:
    - While running, say `again`. Then `h.runs.length === 1`, `store.get(id).pending === 'again'`, and the last message sent is `history` with `pending: 'again', running: true`.
    - End the turn by feeding `result('ok')` to the tail and flushing. Then `h.runs.length === 2`, `h.runs[1].stdin === wrapUserMessage('again', 'gemini')`, and `pending === null`.
  - `two messages while running join with a blank line`: the pending text is `'a\n\nb'`, and `pendingAt` keeps the first time.
  - `busy(session) keeps the message; drain starts it once free`: start a harness with `let free = false; busy: () => !free`. Then `send` returns `true`, nothing runs, and `pending === 'go'`. Set `free = true` and call `worker.drain()`; then `h.runs.length === 1`.
  - `drain starts only the oldest waiting workspace session when the slot frees` (Review Focus 3):
    - Use `busy` = "another session in `store.running()` with the same deviceId".
    - Make three sessions: A running, then B and C sent while A runs.
    - End A. Then only B runs, and C is still pending.
  - `cancel clears pending; nothing starts` (socket `{type:'cancel'}`): `pending` becomes `null`, and `history` is broadcast with `pending: null`.
  - `remove of a waiting session drops it and the next one moves up` (Review Focus 2).
  - `drain(devices) starts a pending session the worker never saw` (Review Focus 1):
    - Write `pending`/`pendingAt` straight into the store for a session on device `'hub'`. Use a fresh worker that was never handed that device.
    - Call `worker.drain([device])`. Then it runs.
  - `a waiting session on an unknown device stays waiting; the next one on a known device starts` (Review Focus 5).
  - `endTurn records turnEndedAt` (FakeClock value).
  - Existing `Final: a turn the hub starts … shows in an already open chat`: expected history now has `pending: null`.
- [ ] **Step 2: Run and watch them fail.** Run `cd hub && node --test src/worker.test.js`. Expected: the new and rewritten tests FAIL.
- [ ] **Step 3: Implement.**
  - Keep a `devices = new Map()` keyed by device id, filled by `attach`, `send`, `resume` and `drain(list)`.
  - `sendTurn` becomes:
    - Enqueue: `pending = pending ? pending + '\n\n' + text : text`, and set `pendingAt = now()` only when `pending` was empty.
    - Then `drain()`, then broadcast `history` to that session.
  - `drain(list = [])`:
    - Seed `devices` from `list`.
    - Walk `store.list()` filtered to `pending != null`, sorted by `pendingAt`.
    - For each session where `status !== 'running'`, `!busy(s)` and a known device: set `update(id, { pending: null, pendingAt: null })`, call `startTurn(device, id, text)`, and broadcast `history` with `running: true`.
    - `startTurn` flips the status before its first `await`, so the next session in the same pass sees the slot taken. Keep it that way.
  - Call `drain()` at the end of `endTurn` (after the idle update), and in `remove` after stop.
  - Every `history` send includes `pending: store.get(id)?.pending ?? null`.
  - Delete the `{type:'status', state:'busy'}` reply.
- [ ] **Step 4: Run and watch them pass.** Run `cd hub && npm test`. Expected: all pass.
- [ ] **Step 5: Commit.** `git add hub/src/worker.js hub/src/worker.test.js`, then `git commit -m "feat(hub): the worker keeps what was sent and starts it when the slot frees (Refs #46)"`.

### Task 3: No 409s, drain at startup and after the morning call, `GET /api/now`

**Files:**
- Create: `hub/src/now.js`, `hub/src/now.test.js`
- Modify: `hub/src/stock-ask.js` (`beginAsk`), `hub/src/stock-ask.test.js`
- Modify: `hub/src/server.js`:
  - `createWorkspaceTask`: remove both `workspaceBusy` 409 checks.
  - Ask route: remove the 409.
  - Morning: wrap `runGemini` so `.finally(() => worker.drain())` runs.
  - Startup block: after `resume`, call `worker.drain(devices)`.
  - New route `GET /api/now` (requireAuth).
- Modify: `hub/package.json` (version `0.18.0`)

**Interfaces:**
- Consumes: `worker.drain(devices)` from Task 2.
- Produces:
  - `nowJobs({ sessions, devices, homeId, now }) → Job[]`.
  - `Job = { id, title, kind: 'home'|'stock'|'task'|'agent', deviceId, deviceName, character: {kind,color}|null, state: 'running'|'waiting'|'done', since: number, ok: boolean|null }`.
  - `GET /api/now → { jobs: Job[] }`.
  - `beginAsk(...) → { session, cleanup? }` (it no longer returns `busy`).

- [ ] **Step 1: Failing tests.**
  - `now.test.js` › `running first, then waiting oldest first, then done within 30 min newest first`:
    - Sessions:
      - R: running, `turnStartedAt` 100
      - W1: idle, `pending` 'x', `pendingAt` 50
      - W2: `starting`, `pending` 'y', `pendingAt` 40
      - D: idle, `turnEndedAt = now - 10*60e3`, `lastResultOk` true
      - Old: idle, `turnEndedAt = now - 31*60e3`
    - Result:
      - ids are `['R', 'W2', 'W1', 'D']`
      - states are `['running', 'waiting', 'waiting', 'done']`
      - `since` comes from `turnStartedAt`, `pendingAt` and `turnEndedAt`; `D.ok === true`
  - `now.test.js` › `kind and who`:
    - `kind` values:
      - the session whose id is `homeId` → `'home'`
      - `kind: 'stock'` → `'stock'`
      - a session with a repo → `'task'`
      - otherwise `'agent'`
    - `deviceName` and `character` come from the matching device; `character` is `null` when the device has none.
  - `stock-ask.test.js`:
    - Replace `Final: two asks at once give one ask and one busy…` with `two asks at once give one ask; the second question waits on it`. With a fake `send` that always returns true, both calls return a `session`, and no `busy` key appears.
    - Keep the 6-hour reuse test.
- [ ] **Step 2: Run and watch them fail.** Run `cd hub && node --test src/now.test.js src/stock-ask.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `nowJobs` as specified.
  - In `beginAsk`, drop the `workspaceBusy` check and its import. On `!send(session)` (session vanished), return `{ cleanup }` for a created session.
  - Server edits as listed under **Files**. The route loads devices with `loadDevices(...).catch(() => [])`.
  - Bump the version.
- [ ] **Step 4: Run and watch them pass.** Run `cd hub && npm test`. Expected: all pass. Then confirm no `'busy'` 409 remains: `grep -n "error: 'busy'" hub/src/server.js` returns nothing.
- [ ] **Step 5: Commit.** `git add` each file, then `git commit -m "feat(hub): asks and tasks wait their turn; GET /api/now (Refs #46)"`.

### Task 4: 지금 하는 일 bar and sheet

**Files:**
- Modify: `frontend/src/lib/api.ts`. Add the `NowJob` type (the same shape as the hub's `Job`) and `getNow(): Promise<NowJob[]>`.
- Create: `frontend/src/components/NowBar.tsx` and `NowBar.module.css`. These hold `useNow()`, `NowBar` and `NowSheet`.
- Modify: `frontend/src/components/AppShell.tsx`. Render `<NowBar />` above `<TabBar />` when `!fill`.
- Modify: `frontend/src/screens/Home.tsx`. The doing line becomes a `button` that opens `NowSheet`.
- Test: `frontend/src/components/NowBar.test.tsx`, `frontend/src/screens/Home.test.tsx`

**Interfaces:**
- Consumes: `GET /api/now` (Task 3).
- Produces:
  - `useNow(): NowJob[]`. It polls every 15 s while the page is visible, and again on `visibilitychange` to visible.
  - `jobHref(job: NowJob): string`:
    - home → `/`
    - task or agent → `/machines/${deviceId}?session=${id}`
    - stock → `/stocks/${title without ' 묻기'}/ask`, or `/stocks/find/ask` for `종목 찾기`
  - `jobWho(job, me: { name }): string`. Home and stock jobs → `me.name`; others → the character's name from `{ acorn: '도토리', cloud: '구름', bean: '콩', sprout: me.name }` by `(job.character ?? DEFAULT_WORKER).kind`.
  - `<NowSheet jobs onClose />`.

- [ ] **Step 1: Failing tests** (mock `../lib/api`):
  - `renders nothing when no job runs or waits` (only `done` jobs).
  - `bar names the running job and the next one`:
    - Jobs: running task `golf-ai README 다듬기` on device `작업 공간` with an acorn character, `since` 3 min ago; waiting stock `NVDA 묻기`.
    - Expect `golf-ai README 다듬기 하는 중` and `도토리 · 3분째 · 다음 차례 NVDA 묻기`.
  - `tapping the bar opens 지금 하는 일 with 하는 중, 다음 차례 and 끝남 rows, each a link to its work`:
    - The waiting stock row's link is `/stocks/NVDA/ask`.
    - The task row's link is `/machines/hub?session=t1`.
  - `Home.test.tsx`: tapping the doing line opens `지금 하는 일`.
- [ ] **Step 2: Run and watch them fail.** Run `cd frontend && npx vitest run src/components/NowBar.test.tsx src/screens/Home.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** per the mockup's `.now`, `.sheet` and `.job` styles, on the Companion tokens.
  - Characters: home and stock jobs use `Character` with kind sprout and the `useMe().color`. Others use `job.character ?? DEFAULT_WORKER`.
  - Faces: `work` when running, `sleep` when waiting, `smile` when done.
  - The live dot respects `prefers-reduced-motion` (no pulse).
  - Group order: the workspace device's jobs first, then `기기` (other devices that are running), then `방금 끝남`.
- [ ] **Step 4: Run and watch them pass.** Run `cd frontend && npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit.** `git add` each file, then `git commit -m "feat(app): 지금 하는 일 bar above the tabs and its sheet (Refs #46)"`.

### Task 5: The chat shows what waits; follow-ups are kept

**Files:**
- Modify: `frontend/src/screens/AgentChat.tsx`:
  - Store `pending` from `history`.
  - Render the outlined bubble and either the tag or the wait card.
  - Send `{type:'cancel'}` from 취소.
  - When busy, `send` does not dispatch `START`.
  - Remove `BUSY_TEXT` and the `status: busy` branch.
- Modify: `frontend/src/screens/AgentChat.module.css`
- Modify: `frontend/src/components/Composer.tsx`. When `busy` and `value.trim()` is non-empty, show the send button; when busy and empty, show stop.
- Test: `frontend/src/screens/AgentChat.test.tsx`

**Interfaces:**
- Consumes: `history.pending` (Task 2), `useNow()` and `jobWho` (Task 4).
- Produces: nothing new for later tasks.

- [ ] **Step 1: Failing tests** (existing fake-WebSocket harness in `AgentChat.test.tsx`):
  - `a follow-up while answering is sent and shown as waiting under the answer`:
    - History arrives with `running: true`. Type `AMD도 같이 봐줘` and send.
    - The socket receives `{type:'user', text:'AMD도 같이 봐줘'}`.
    - The server replies with `history` (`running: true, pending: 'AMD도 같이 봐줘'`).
    - The text `이 답이 끝나면 이어서 물어볼게요` is shown, and no new running turn is added.
  - `queued behind another job: a wait card names it, 취소 sends cancel`:
    - Mock `getNow` with a running task on the same device (`golf-ai README 다듬기`, acorn, device name `작업 공간`).
    - History: `running: false, pending: '왜 떨어졌어?'`.
    - Expect the text `도토리가 golf-ai README 다듬기를 하고 있어요`.
    - Clicking `취소` sends `{type:'cancel'}`.
  - `the optimistic turn is replaced when the hub queues it instead` (Review Focus 4): send while idle, then the server replies `history` with `running: false, pending: 'go'`. Expect no element in the running state, and the outlined bubble `go`.
  - `no refusal wording anywhere`: a `status`/`busy` message from an old hub changes nothing on screen, and the text `이미 하고 있는 일이 있어요` is absent.
- [ ] **Step 2: Run and watch them fail.** Run `cd frontend && npx vitest run src/screens/AgentChat.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Particle choice: use a small `josa(word, '이/가' | '을/를')` helper. It looks at the final Hangul syllable's batchim (`(code - 0xAC00) % 28`); a non-Hangul last character takes `가`/`를`.
- [ ] **Step 4: Run and watch them pass.** Run `cd frontend && npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit.** `git add` each file, then `git commit -m "feat(app): chats keep what you send while busy and say what they wait on (Refs #46)"`.

### Task 6: Ask and new-task screens without busy wording

**Files:**
- Modify: `frontend/src/screens/AskScreen.tsx`:
  - Remove `BUSY`.
  - On mount without `location.state.text`, load the stock's existing ask.
- Modify: `frontend/src/lib/api.ts`:
  - `listAllSessions(kind?: 'stock')` → `/sessions?kind=stock` (the hub already filters by kind).
  - Update the `askStock` doc comment (no 409).
- Modify: `frontend/src/screens/NewTask.tsx`. Remove the `busy` line from `whyNot`.
- Test: `frontend/src/screens/AskScreen.test.tsx`, `frontend/src/screens/NewTask.test.tsx`

**Interfaces:**
- Consumes: `listAllSessions`.
- Produces: none.

- [ ] **Step 1: Failing tests**
  - `opening an ask with no question shows that stock's existing conversation`: mock `listAllSessions` to return `[{ id: 's1', title: 'NVDA 묻기', status: 'idle', kind: 'stock', … }]`. The chat mounts with `sessionId` `s1`.
  - `a 409 from an old hub is not shown as busy wording`: the text `작업 공간에서 다른 일을 하고 있어요` never appears. Show the generic failure copy already used for other errors.
  - `NewTask.test.tsx`: `작업 공간에서 다른 작업이 돌고 있어요` is gone, and a `busy` error falls back to the generic copy.
- [ ] **Step 2: Run and watch them fail.** Run `cd frontend && npx vitest run src/screens/AskScreen.test.tsx src/screens/NewTask.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Pick the newest session matching the title whose status is not `error`.
- [ ] **Step 4: Run and watch them pass.** Run `cd frontend && npx vitest run`. Expected: all pass. Then `grep -rn "다시 물어봐 주세요\|다시 말해 주세요\|다시 맡겨 주세요" frontend/src` returns nothing.
- [ ] **Step 5: Commit.** `git add` each file, then `git commit -m "feat(app): asks and new tasks never say busy; an ask opens its conversation (Refs #46)"`.

### Task 7: A new version is picked up when the app comes back

**Files:**
- Create: `frontend/src/lib/pwa.ts`, `frontend/src/lib/pwa.test.ts`
- Modify: `frontend/src/main.tsx` (call `watchForUpdates()`)

**Interfaces:**
- Produces: `watchForUpdates(nav = navigator, doc = document, reload = () => location.reload()): void`.

- [ ] **Step 1: Failing tests** (fake `serviceWorker` with `controller`, `getRegistration`, and `EventTarget`):
  - `coming back to the foreground asks the service worker for an update`: dispatch `visibilitychange` with `visibilityState` set to `visible`. Then `registration.update` is called once.
  - `a new worker taking control reloads once, only if one was already in control`:
    - With `controller` set, two `controllerchange` events cause exactly one reload.
    - With `controller: null` at start (first install), no reload.
  - `no serviceWorker → does nothing`.
- [ ] **Step 2: Run and watch them fail.** Run `cd frontend && npx vitest run src/lib/pwa.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and watch them pass.** Run `cd frontend && npx vitest run && npm run build`. Expected: all pass, and the build succeeds.
- [ ] **Step 5: Commit.** `git add` each file, then `git commit -m "fix(app): pick up a new version when the app comes back (Refs #46)"`.

### Task 8: Docs, all tests, deploy, PR

**Files:**
- Modify: `docs/WORKFLOW.md`. Add a stage row: 0.18.0, #46, 에이전트가 차례대로.
- Add: the spec, the mockup and this plan, if they are not committed yet.

- [ ] **Step 1: Run all four test packages.** Run `(cd hub && npm test) && (cd collector && npm test) && (cd frontend && npx vitest run) && (cd shared && npm test)`. Expected: all pass.
- [ ] **Step 2: Commit the docs.** `git add` each file, then `git commit -m "docs: 0.18.0 stage, spec, plan (Refs #46)"`.
- [ ] **Step 3: Final whole-branch review** (executing-plans § Final Review). Then fix any Critical or Important findings with TDD.
- [ ] **Step 4: Deploy and check live.**
  - Deploy with `SKIP_TESTS=1 ./deploy/deploy.sh`.
  - On the hub, through the PIN login script (never printed):
    - `GET /api/now` returns `{ jobs: [...] }`.
    - Two asks posted back to back both return 201. The second one appears as `waiting` in `/api/now`, then runs after the first ends.
    - Print shapes only.
- [ ] **Step 5: Open the PR.**
  - Push `feat/agent-queue` as inoaole.
  - Open the PR with `Closes #46` and a test summary.
  - Switch back to jong0917.
  - Hand the merge to the owner.
