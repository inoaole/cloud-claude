# 4단계: 코드 탭과 승인 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the code tab, hand a task to a project on a device, close the app, get a "올려도 될까요" push when the worker has commits to push, and have the hub push them only after the phone allows it.

**Architecture:**
- **The worker loses the means to push.** It keeps its tmux `agy` turn (stage 1). The command allow list grows to cover coding (commit, tests), and every turn runs with git credentials removed from its environment.
- **The hub checks after each turn.** When a task turn ends well, the hub runs one fixed git query on the device, records the diff stat, and opens an `approvals` row if the branch has commits the remote lacks.
- **The phone decides.** Allow makes the hub run a fixed `git push origin <sha>:refs/heads/<branch>` on that device. Deny closes the row.
- **Code tab.** It gets three sections, a new-task screen fed by a git-project search (`device_find`), and a terminal that opens in the task's folder.

**Tech Stack:** Node 20 hub (Express, better-sqlite3, `node --test`), React 18 + Vite frontend (vitest, CSS Modules), `agy` 1.5.22.

**Spec:** `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` §6 "4. 코드 탭과 승인", §7, §8 result 3. Mockup: `docs/superpowers/specs/2026-12-03-companion-mockup.html` (CODE, TASK DETAIL, home approval card). Issue #20 and its comment (`device_find`, #31's deferred minors).

## Decision: how the worker is kept from pushing (spec §6.4 leaves this to the plan)

§8 result 3 showed that deny rules only match a command's prefix. A rule on `git push` does not stop `git -C . push`. Any allowed command that runs project code (`npm test`) can also push. So this plan takes away the push itself, in three layers:

1. **Allow list.** Only listed commands run. `git push`, `rm`, and installs (`npm install`, `npm i`, `pip install`, `brew install`) are denied by explicit rule, so agy carries on and reports it could not (stage 3 finding: an explicit deny lets the turn continue).
2. **No credentials in the turn's environment.** Every turn starts with `WORKER_ENV`, defined in Task 2:
   - `credential.helper` is reset through `GIT_CONFIG_*`. All remotes here are HTTPS, so this takes away the keychain and gh helpers.
   - `GIT_SSH_COMMAND=false` stops ssh remotes.
   - `GIT_TERMINAL_PROMPT=0` stops prompts.
   - `SSH_AUTH_SOCK`, `GH_TOKEN` and `GITHUB_TOKEN` are unset.
   - With all of this, a rephrased `git push`, or a test script that pushes, fails to authenticate.
3. **The push the hub runs** is a fixed command, with the commit hash pinned at the moment the approval opened. Commits the worker adds later are not pushed.

**Ceiling (accepted, written in code as `ponytail:`):** code the worker writes and then runs can still push on purpose, by clearing the variables (`env -u`) or by calling `gh` with its keychain token. The full fix is a separate OS user for the worker, with its own agy login. That waits until it is needed.

## Global Constraints

- **LLM.** `agy` is the only LLM. It is the agent; the hub never orchestrates an LLM (spec §3).
- **Hub limits.** The hub has 1 GB and is tailnet-only. Only one `agy` runs at a time on the hub.
- **Security boundary (unchanged).**
  - PIN session, single-use WS token.
  - `spawn`/`execFile(file, args)` only.
  - Device allowlist: `devices.json` with `enabled !== false`.
  - Every device shell string goes through `deviceCommand()`, with variable parts `sq()`-quoted and validated: `assertCwd`, the branch rule, the sha rule.
- **Approvals.** The only approved action is **push** (spec §6.4). Delete and install are only blocked.
- **The worker and the hub.**
  - The worker never calls the hub: no hub MCP, `deny mcp(*)` stays.
  - The hub runs the push only after an explicit allow, or when the task was created with "올리기" unchecked (auto). It never force-pushes.
- **Notifications.** Only four kinds exist (spec §7): 아침 브리핑, 확인 필요, 작업 끝남 · 실패, 손절 규칙 도달. When an approval opens, its push replaces that turn's "작업이 끝났어요" push.
- **Design.** DESIGN.md Companion section:
  - No emoji anywhere.
  - Colorless chrome, with one action blue for 허용.
  - `~` on estimates.
  - 해요체 for copy.
- **Fixed copy (from the mockup):**
  - Approval card title: `{repo}에 올리기`
  - Subtitle: `{branch} · {device}`
  - Code line: `git push origin {branch}`
  - Hint: `올리면 되돌릴 수 없어요.`
  - Buttons: `거절` (gray) and `허용` (blue)
  - Code tab section labels: `확인이 필요해요`, `하는 중`, `끝난 일`
  - Pending pill: `올리기 전에 물어보고 있어요`
  - Detail pill: `터미널 열기`
- **Public repo.**
  - Use no real hostnames, tailnet addresses, holdings or tokens in code, tests or docs.
  - Test tickers are AAA/BBB/CCC.
- **Gates.**
  - Hub: `cd hub && npm test`.
  - Frontend: `cd frontend && npm test && npm run build`.
  - Version: `0.14.0` in `VERSION`, `hub/package.json` and `hub/package-lock.json`.

## Review Focus

1. **Double decide.** Two taps, or two phones, allow the same approval. The push must run once, and the second answer is 409. Tested in Task 4 (`decide is once`).
2. **Commits after the approval opened.** The worker adds commits after the card appeared. Allow must push only the pinned sha. A newer turn's approval closes the old card as `expired`. Tested in Task 4 (`push pins the sha`, `a newer approval expires the older one`).
3. **Hub restarts while a push runs.** A row stuck at `running` would show "올리는 중" forever. On boot, such rows become `failed` with a reason. Tested in Task 4 (`recover fails running rows`).
4. **Device unreachable when allowing.** ssh exits 255. The row must end `failed`, with the output shown on the card, and not stay `running`. Tested in Task 4 (`unreachable push fails`).
5. **Task with no repo, or detached HEAD.** No cwd, not a git repo, detached HEAD, or no `origin`: no approval opens, and the normal end push goes out. A branch name with shell characters is refused. Tested in Task 4 (`no approval when…`, `unsafe branch`).

