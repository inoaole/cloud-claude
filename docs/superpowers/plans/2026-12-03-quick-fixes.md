# 0.15.3: "맡기기" answers at once, and the keyboard keeps the screen in place — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- A new workspace task opens at once, and its chat shows the preparation steps.
- Opening the keyboard no longer scrolls the home or task screen out of view.

**Architecture:**
- `POST /sessions` for a workspace task does only the checks:
  - token, repo name, busy, push permission;
  - then it creates the session (`starting`, its `cwd` already chosen) and answers 201.
- A background step does the rest: sync, clone, set `baseSha`, first turn. It posts `note` events into the chat. A failure posts the reason, sets `error` and removes the clone.
- A workspace session is "not ready" while it has no `baseSha`. `workspaceBusy` treats a `starting` workspace session like a running one, so one task at a time still holds.
- In the front end, one hook pins a screen to the visual viewport (fixed; top = `offsetTop`; height = `height`). The home shell and the task screen use it. The chat stays at the bottom across a keyboard resize if it was there.

**Tech Stack:** Node 20 hub (`node --test`), React 18 + Vite + vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-feedback-round1-design.md`, section A.

## Global Constraints

- **Copy.** Korean, 해요체, no emoji. The texts are fixed:
  - `저장소를 받는 중이에요.`
  - `작업을 시작했어요.`
  - `저장소를 받지 못했어요: <git output, first line>`
  - `작업 폴더를 만들지 못했어요.`
  - `작업을 시작하지 못했어요.`
- **Unchanged rules.**
  - The worker stays without a token.
  - One workspace turn at a time.
  - Only pushable repos are allowed (`canPush`).
  - The clone lives only under `workRoot`.
- **No shallow or shared clone** (the spec measured it: no gain).
- **Version:** `0.15.3` (`VERSION`, `hub/package.json`, `hub/package-lock.json`).
- **Gate:** `cd hub && npm test` and `cd frontend && npm test && npm run build`.

## Review Focus

1. **Two "맡기기" requests at once.**
   - Expected: one 201 and one 409 `busy`.
   - How: the busy re-check and `store.create` run with no `await` between them.
   - Verified live in Task 4.
2. **The task is deleted while it is being prepared.**
   - Expected: no clone is left and no turn starts.
   - How: the server's `start` and `fail` see the session gone. They remove the dir and do nothing else.
   - Verified live in Task 4.
3. **The hub restarts mid-preparation.**
   - Expected: the session ends `error`. It does not stay `starting` and block the workspace forever.
   - How: a startup line handles it.
   - Verified live in Task 4 by restarting during a clone.
4. **A message is typed into the chat during preparation.**
   - Expected: it is refused (`busy`), and no turn runs in a half-made folder.
   - Tested in Task 1 (`workspaceBusy` not-ready rule).
5. **iOS keyboard.** jsdom cannot show it. The user checks it on the iPhone (Task 4), on two screens: home and a task chat.

---

### Task 1: Hub — answer at once, prepare in the background

**Files:**
- Modify: `hub/src/workspace.js` (`workspaceBusy`; add `prepareTask`, `PREP_TEXT`)
- Modify: `hub/src/server.js` (`createWorkspaceTask`; `busy` wiring; startup loop)
- Test: `hub/src/workspace.test.js`

**Interfaces:**
- Produces:
  - `workspaceBusy(sessions, session): boolean`. `sessions` is any session list.
    - true when `session` is a workspace task with an id and no `baseSha` (it is not ready);
    - true when another workspace session (`repo` set, a different id) has status `running` or `starting`;
    - false otherwise.
  - `PREP_TEXT`: `{ fetching, started, syncFailed: (line) => string, cloneFailed, startFailed }`, holding the Global Constraints copy.
  - `prepareTask({ sync, clone, start, note, fail }): Promise<void>`. In order:
    1. `note(PREP_TEXT.fetching)`.
    2. `await sync()` returns `{ok, output}`. If not ok: `fail(PREP_TEXT.syncFailed(first non-empty line of output))`.
    3. `await clone()` returns a 40-hex sha or null. If null: `fail(PREP_TEXT.cloneFailed)`.
    4. `note(PREP_TEXT.started)`.
    5. `await start(sha)` returns a boolean. If false: `fail(PREP_TEXT.startFailed)`.
    6. A throw anywhere: `fail(PREP_TEXT.cloneFailed)`.
    7. Stop at the first `fail`.
  - Chat event `{ type: 'note', text, at }`, posted with `worker.post`.

- [ ] **Step 1: Write the failing tests** (in `workspace.test.js`)

```js
test('workspaceBusy: a starting workspace task holds the workspace; a not-ready task refuses its own turns', () => {
  const all = [
    { id: 'a', repo: 'o/r', status: 'starting', baseSha: null },
    { id: 'h', repo: null, status: 'running' },
    { id: 'e', repo: 'o/x', status: 'error', baseSha: null },
  ];
  assert.equal(workspaceBusy(all, { id: null, repo: 'o/x' }), true);            // a new task waits for 'a'
  assert.equal(workspaceBusy(all, { id: 'a', repo: 'o/r', baseSha: null }), true); // 'a' itself is not ready
  assert.equal(workspaceBusy(all.slice(1), { id: null, repo: 'o/x' }), false);   // error and home do not hold it
  assert.equal(workspaceBusy(all.slice(1), { id: 'b', repo: 'o/r', baseSha: 'f'.repeat(40) }), false);
});
test('prepareTask: notes, then start with the cloned sha', async () => { /* calls = ['note:저장소를 받는 중이에요.', 'note:작업을 시작했어요.', 'start:<sha>'], no fail */ });
test('prepareTask: a failed sync ends with the first git line and never clones', async () => { /* output '\nfatal: Authentication failed\nmore' → fail('저장소를 받지 못했어요: fatal: Authentication failed'), clone not called */ });
test('prepareTask: no sha, a refused start and a throw each end with their text', async () => { /* cloneFailed; startFailed; sync throws → cloneFailed; fail called exactly once each */ });
```

- Update the existing `Final: workspaceBusy` test fixtures:
  - give running sessions `status: 'running'`;
  - give the ready task `'a'` a `baseSha`.
- Keep its assertions.

- [ ] **Step 2: Watch them fail**

Run: `cd hub && node --test src/workspace.test.js`

Expected: FAIL. `prepareTask` is not exported, and `workspaceBusy` ignores `starting` and readiness.

- [ ] **Step 3: Implement in `workspace.js`**, then wire `server.js`:
  - **`busy`:** `(s) => isHome(s) ? morning.running() : workspaceBusy(store.list(), s)`.
  - **`createWorkspaceTask` checks** (in order):
    1. token, `repoOk`, text;
    2. `workspaceBusy(store.list(), {id:null, repo})` → 409;
    3. `canPush` → 403.
  - **Create the session:**
    1. Re-check `workspaceBusy(store.list(), …)` → 409, with no `await` before `store.create`.
    2. Pick `dir`.
    3. `store.create({…, cwd: dir, baseSha: null, repo})`, then `audit('task_create', …)` and answer 201.
    4. Do not await `prepareTask`; end it with `.catch(() => {})`.
  - **Wiring:**
    - `sync`: `syncMirror(...)`. On failure it also calls `audit('workspace_sync_failed', {repo})`.
    - `clone`: `runOnDevice(cloneCommand(...), '', 120_000)`. It returns the last stdout line if it is 40-hex, otherwise null.
    - `note(text)`: if the session exists, `worker.post(id, {type:'note', text, at: Date.now()})`.
    - `start(sha)`:
      - session gone → rm the dir and return true;
      - otherwise `store.update(id, {baseSha: sha})` and return `worker.send(device, id, text)`.
    - `fail(text)`: rm the dir. If the session exists: `note(text)`, then `store.setStatus(id, 'error')`.
    - rm: `runOnDevice(deviceCommand(device, \`rm -rf ${sq(dir)}\`))`, the same as today.
  - **Startup loop:** a session with `repo && !baseSha && status === 'starting'` gets `setStatus(id, 'error')` (Review Focus 3).
  - Update the comment above `createWorkspaceTask` to "answers after the checks; the mirror, the clone and the first turn follow in the background".

- [ ] **Step 4: Run the gate**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

Message: `fix(hub): a workspace task answers after the checks and prepares in the background, with progress in its chat`

---

### Task 2: Front end — show the notes, and stop the double tap

**Files:**
- Modify: `frontend/src/screens/AgentChat.tsx`:
  - `note` in the live `switch` and in `HYDRATE`;
  - both dispatch the existing `MORNING` action (`{ text, at }`).
- Modify: `frontend/src/screens/NewTask.tsx`:
  - a `useRef(false)` guard at the top of `submit`, set before the request and cleared on failure;
  - drop the `sync_failed` branch of `whyNot`, since the POST no longer returns it.
- Test: `frontend/src/screens/AgentChat.test.tsx`, `frontend/src/screens/NewTask.test.tsx` (the `sync_failed` test goes).

**Interfaces:**
- Consumes: the `{type:'note', text, at}` event from Task 1.

- [ ] **Step 1: Write the failing tests**
  - **AgentChat:** a `history` with `[{type:'note', text:'저장소를 받는 중이에요.', at:1}]`, then a live `note` with `작업을 시작했어요.`. Both texts are on screen.
  - **NewTask:** with a project picked and text typed, `act(() => { btn.click(); btn.click(); })` (native clicks, both before a re-render). `createTask` is called once.

- [ ] **Step 2: Watch them fail**

Run: `cd frontend && npx vitest run src/screens/AgentChat.test.tsx src/screens/NewTask.test.tsx`

Expected: FAIL. The note text is missing, and `createTask` is called twice.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the gate**

Run: `cd frontend && npm test && npm run build`

Expected: all pass, and the build is clean.

- [ ] **Step 5: Commit**

Message: `fix(app): a new task's chat shows its preparation, and a double tap sends once`

---

### Task 3: Front end — pin to the visual viewport

**Files:**
- Create: `frontend/src/lib/viewport.ts`
- Modify:
  - `frontend/src/components/AppShell.tsx` and `.module.css`: `fill` uses the hook; `.fill` becomes `position: fixed; left: 0; right: 0; top: var(--vvt, 0px); height: var(--vvh, 100dvh)`.
  - `frontend/src/screens/DeviceConsole.tsx`: its effect is replaced by the hook.
  - `frontend/src/screens/DeviceConsole.module.css`: `inset: 0` becomes `left: 0; right: 0; top: var(--vvt, 0px)`.
  - `frontend/src/screens/AgentChat.tsx`: stay at the bottom.
- Test: `frontend/src/lib/viewport.test.tsx`, `frontend/src/screens/AgentChat.test.tsx`

**Interfaces:**
- Produces:
  - `usePinToVisualViewport(ref: RefObject<HTMLElement>, enabled = true): void`.
    - It sets `--vvh` = `${vv.height}px` and `--vvt` = `${vv.offsetTop}px` on `ref.current`.
    - It runs on mount and on `visualViewport` `resize` and `scroll`.
    - It does nothing without `visualViewport` or when `enabled` is false.
    - It removes its listeners on unmount.
  - AgentChat:
    - The list's `onScroll` keeps `atBottomRef` = `scrollHeight - scrollTop - clientHeight < 40`.
    - On `visualViewport` `resize`, if `atBottomRef` is true, it scrolls the list to `scrollHeight`.

- [ ] **Step 1: Write the failing tests**
  - **viewport:**
    - Stub `window.visualViewport` with an `EventTarget` that has `height: 800, offsetTop: 0`.
    - Render a component with the hook. Set `height = 450, offsetTop = 120` and dispatch `resize`.
    - The element's style has `--vvh: 450px` and `--vvt: 120px`.
    - After unmount, a further `scroll` changes nothing.
  - **AgentChat:**
    - Set the list's `scrollHeight = 1000`, `clientHeight = 300`, `scrollTop = 700` and fire `scroll`.
    - A vv `resize` makes the list call `scrollTo` with `{ top: 1000 }`.
    - With `scrollTop = 100`, it makes no call.

- [ ] **Step 2: Watch them fail**

Run: `cd frontend && npx vitest run src/lib/viewport.test.tsx src/screens/AgentChat.test.tsx`

Expected: FAIL. The module is missing, and no `scrollTo` happens on resize.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the gate**

Run: `cd frontend && npm test && npm run build`

Expected: all pass.

- [ ] **Step 5: Commit**

Message: `fix(app): the home and task screens follow the visual viewport, so the keyboard no longer pushes them away`

---

### Task 4: Version, live check, PR

**Files:**
- Modify: `VERSION`, `hub/package.json`, `hub/package-lock.json` → `0.15.3`

- [ ] **Step 1: Run the gate, then commit**

Run: `cd hub && npm test`, then `cd frontend && npm test && npm run build`.

Expected: all pass.

- [ ] **Step 2: Final review** (a fresh reviewer on the whole branch, with the Review Focus above).

- [ ] **Step 3: PR as inoaole (Refs #34). The user merges.**

- [ ] **Step 4: After the merge, deploy and check live on the hub**
  - **Timing:** `POST /sessions` for golf-ai answers in about 1 s, not 5–11 s. Measure with `curl -w '%{time_total}'` from the hub, with the auth cookie.
  - **Double POST:** two POSTs at once give 201 and 409.
  - **Notes:** the chat history holds both notes, then the user turn.
  - **Delete mid-prep:** deleting during preparation leaves no `/home/ccworker/work/golf-ai-*` dir.
  - **Restart:** restarting the hub during a clone leaves that session `error`.
  - **Cleanup:** remove the test tasks.
- [ ] **Step 5: The user checks on the iPhone**
  - "맡기기" opens the chat at once.
  - Tapping the composer on home, and in a task chat, keeps the header and the last message in view.