---

### Task 1: `device_find` — find git projects on a device by name

**Files:**
- Modify: `hub/src/device-query.js`
- Modify: `hub/src/hub-tools.js`
- Modify: `hub/src/home.js` (preamble line)
- Test: `hub/src/device-query.test.js`
- Test: `hub/src/hub-tools.test.js`
- Test: `hub/src/home.test.js`

**Interfaces:**
- Produces:
  - `findScript(): string`
  - `findCommand(device, opts): {file, args}`
  - `parseFind(stdout: string): string[]`: absolute repo folders, sorted, without `/.git`, deduped.
  - Hub tool `device_find({device, name})`.
- Task 6 reuses `findCommand` and `parseFind` for `/api/projects`.

- [ ] **Step 1: Write the failing tests**

`findScript` searches `$HOME` to `-maxdepth 5`. That depth reaches `~/a/b/c/repo/.git`. It prunes `node_modules`, `Library`, and every dot-folder except `.git`, which also keeps it out of the denied credential folders. It prints at most 500 hits and always exits 0.

In `device-query.test.js`, run it for real with `HOME=<tmp>` over a tree that holds:
- `p/one/.git`
- `a/b/c/two/.git`
- `.ssh/x/.git` (a dot-folder)
- `p/one/node_modules/dep/.git`
- `a/b/c/d/e/deep/.git` (too deep)

```js
test('findScript lists git repos, skipping dot-folders, node_modules and depth > 5', () => {
  // run bash -c findScript() with env HOME=tmp; parseFind(stdout)
  assert.deepEqual(found, [`${tmp}/a/b/c/two`, `${tmp}/p/one`]);
});
test('parseFind strips /.git, dedupes, sorts, drops blanks', () => {
  assert.deepEqual(parseFind('/h/b/.git\n\n/h/a/.git\n/h/a/.git\n'), ['/h/a', '/h/b']);
});
```

In `hub-tools.test.js` (fake `run` returns `/h/x/cloud_claude/.git\n/h/y/Other/.git\n`):

```js
test('device_find filters by name, case-insensitive, on the folder name', async () => {
  const r = await call('device_find', { device: 'mac', name: 'CLOUD' });
  assert.equal(r.text, '/h/x/cloud_claude');
});
test('device_find with no match says so', async () => {
  const r = await call('device_find', { device: 'mac', name: 'zzz' });
  assert.match(r.text, /No git project named "zzz"/);
});
```

Also add: an offline device returns isError without running anything, using the same path as the other `device_*` tools.

In `home.test.js`, assert that `HOME_PREAMBLE('x')` contains `device_find`.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/device-query.test.js src/hub-tools.test.js src/home.test.js`

Expected: FAIL, because `findScript` and `parseFind` are not exported and `device_find` is an unknown tool.

- [ ] **Step 3: Implement**

`findScript` body:

```
find "$HOME" -maxdepth 5 \( -name node_modules -o -name Library -o \( -name '.*' ! -name .git \) \) -prune -o -name .git -print 2>/dev/null | head -500; true
```

`device_find`:
- Reuse `onDevice`'s probe and ssh-error handling. Refactor `onDevice(args, cmdFn)` so it takes the command builder instead of `verb, path`.
- The name filter runs in JS: `basename(p).toLowerCase().includes(name.toLowerCase())`. An empty name returns every hit.
- Description: `"Find git project folders on a device by (part of) the folder name. Use this before device_git or device_ls when you do not know where a project is."`
- `inputSchema`: `device` (required), `name`.

Preamble: add the sentence `프로젝트 위치는 device_find로 먼저 찾는다.`

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/device-query.js hub/src/device-query.test.js hub/src/hub-tools.js hub/src/hub-tools.test.js hub/src/home.js hub/src/home.test.js
git commit -m "feat(hub): device_find tool to locate git projects in one call"
```

---

### Task 2: The worker can code but cannot push

**Files:**
- Modify: `hub/src/worker-commands.js`
- Test: `hub/src/worker-commands.test.js`

**Interfaces:**
- Produces:
  - `WORKER_ENV: string`: shell statements, ending without `;`.
  - `WORK_COMMANDS: string[]`
  - `WORKER_SETTINGS` (new allow and deny lists).
  - `TASK_PREAMBLE: string`
  - `taskPrepare(session, text) → string`
  - `turnScript` now starts with `WORKER_ENV` for every session.
- Task 5 wires `taskPrepare` into server.js `prepare`.

- [ ] **Step 1: Write the failing tests**

```js
test('WORKER_ENV removes git credentials (run for real)', () => {
  // tmp repo: git init; git config credential.helper store
  // bash -c `${WORKER_ENV}; git -C ${tmp} config --get-all credential.helper; echo "[$SSH_AUTH_SOCK]"; git -C ${tmp} ls-remote ssh://example.invalid/x; echo "exit=$?"`
  // with env SSH_AUTH_SOCK=/x GH_TOKEN=t
  assert.match(out, /^\n?\[\]/m);          // helper list is empty, SSH_AUTH_SOCK unset
  assert.match(out, /exit=(?!0)\d+/);      // ssh remote cannot be reached
});
test('turnScript begins with WORKER_ENV', () => {
  assert.ok(turnScript(session).includes(WORKER_ENV));
});
test('worker settings allow coding, deny push/delete/install and the hub MCP', () => {
  const { allow, deny } = JSON.parse(WORKER_SETTINGS).permissions;
  for (const c of ['git commit', 'git add', 'npm test', 'node --test']) assert.ok(allow.includes(`command(${c})`));
  for (const c of ['git push', 'rm', 'npm install', 'npm i', 'pip install', 'brew install']) assert.ok(deny.includes(`command(${c})`));
  assert.ok(deny.includes('mcp(*)'));
  assert.ok(!allow.some((r) => /git (push|remote|config)|^command\((node|npm|npx|sh|bash|env|gh|curl)\)$/.test(r)));
});
test('taskPrepare adds the preamble only on a fresh conversation', () => {
  assert.equal(taskPrepare({ conversationId: null }, 'hi'), TASK_PREAMBLE + 'hi');
  assert.equal(taskPrepare({ conversationId: 'c' }, 'hi'), 'hi');
});
```

Update the existing exact-settings assertion to the new lists.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/worker-commands.test.js`

Expected: FAIL, because `WORKER_ENV`, `taskPrepare` and `TASK_PREAMBLE` are missing.

- [ ] **Step 3: Implement**

`WORKER_ENV`:

```
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/usr/bin/false SSH_ASKPASS=/usr/bin/false GIT_SSH_COMMAND=false GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=; unset SSH_AUTH_SOCK GH_TOKEN GITHUB_TOKEN
```

Put the Decision section's ceiling above it as a `ponytail:` comment.

`WORK_COMMANDS`:
- `mkdir`
- `git add`, `git commit`, `git switch`, `git checkout -b`
- `npm test`, `npm run test`, `npm run build`, `npm run lint`
- `npx vitest`, `npx tsc`
- `node --test`
- `pytest`, `python -m pytest`, `python3 -m pytest`
- `go test`, `cargo test`

`WORKER_SETTINGS`:
- allow: `READ_ONLY_COMMANDS` plus `WORK_COMMANDS`, each as `command(…)`.
- deny: `mcp(*)` plus `command(git push)`, `command(rm)`, `command(npm install)`, `command(npm i)`, `command(pip install)`, `command(brew install)`.

`TASK_PREAMBLE` (exact copy):

```
너는 이 폴더에서 코드를 고치는 작업자다. main이나 master에 바로 커밋하지 말고 새 브랜치를 만들어 커밋까지 한다. git push, 파일 지우기, 패키지 설치는 하지 않는다. push는 일이 끝난 뒤 허브가 폰에서 허락을 받아 대신 한다. 막힌 동작이 있으면 마지막 답에 못 한 것으로 적는다. 한국어 해요체로 짧게 답한다.

```

(The preamble ends with a blank line.)

Update the file's header comment: the stage 4 approvals now exist.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/worker-commands.js hub/src/worker-commands.test.js
git commit -m "feat(hub): workers can commit and test, and cannot push"
```

---

### Task 3: Storage — approvals table and task fields

**Files:**
- Modify: `hub/src/db.js`
- Modify: `hub/src/sessions.js`
- Test: `hub/src/db.test.js`
- Test: `hub/src/sessions.test.js`

**Interfaces:**
- Produces:
  - Table `approvals`.
  - `agent_sessions` columns `ask_push INTEGER NOT NULL DEFAULT 1`, `base_sha TEXT`, `diff TEXT`.
  - `store.create({…, askPush = true, baseSha = null})`.
  - `UPDATABLE` gains `diff` (stored as a JSON string, returned parsed) and `baseSha`.
  - Session objects gain `askPush: boolean`, `baseSha: string|null`, `diff: {files, ins, del}|null`.
  - `previewOf(events) → string[]` (at most 3 lines).
  - `store.list()` adds `preview` for sessions with `status === 'running'`.

- [ ] **Step 1: Write the failing tests**

```js
test('openDb adds the stage 4 columns to an existing agent_sessions table', () => {
  // create a file db with the stage 3 agent_sessions DDL (no new columns), close, openDb(file)
  const cols = db.prepare('PRAGMA table_info(agent_sessions)').all().map((c) => c.name);
  for (const c of ['ask_push', 'base_sha', 'diff']) assert.ok(cols.includes(c));
});
test('approvals table exists', () => { db.prepare('SELECT * FROM approvals').all(); });
test('create keeps askPush and baseSha; diff round-trips as an object', () => {
  const s = store.create({ deviceId: 'd', cwd: '/r', provider: 'gemini', askPush: false, baseSha: 'a'.repeat(40) });
  assert.equal(s.askPush, false); assert.equal(s.baseSha, 'a'.repeat(40)); assert.equal(s.diff, null);
  assert.deepEqual(store.update(s.id, { diff: { files: 2, ins: 10, del: 3 } }).diff, { files: 2, ins: 10, del: 3 });
});
test('previewOf: last three lines from commands, file edits and output', () => {
  const ev = [
    { type: 'tool_use', name: 'run_command', input: { CommandLine: 'npm test -- Settings' } },
    { type: 'tool_result', ok: true, output: 'a\n✓ 7 passed\n' },
    { type: 'tool_use', name: 'replace_file_content', input: { TargetFile: '/r/src/Settings.tsx' } },
  ];
  assert.deepEqual(previewOf(ev), ['$ npm test -- Settings', '✓ 7 passed', '› Settings.tsx']);
});
```

The `previewOf` rules:
- **`tool_use`**:
  - If `input.CommandLine` (or `input.command`) is a string → `$ <it>`.
  - Otherwise → `› <basename of the first string input value>`, or `› <tool name>` when there is none.
- **`tool_result`** → its last non-empty output line.
- **`assistant`** → its first line.
- Every line is cut to 80 characters. Other event types are skipped.
- Only the last 3 lines are returned.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/db.test.js src/sessions.test.js`

Expected: FAIL.

- [ ] **Step 3: Implement**

**`approvals` DDL:**

```sql
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, device_id TEXT NOT NULL, cwd TEXT NOT NULL,
  action TEXT NOT NULL,            -- 'push' (the only one in stage 4)
  branch TEXT NOT NULL, sha TEXT NOT NULL,
  status TEXT NOT NULL,            -- pending | running | done | failed | denied | expired
  output TEXT, created_at INTEGER NOT NULL, decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);
```

**Columns.** Add them with a small `addColumn(db, table, name, decl)` that first checks `PRAGMA table_info`.

**`preview`.** `list()` reads the last 12 events of each running session for `preview`. Add one prepared statement:

```sql
SELECT event FROM transcript_events WHERE session_id = ? ORDER BY seq DESC LIMIT 12
```

The rows come back newest first; reverse them before use.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/db.js hub/src/db.test.js hub/src/sessions.js hub/src/sessions.test.js
git commit -m "feat(hub): approvals table, task push option, base commit and diff stat"
```

---

### Task 4: `approvals.js` — after a turn, open an approval; on allow, push

**Files:**
- Create: `hub/src/approvals.js`
- Test: `hub/src/approvals.test.js`

**Interfaces:**
- Consumes:
  - `store` (Task 3: `get`, `update`).
  - `deviceCommand` and `sq` from `agent.js`.
  - `assertCwd` from `agent.js`.
- Produces:
  - `headCommand(device, cwd, opts) → {file,args}`: prints `git rev-parse HEAD`.
  - `afterTurnCommand(device, cwd, baseSha|null, opts)`.
  - `parseAfterTurn(stdout) → {head, branch, remoteHead, hasOrigin, diff}`.
  - `pushCommand(device, cwd, sha, branch, opts)`.
  - `createApprovals({db, store, run, loadDevices, post, notify, homeId, commandOpts, now})` → `{ afterTurn(session, final) → Promise<boolean>, decide(id, allow) → Promise<{status, approval?}>, list(status?) → Approval[], recover() }`.
  - `Approval = {id, sessionId, deviceId, repo, branch, command, status, output, createdAt}`, where `repo = basename(cwd)` and `command = 'git push origin ' + branch`.
  - Events posted, through `post(sessionId, evt)`, to the task session and to the home session (`homeId()`):
    - `{type:'approval', id, repo, branch, device, command, at}`
    - `{type:'approval_update', id, status, output}`

- [ ] **Step 1: Write the failing tests**

Fakes:
- `run` is scripted per command; it inspects `args.at(-1)` to tell the after-turn query from the push.
- `post` and `notify` are recorders.
- `db` is `openDb(':memory:')`; `store` is `createSessionStore(db)`.
- Session: `{cwd:'/r/api-server', baseSha: B, askPush: true}`.

```js
// afterTurn stdout lines: head, branch, remoteHead ('' if none), 'origin' or '', shortstat
const AFTER = (head, branch = 'fix/login', remote = '', origin = 'origin') =>
  `${head}\n${branch}\n${remote}\n${origin}\n 2 files changed, 10 insertions(+), 3 deletions(-)\n`;

test('parseAfterTurn reads the five lines', () => {
  assert.deepEqual(parseAfterTurn(AFTER(H)), { head: H, branch: 'fix/login', remoteHead: '', hasOrigin: true, diff: { files: 2, ins: 10, del: 3 } });
  assert.deepEqual(parseAfterTurn(`${H}\nb\n\norigin\n\n`).diff, { files: 0, ins: 0, del: 0 });
});
test('afterTurn stores the diff and opens one approval with a push', async () => {
  assert.equal(await a.afterTurn(session, { ok: true }), true);
  assert.deepEqual(store.get(session.id).diff, { files: 2, ins: 10, del: 3 });
  const [p] = a.list('pending');
  assert.equal(p.command, 'git push origin fix/login'); assert.equal(p.repo, 'api-server');
  assert.equal(posted.filter((e) => e.evt.type === 'approval').length, 2); // task + home
  assert.equal(pushes[0].title, 'api-server에 올려도 될까요');
});
test('no approval when: failed turn, no cwd, detached HEAD, no origin, head == remote, head == base', async () => { /* each → false, list('pending') empty, diff still stored where the query ran */ });
test('unsafe branch is refused (no approval)', async () => { /* branch 'x;rm -rf ~' → false */ });
test('askPush false pushes without asking and lets the normal end push go', async () => {
  // run push → code 0; afterTurn → false; list() → status 'done'; no approval push sent
});
test('decide is once', async () => {
  const [r1, r2] = await Promise.all([a.decide(id, true), a.decide(id, true)]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  assert.equal(pushRuns, 1);
});
test('push pins the sha', async () => { /* pushCommand inner contains `${H}:refs/heads/fix/login` quoted, never "HEAD" */ });
test('deny closes the row without running anything', async () => { /* status 'denied', pushRuns 0, approval_update posted */ });
test('unreachable push fails with output', async () => { /* push run → {code:255, stdout:''} → status 'failed', output 'Could not reach …' */ });
test('a newer approval expires the older one; same sha does not open a second', async () => {});
test('recover fails running rows', () => { /* insert running row; recover(); status 'failed', output '허브가 다시 시작돼서 결과를 몰라요.' */ });
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/approvals.test.js`

Expected: FAIL, because the module is not found.

- [ ] **Step 3: Implement `hub/src/approvals.js`**

**Shell checks:**
- Branch: `^(?!-)(?!.*\.\.)(?!.*//)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$`, and it must not end in `/`.
- Sha: `^[0-9a-f]{40}$`.
- `cwd`: `assertCwd`.

**`afterTurnCommand` inner** (base is omitted from the `diff` when it is null):

```
cd <sq cwd> && git rev-parse HEAD && { git symbolic-ref -q --short HEAD || echo; } && b=$(git symbolic-ref -q --short HEAD) && { git rev-parse -q --verify "refs/remotes/origin/$b" || echo; } ; { git remote get-url origin >/dev/null 2>&1 && echo origin || echo; } ; git diff --shortstat <sq base>
```

The executor may reshape this command, as long as `parseAfterTurn`'s five-line contract holds.

**`pushCommand` inner:**

```
cd <sq cwd> && git push origin <sq sha:refs/heads/branch> 2>&1
```

No `-f`, no `-u`.

**`afterTurn`:**
- Skip, and return `false`, when the turn is home, failed, or has no cwd.
- Run `afterTurnCommand`. On a non-zero exit, return `false`.
- Store `diff` when a `baseSha` exists.
- Need-push rule: `branch && hasOrigin && head !== remoteHead && head !== baseSha`.
- In one transaction:
  - Expire the session's other `pending` rows.
  - If a `pending` row with the same sha exists, reuse it: post and push nothing, return `true`.
  - Otherwise insert the new row.
- Post the approval event to the task session and to the home session.
- If `askPush` is false: `await decide(id, true)` and return `false`.
- Otherwise notify:
  - title `${repo}에 올려도 될까요`
  - body `${branch} · ${deviceLabel}`
  - url `/machines/<device>?session=<id>`
  - Return `true`.

**`decide`:**
- Claim the row with `UPDATE … SET status=?, decided_at=? WHERE id=? AND status='pending'`. If 0 rows changed, return 409, or 404 when the id is unknown.
- Allow:
  - Set `running`, post the update.
  - Run `pushCommand`:
    - code 0 → `done`
    - code 255 → `failed`, output `Could not reach <device> over ssh.`
    - any other code → `failed`, output cut to 2000 characters.
  - Post the update.
  - An unknown or disabled device → `failed`.
- Deny: `denied`, post the update.

**`recover`:**

```sql
UPDATE approvals SET status='failed', output='허브가 다시 시작돼서 결과를 몰라요.' WHERE status='running'
```

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/approvals.js hub/src/approvals.test.js
git commit -m "feat(hub): approvals — open after a turn, push on allow, pinned to the commit"
```

---

### Task 5: Worker hooks — after-turn, start a turn from the hub, busy gate

**Files:**
- Modify: `hub/src/worker.js`
- Test: `hub/src/worker.test.js`

**Interfaces:**
- Consumes: `approvals.afterTurn` (Task 4), as a plain option.
- Produces new `createAgentWorker` options:
  - `afterTurn(session, final) → Promise<boolean>`, default `async () => false`. When it resolves `true`, the default end push is skipped.
  - `busy(session) → boolean`, default `() => false`. When true, a user message gets `{type:'status', state:'busy'}` and no turn.
- New method: `send(device, id, text)`, which starts a turn like a WS user message (same busy and running checks). It returns `false` when refused.

- [ ] **Step 1: Write the failing tests**

```js
test('afterTurn true suppresses the end push; false keeps it', async () => { /* drive a turn to a result ok; notify count 0 vs 1 */ });
test('afterTurn runs only for a pushed end (not for Stopped)', async () => {});
test('afterTurn throwing still sends the end push', async () => {});
test('busy(session) refuses a user message with status busy', () => {});
test('send starts a turn without a socket; refuses while running', async () => {});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/worker.test.js`

Expected: FAIL.

- [ ] **Step 3: Implement**

In `endTurn`, when `push` is true:

```js
Promise.resolve().then(() => afterTurn(s, final)).catch(() => false)
  .then((handled) => { if (!handled) safeNotify(...) })
```

`s` is the session read before the status update. `endTurn` stays synchronous for its callers.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/worker.js hub/src/worker.test.js
git commit -m "feat(hub): worker after-turn hook, hub-started turns and a busy gate"
```

---

### Task 6: Server — tasks, projects, approvals routes

**Files:**
- Modify: `hub/src/server.js`
- Modify: `.env.example` (no new keys expected; confirm)

**Interfaces:**
- Consumes:
  - Tasks 1–5.
  - `taskPrepare` (Task 2).
  - `createApprovals` (Task 4).
- Produces:
  - `POST /sessions`
    - Body: `{device, cwd?, title?, text?, askPush?}`.
    - With `cwd`, it runs `headCommand` and stores `baseSha` (null on failure).
    - With `text`:
      - `agentPromptFits`, else 413 `{error:'too_large'}`.
      - The title defaults to the first line of `text`, cut to 40 characters.
      - Then `worker.send`.
    - Returns 201 `{session}`.
  - `GET /api/projects`
    - Returns `{projects:[{device, deviceLabel, path, name}], unreachable:[deviceId]}`.
    - It runs `findCommand` on every enabled online device, in parallel.
    - Paths that fail `assertCwd` are dropped.
    - The list is sorted by `name`, then device.
  - `GET /api/approvals?status=pending` → `{approvals: Approval[]}`.
  - `POST /api/approvals/:id` with `{allow: boolean}`:
    - 200 `{approval}`
    - 400 when `allow` is not a boolean
    - 404 for an unknown id
    - 409 when already decided
  - `runOnDevice(cmd, stdin, timeoutMs = config.ptyLimits.connectMs)`. Pushes use 60 000 ms.

- [ ] **Step 1: Wire it**

**Worker options:**
- `prepare: (s, text) => isHome(s) ? prepareHome(s, text) : taskPrepare(s, text)`
- `afterTurn: approvals.afterTurn`
- `busy: (s) => isHome(s) && morning.running()` (Task 9 adds `running`; until then, `() => false`).

**Boot:** call `approvals.recover()` once, next to the resume loop.

**Audit:** log `approval_decide {id, allow}` and `task_create {id, device}`. Never log the text.

- [ ] **Step 2: Verify**

Run: `cd hub && npm test && node --check src/server.js`

Expected: all pass, and no syntax errors.

The routes are thin glue over tested modules, so there is no new unit test. They are checked on the phone in Task 13.

- [ ] **Step 3: Commit**

```bash
git add hub/src/server.js
git commit -m "feat(hub): task creation with a first message, project search and approval routes"
```

---

### Task 7: Terminal in the task's folder

**Files:**
- Modify: `hub/src/pty.js`
- Modify: `hub/src/pty-session.js`
- Modify: `hub/src/server-lifecycle.js`
- Modify: `hub/src/server.js`
- Modify: `hub/src/worker-commands.js`
- Test: `hub/src/pty.test.js`
- Test: `hub/src/pty-session.test.js`
- Test: `hub/src/worker-commands.test.js`

**Interfaces:**
- Produces:
  - `buildCommand(device, {…, session, cwd})` adds `-c <cwd>` when `cwd` is given (`assertCwd`).
  - `buildPtyCommands(device, config, task?)`, where `task = {id, cwd}` uses session `cct-<id>` and that cwd.
  - `ptySessions.attach({…, key})`: sessions are keyed by `key ?? device.id`, so a task terminal never reuses the device's `phone` terminal.
  - `bridgePty(ws, device, task?)`.
  - WS `/pty?device=…&task=<sessionId>`:
    - The task must exist, have the same `deviceId`, and have a `cwd`. Otherwise reject with 404 `ws_bad_task`.
  - `removeCommand` also runs `tmux kill-session -t =cct-<id>`.

- [ ] **Step 1: Write the failing tests**

```js
test('buildCommand adds -c cwd for a task terminal', () => {
  assert.deepEqual(buildCommand(hub, { session: 'cct-abcdefgh', cwd: '/r/app' }).args, ['new', '-A', '-s', 'cct-abcdefgh', '-c', '/r/app']);
});
test('buildCommand refuses an unsafe cwd', () => { assert.throws(() => buildCommand(hub, { session: 's', cwd: '/r/a b' })); });
test('attach with different keys on one device opens two sessions', () => {});
test('removeCommand also kills the task terminal', () => { assert.match(removeCommand(hub, 'abcdefgh').args.at(-1), /cct-abcdefgh/); });
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/pty.test.js src/pty-session.test.js src/worker-commands.test.js`

Expected: FAIL.

- [ ] **Step 3: Implement**

Use the Interfaces block as written. The task id is validated with the same 8-character rule as `worker-commands.js`, reused through its `id()` helper (export it).

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/pty.js hub/src/pty.test.js hub/src/pty-session.js hub/src/pty-session.test.js hub/src/server-lifecycle.js hub/src/server.js hub/src/worker-commands.js hub/src/worker-commands.test.js
git commit -m "feat(hub): open a terminal in a task's folder"
```

---

### Task 8: Stop-rule push on a new briefing

**Files:**
- Modify: `hub/src/market.js`
- Modify: `hub/src/server.js`
- Test: `hub/src/market.test.js`

**Interfaces:**
- Produces: `stopRulePush(body) → {title, body, url} | null`.
  - title `손절 규칙에 닿았어요`
  - body: the triggered tickers joined with `, `
  - url `/stocks`
- `null` when nothing has `triggered === true`, or when `status === 'failed'`.

- [ ] **Step 1: Write the failing tests**

```js
test('stopRulePush lists triggered tickers', () => {
  assert.deepEqual(stopRulePush({ status: 'ok', watchlist_checks: [{ ticker: 'AAA', triggered: true }, { ticker: 'BBB', triggered: false }, { ticker: 'CCC', triggered: true }] }),
    { title: '손절 규칙에 닿았어요', body: 'AAA, CCC', url: '/stocks' });
});
test('stopRulePush is null with nothing triggered, a failed briefing, or no checks', () => {});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/market.test.js`

Expected: FAIL.

- [ ] **Step 3: Implement, then wire it in `server.js`**

In `POST /api/market/briefing`, push only when all of these hold:
- `r.status === 200`
- `r.body.stored === true` (a retried POST does not push twice)
- the briefing date is today

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/market.js hub/src/market.test.js hub/src/server.js
git commit -m "feat(hub): push when a new briefing hits a stop rule"
```

---

### Task 9: Hub minors deferred from #31

**Files:**
- Modify: `hub/src/mcp.js`, `hub/src/mcp.test.js`
- Modify: `hub/src/server-lifecycle.js`, `hub/src/server-lifecycle.test.js`
- Modify: `hub/src/server.js`
- Modify: `hub/src/morning.js`, `hub/src/morning.test.js`
- Modify: `hub/src/home.js`, `hub/src/home.test.js`

**Interfaces:**
- Produces:
  - `mcpHandler({tools, token}) → (req, res) => Promise<void>`: it uses `bearer`/`tokenMatches` from `bearer-auth.js`, and an empty token always gets 401.
  - `jsonErrorHandler(audit) → (err, req, res, next)`.
  - `morning.running() → boolean`.
  - `homePrepare` no longer reads or writes `homeMorningSeen`.

- [ ] **Step 1: Write the failing tests**

```js
// mcp.test.js — route
test('mcpHandler: 401 without/with wrong token, 401 when the hub has no token, 202 for a notification, JSON for a call', async () => {});
// server-lifecycle.test.js
test('jsonErrorHandler: bad JSON → 400 {error:"bad_json"}, too large → 413 {error:"too_large"}, other → 500 {error:"server_error"}, never a stack', () => {});
// morning.test.js
test('running() is true while the morning call runs, false after', async () => {});
test('the tasks line says 어제부터, not 밤사이', () => {});
// home.test.js
test('morning text is passed until a successful result follows it', () => {
  // events: morning(at 1), user, result ok:false → included; add user, result ok:true → not included
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && npm test`

Expected: the new tests FAIL.

- [ ] **Step 3: Implement**

**Server wiring:**
- Replace `mcpAuthorized` and the inline route with `app.post('/mcp', mcpHandler({ tools: hubTools, token: config.mcpToken }))`.
- Register `app.use(jsonErrorHandler(audit))` after the SPA fallback.
- Set the worker's `busy` (Task 6) to `morning.running()`.

**`homePrepare`:** the morning text is prepended when no `result` with `ok: true` comes after the last `morning` event. Drop the setting (the old key is harmless and stays in the table).

**`morningText`:** `어제부터 작업 N개가 끝났어요`.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/mcp.js hub/src/mcp.test.js hub/src/server-lifecycle.js hub/src/server-lifecycle.test.js hub/src/server.js hub/src/morning.js hub/src/morning.test.js hub/src/home.js hub/src/home.test.js
git commit -m "fix(hub): #31 minors — shared bearer check, JSON errors, morning lock, morning seen from the transcript"
```

---

### Task 10: Approval card in the chats, and the task terminal

**Files:**
- Modify: `frontend/src/lib/api.ts`, `frontend/src/lib/api.test.ts`
- Create: `frontend/src/components/ApprovalCard.tsx`, `ApprovalCard.module.css`, `ApprovalCard.test.tsx`
- Modify: `frontend/src/screens/AgentChat.tsx`, `AgentChat.module.css`, `AgentChat.test.tsx`
- Modify: `frontend/src/screens/DeviceConsole.tsx`, `DeviceConsole.module.css`, `DeviceConsole.test.tsx`
- Modify: `frontend/src/screens/Terminal.tsx`, `Terminal.test.tsx`
- Modify: `frontend/src/lib/sources.ts`, `sources.test.ts`

**Interfaces:**
- Consumes: the Task 4 event shapes and the Task 6 routes.
- Produces in `api.ts`:
  - `type ApprovalStatus = 'pending'|'running'|'done'|'failed'|'denied'|'expired'`
  - `interface Approval {id; sessionId; deviceId; repo; branch; command; status; output: string|null; createdAt}`
  - `listApprovals(status?)`
  - `decideApproval(id, allow): Promise<Approval>`. A 409 resolves with the current row.
  - `listProjects(): Promise<{projects: Project[]; unreachable: string[]}>`
  - `createTask({device, cwd, text, askPush}): Promise<AgentSession>`
  - `AgentSession` gains `askPush`, `diff`, `preview?`.
- Produces `<ApprovalCard approval={{id, repo, branch, device, command, status, output}} />`, which calls `decideApproval` itself.

- [ ] **Step 1: Write the failing tests**

```tsx
// ApprovalCard.test.tsx
it('shows the fixed copy and two buttons while pending', () => {
  // getByText('api-server에 올리기'), 'fix/login · mac', 'git push origin fix/login', '올리면 되돌릴 수 없어요.', buttons 거절/허용
});
it('allow calls decideApproval(id, true) and then shows 올렸어요', async () => {});
it('shows 거절했어요 / 못 올렸어요: <first line> / 올리는 중이에요 / 새 결과가 있어서 이 요청은 닫혔어요 for the other statuses, with no buttons', () => {});
// AgentChat.test.tsx
it('an approval event renders a card in the home chat and in a task chat; approval_update changes its status', () => {});
it('hydrate folds approval_update into the card', () => {});
// DeviceConsole.test.tsx
it('in a task, 터미널 열기 switches to the terminal for that task', () => {});
// Terminal.test.tsx
it('passes task=<id> on the pty socket when given', () => {});
// sources.test.ts
it('a tool left running in a finished turn counts as (못 봄)', () => {});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd frontend && npx vitest run`

Expected: the new tests FAIL.

- [ ] **Step 3: Implement**

**Approval blocks in `AgentChat`:**
- Add a new Block kind `{kind:'approval', approval}`.
- Action `APPROVAL` works like `MORNING`: a standalone turn with no prompt, placed before a running turn.
- Action `APPROVAL_UPDATE` maps every approval block with that id.
- Wire both into the live socket switch and into `HYDRATE`.
- `HomeTranscript` and the task transcript both render `<ApprovalCard>`.

**The card's look** follows the mockup's `.card .ch1 .tile .code .hintl .btns .deny .allow`:
- Tile icon: `IconPush`.
- `허용` uses the action blue, `거절` uses `--fill`.

**`DeviceConsole`:**
- When `agentSessionId` is set, show a `터미널 열기` pill (`IconTerm`) under the header. It runs `setMode('terminal')`.
- Pass `task={agentSessionId ?? undefined}` to `<Terminal>`.

**`sources.ts`:** use `b.status !== 'done'` for the ` (못 봄)` suffix.

- [ ] **Step 4: Run the tests and the build, and watch them pass**

Run: `cd frontend && npm test && npm run build`

Expected: all pass, and the build succeeds.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/api.ts frontend/src/lib/api.test.ts frontend/src/components/ApprovalCard.tsx frontend/src/components/ApprovalCard.module.css frontend/src/components/ApprovalCard.test.tsx frontend/src/screens/AgentChat.tsx frontend/src/screens/AgentChat.module.css frontend/src/screens/AgentChat.test.tsx frontend/src/screens/DeviceConsole.tsx frontend/src/screens/DeviceConsole.module.css frontend/src/screens/DeviceConsole.test.tsx frontend/src/screens/Terminal.tsx frontend/src/screens/Terminal.test.tsx frontend/src/lib/sources.ts frontend/src/lib/sources.test.ts
git commit -m "feat(app): approval card in home and task chats, terminal in the task folder"
```

---

### Task 11: Code tab — 확인이 필요해요 / 하는 중 / 끝난 일

**Files:**
- Modify: `frontend/src/screens/Code.tsx`, `Code.module.css`, `Code.test.tsx`
- Modify: `frontend/src/screens/Home.tsx`, `Home.test.tsx` (polling minor)

**Interfaces:**
- Consumes: `listApprovals('pending')`, `AgentSession.preview`, `AgentSession.diff` (Task 10).
- Produces `diffBars({ins, del}) → ('add'|'del')[]`, four slots:

  ```js
  const add = ins + del === 0 ? 0 : Math.round(4 * ins / (ins + del))
  ```

  That gives `add` slots of `'add'`, then `'del'`.

- [ ] **Step 1: Write the failing tests**

```tsx
it('a task with a pending approval is under 확인이 필요해요 with the pill, not under 하는 중/끝난 일', () => {});
it('a running task shows its last three preview lines in a terminal block', () => {});
it('a finished task shows 파일 N개 and four bars', () => {});
it('diffBars(10, 3) → 3 add + 1 del; (0,0) → 4 del', () => {});
it('+ goes to /code/new', () => {});
it('does not poll while the page is hidden', () => {});   // Code
it('does not poll while the page is hidden', () => {});   // Home
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd frontend && npx vitest run src/screens/Code.test.tsx src/screens/Home.test.tsx`

Expected: FAIL.

- [ ] **Step 3: Implement**

**Data:** load approvals together with the sessions. A failed approvals call leaves the section out, and the rest still shows.

**확인이 필요해요:** one card per session with a pending approval. It uses `IconLock` in the tile and the pill `올리기 전에 물어보고 있어요`, and links to the task detail.

**하는 중:** the existing card, plus a `.term` block (mockup colors: `--term` background, mono 11.5px) holding `preview` lines.

**끝난 일:** the row subtitle becomes `{where} · 파일 {files}개` followed by the bars when `diff?.files > 0`.

**Polling:** in both the interval and the load, skip when `document.visibilityState === 'hidden'`.

- [ ] **Step 4: Run the tests and the build, and watch them pass**

Run: `cd frontend && npm test && npm run build`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/screens/Code.tsx frontend/src/screens/Code.module.css frontend/src/screens/Code.test.tsx frontend/src/screens/Home.tsx frontend/src/screens/Home.test.tsx
git commit -m "feat(app): code tab with approvals, live terminal lines and diff bars"
```

---

### Task 12: New task screen (`/code/new`)

**Files:**
- Create: `frontend/src/screens/NewTask.tsx`, `NewTask.module.css`, `NewTask.test.tsx`
- Modify: `frontend/src/App.tsx` (route `/code/new` inside `AppShell`)

**Interfaces:**
- Consumes: `listProjects`, `createTask` (Task 10).
- Produces: route `/code/new`. On success it navigates to `/machines/<device>?session=<id>`.

- [ ] **Step 1: Write the failing tests**

```tsx
it('lists projects as name · device and shows 프로젝트 찾는 중이에요 while loading', () => {});
it('names unreachable devices under the list: {device}에 못 붙었어요', () => {});
it('올리기 is on by default; 지우기 and 설치하기 show 항상 막아요 and cannot be turned on', () => {});
it('맡기기 is disabled until there is text and a project', () => {});
it('submit calls createTask({device, cwd, text, askPush}) and navigates to the task', async () => {});
it('a failed create keeps the text and says 맡기지 못했어요', async () => {});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd frontend && npx vitest run src/screens/NewTask.test.tsx`

Expected: FAIL.

- [ ] **Step 3: Implement**

**Layout:**
- `TopBar` titled `새 작업`, with a back link to `/code`.
- A textarea with placeholder `무엇을 할까요`.
- The `프로젝트` group: one selectable row per project.
- The `먼저 물어볼 동작` group with three rows:
  - `올리기`: a toggle.
  - `지우기`: the fixed value `항상 막아요`.
  - `설치하기`: the fixed value `항상 막아요`.
- The primary button `맡기기`.

Use existing `Group`/`Cell` styles where they fit. No emoji.

- [ ] **Step 4: Run the tests and the build, and watch them pass**

Run: `cd frontend && npm test && npm run build`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/screens/NewTask.tsx frontend/src/screens/NewTask.module.css frontend/src/screens/NewTask.test.tsx frontend/src/App.tsx
git commit -m "feat(app): new task screen — what to do, project, ask before pushing"
```

---

### Task 13: Version, docs, deploy and the end criterion

**Files:**
- Modify: `VERSION`, `hub/package.json`, `hub/package-lock.json` → `0.14.0`
- Modify: `deploy/README.md`: a new section, "Code tab and approvals (0.14.0)".

**The README section covers:**
- What the worker may and may not run.
- `WORKER_ENV` and its ceiling.
- That the hub pushes with the device user's own git credentials.
- How to check those credentials.

- [ ] **Step 1: Bump the version and write the docs, then run both gates**

Run: `cd hub && npm test && cd ../frontend && npm test && npm run build`

Expected: all pass.

- [ ] **Step 2: Commit, push the branch, open the PR**

Before pushing, switch to inoaole: `gh auth switch --user inoaole && gh api user --jq .login`.

```bash
git add VERSION hub/package.json hub/package-lock.json deploy/README.md
git commit -m "chore: 0.14.0 — code tab and approvals"
git push -u origin feat/code-tab-approvals
```

Open the PR (body: `Closes #20`), then switch `gh` back to the default account. **The user merges.**

- [ ] **Step 3: After the merge, deploy**

Run: `git switch main && git pull --ff-only && SKIP_TESTS=1 ./deploy/deploy.sh`

Expected: the new release is active, and `/healthz` reports `0.14.0`.

- [ ] **Step 4: Check that the hub can push from the MacBook as the device user (no real push)**

On the hub, run as the hub service user: `ssh` to the MacBook entry from `devices.json` with the hub key, then:

```
cd <a repo> && git push --dry-run origin HEAD
```

Expected: `Everything up-to-date` or a dry-run ref line, and no auth error.

If the keychain is unavailable over ssh, record a ruling and give the user the one command to fix it on the MacBook (for example, a stored token for the gh helper). Do not change any credentials yourself.

- [ ] **Step 5: End criterion, on the phone (spec §6.4)**

1. From the code tab: `+`, pick a scratch repo, type a small change, and leave `올리기` on. Close the app.
2. A `…에 올려도 될까요` push arrives. The card shows in home and in the task detail.
3. **허용.** The card shows `올렸어요`, and the branch is on the remote.
4. Repeat, then **거절.** The card shows `거절했어요`, and nothing reached the remote.
5. During the task, `하는 중` shows terminal lines. Afterwards, `끝난 일` shows the file count and the bars.
6. `터미널 열기` opens in the repo folder.
7. "맥북 cloud claude 브랜치 뭐야" on home calls devices → device_find → device_git, in about 15–20 s.

Record what was observed in the PR.
