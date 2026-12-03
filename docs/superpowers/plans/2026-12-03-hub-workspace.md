# 0.15.0: Coding tasks in a hub workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A coding task runs on the hub, not on a Mac. The task's worker cannot push, enforced by the OS; the hub pushes after the phone allows it.

**Architecture:**
- **The hub mirrors GitHub repos.** The hub process (user `ubuntu`) keeps bare mirrors under `/srv/cc-mirrors`, using a GitHub token from `.env`.
- **A worker user with no token.** Each task gets its own clone of a mirror, owned by a Linux user, `ccworker`, which has no token. agy runs there in tmux, through `sudo -n -u ccworker -H`.
- **The hub never runs git as itself inside a worker repo.** When the phone allows a push, the hub fetches the pinned commit from the worker clone with `--upload-pack` running as `ccworker`. It then pushes that commit from its own mirror.
- **The rest of stage 4 is unchanged.** The workspace is a device entry (`role: 'hub'`, `runAs: 'ccworker'`), so stage 4's worker, approvals, code tab and terminal work as they are.

**Tech Stack:** Node 20 hub (`node --test`), React 18 (vitest), git 2.34 (Ubuntu, with the safe.directory backport), sudo, tmux, agy.

**Spec:** `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` §6.4. This plan changes where tasks run; Task 6 records that in the spec. Previous plans: `2026-12-03-stage4-code-tab-approvals.md`; the closed 0.14.1 (PR #33).

## Why (decided with the user, 2026-12-03)

- **A Mac task is unusable.** Over ssh, macOS keeps the login keychain locked, so agy cannot log in and git cannot authenticate. The fix (#33) needed the keychain open to anything the hub starts. A Mac that is asleep, or on another tailnet, cannot take a task at all.
- **A task on the hub does better on every point.** It does not depend on the Mac. A separate Linux user makes "the worker cannot push" an OS rule. Pushes use one inoaole-only token. The Mac keeps the assistant's read-only looks.

## Observed on the hub (2026-12-03)

The tests used the throwaway user `nobody`.

- **sudo.** `ubuntu` has passwordless sudo. sudo has `Defaults env_reset`, so the hub's environment (including `.env` values loaded by dotenv) does not reach `sudo -u` children.
- **File permissions.** `/home/ubuntu` is 750 and `.env` is 600.
- **Ownership checks.** git refuses another user's repo with "dubious ownership". `-c safe.directory=*` is **ignored**; only a global config file works. So `ccworker`'s `~/.gitconfig` gets `safe.directory = *`.
- **Fetching from the worker's clone.** A plain fetch fails. `git -C <mirror> fetch --upload-pack="sudo -n -u <owner> … git-upload-pack" <clone> refs/heads/<b>:…` works: the pinned sha arrives, and `git push <url> <sha>:refs/heads/<b>` from the mirror lands.
- **Resources.** RAM 956 MB with ~554 MB available, swap 2 GB, 31 GB disk free, 2 CPUs. One agy is ~267 MB.

## Global Constraints

- **Token isolation.** The token (`HUB_GH_TOKEN`) lives only in the hub's `.env` and in the environment of the git processes the hub runs as `ubuntu`. It is never written to a git config, a URL, argv, or a file `ccworker` can read.
- **Worker processes and worker repos.** Every worker process goes through `sudo -n -u ccworker -H`, without `-E` and without `--preserve-env`. The hub runs git inside a worker repo only as `ccworker`, for reads, the diff stat and upload-pack.
- **Repo names.** `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`, with no `..`.
- **Pushes.** Always to `https://github.com/<owner>/<repo>.git`. Never forced. Only the pinned sha.
- **Load.** At most one workspace task turn runs at a time (RAM). The home chat may run alongside it.
- **Installs stay blocked for the worker** (stage 4 rule). A fresh clone has no `node_modules`, and the worker says it could not run tests. Dependency setup is deferred.
- **The Mac** keeps only the assistant's read-only tools. The new-task screen lists only workspace repos.
- **Copy (해요체).**
  - Device label: `작업 공간`.
  - No token: `허브에 GitHub 토큰이 없어요.`
- **Version** `0.15.0`.
- **Gates.**
  - Hub: `cd hub && npm test`.
  - Frontend: `cd frontend && npm test && npm run build`.

## Review Focus

1. **The token never reaches `ccworker`.** `deviceCommand` for `runAs` must use `sudo -n -u ccworker -H` with no environment passthrough. Tested in Task 1. The live check (`sudo -u ccworker env` holds no `HUB_GH_TOKEN`) is in Task 6.
2. **Hostile repo names.** `../x`, `a/b/c`, `a b/c`, `-x/y` must be refused before anything runs. Tested in Task 2.
3. **A mirror sync that fails** (bad token, no access). Creating the task answers 502 with the reason. No session is left behind. Tested in Task 2 (the command fails) and Task 4 (wired).
4. **A second workspace task while one runs.** It is refused as busy, and the home chat is not blocked. Tested in Task 4 (`oneTurnPerWorkspace`).
5. **The worker rewrote its branch, so the pinned sha is gone.** The push fails with a reason. Nothing else is pushed. Tested in Task 3.

---

### Task 1: Devices that run as another user

**Files:**
- Modify: `hub/src/agent.js` (`deviceCommand`)
- Modify: `hub/src/pty.js` (`buildCommand`, `buildCaptureCommand`)
- Modify: `hub/src/me.js` (`ensureHomeSession`)
- Test: `hub/src/agent.test.js`, `hub/src/pty.test.js`, `hub/src/me.test.js`

**Interfaces:**
- Produces:
  - **`deviceCommand(device, inner)`.** With `device.role === 'hub' && device.runAs`, it returns `{ file: 'sudo', args: ['-n', '-u', runAs, '-H', 'bash', '-lc', inner] }`. `runAs` goes through `assertSafeArg`.
  - **pty commands for such a device.** They become `sudo -n -u <runAs> -H tmux …`.
  - **`ensureHomeSession`.** It picks the hub device **without** `runAs`.

- [ ] **Step 1: Write the failing tests**

```js
test('a runAs hub device runs through sudo as that user, with no env passthrough', () => {
  const c = deviceCommand({ id: 'workspace', role: 'hub', runAs: 'ccworker' }, 'echo hi');
  assert.deepEqual(c, { file: 'sudo', args: ['-n', '-u', 'ccworker', '-H', 'bash', '-lc', 'echo hi'] });
  assert.throws(() => deviceCommand({ id: 'w', role: 'hub', runAs: '-u root' }, 'x'));
});
// pty.test.js
test('a runAs device terminal is tmux as that user', () => {
  const d = { id: 'workspace', role: 'hub', runAs: 'ccworker' };
  assert.deepEqual(buildCommand(d, { session: 'cct-abcdefgh', cwd: '/home/ccworker/work/x' }),
    { file: 'sudo', args: ['-n', '-u', 'ccworker', '-H', 'tmux', 'new', '-A', '-s', 'cct-abcdefgh', '-c', '/home/ccworker/work/x'] });
  assert.equal(buildCaptureCommand(d, { session: 's' }).file, 'sudo');
});
// me.test.js
test('the home session never lands on the workspace device', () => {
  // devices: [{id:'workspace', role:'hub', runAs:'ccworker'}, {id:'hub', role:'hub'}] → session.deviceId === 'hub'
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/agent.test.js src/pty.test.js src/me.test.js`

Expected: the new tests FAIL.

- [ ] **Step 3: Implement**

As in the Interfaces block.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

Message: `feat(hub): devices that run as another local user`.

---

### Task 2: `workspace.js` — repos, mirrors, clones, the push

**Files:**
- Create: `hub/src/workspace.js`
- Test: `hub/src/workspace.test.js`

**Interfaces:**
- Produces:
  - `repoOk(fullName): boolean`
  - `mirrorPath(root, fullName): string`, which is `${root}/${owner}__${repo}.git`
  - `workPath(root, fullName, sessionId): string`, which is `${root}/${repo}-${sessionId}`
  - `GIT_CRED`: a git `-c` argument pair that resets helpers and reads the token from `$CC_GH_TOKEN`:

    ```
    ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo username=x-access-token; echo "password=$CC_GH_TOKEN"; }; f']
    ```

  - `syncMirror({ fullName, root, token, run, base = 'https://github.com' })`
    - Returns `Promise<{ ok, output }>`.
    - Runs `git clone --mirror` when the mirror is missing, else `git -C m fetch --prune origin`.
    - Runs locally as `ubuntu`, with env `CC_GH_TOKEN`. The token is never in argv.
  - `cloneCommand(workspaceDevice, mirror, dir)`, which is `deviceCommand(device, "git clone -q <sq mirror> <sq dir> && cd <sq dir> && git rev-parse HEAD")`.
  - `pushFromMirror({ mirror, dir, runAs, fullName, sha, branch, token, run, base })`
    - Returns `Promise<{ code, output }>`.
    - First it fetches with `git -C m fetch -q --upload-pack='sudo -n -u <runAs> -H git-upload-pack' <dir> +refs/heads/<branch>:refs/cc/<branch>`.
    - Then `git -C m cat-file -e <sha>`. If that fails: code 1, output `그 커밋이 작업 폴더에 없어요.`
    - Then `git -C m … push <base>/<fullName>.git <sha>:refs/heads/<branch>`, with `GIT_CRED` and env `CC_GH_TOKEN`.
  - `listRepos({ token, fetch })`
    - Returns `Promise<{ fullName, name }[]>`.
    - Calls `GET https://api.github.com/user/repos?per_page=100&sort=pushed` with `Authorization: Bearer <token>`.
  - `run` here is `({file, args}, { env, timeoutMs }) → Promise<{code, stdout}>`. It never rejects.

- [ ] **Step 1: Write the failing tests**

```js
test('repoOk refuses traversal, extra slashes, spaces and option-looking names', () => {
  for (const ok of ['inoaole/cloud-claude', 'a/b.c_d-1']) assert.equal(repoOk(ok), true, ok);
  for (const bad of ['../x', 'a/../b', 'a/b/c', 'a b/c', '-x/y', 'a/', '', null]) assert.equal(repoOk(bad), false, String(bad));
});
test('the token is never in argv: it travels in CC_GH_TOKEN', async () => {
  // syncMirror with a recording run: no arg contains 'SECRET'; env.CC_GH_TOKEN === 'SECRET'
});
test('end to end against local bare repos standing in for GitHub', async () => {
  // base = file://<tmp>/gh ; gh/o/r.git bare with a main commit
  // syncMirror → mirror exists; clone as the current user (role hub device, no runAs);
  // commit on fix/x in the clone; pushFromMirror with runAs = current user via a stub that drops sudo
  // → gh/o/r.git has fix/x at the pinned sha; a sha not in the clone → code 1 '그 커밋이 작업 폴더에 없어요.'
});
test('a failed sync reports git output', async () => { /* run returns code 128 → ok false, output kept */ });
test('listRepos maps full_name and name, and throws on a non-200', async () => {});
```

The end-to-end test needs `sudo` to be replaceable. `pushFromMirror` takes `uploadPack` (default `sudo -n -u <runAs> -H git-upload-pack`). The test passes `git-upload-pack`.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/workspace.test.js`

Expected: FAIL, because the module is not found.

- [ ] **Step 3: Implement**

Use the Interfaces block. Every path and name goes through `repoOk` / `assertCwd` / `sq`.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

Message: `feat(hub): workspace — GitHub mirrors, per-task clones, push from the mirror`.

---

### Task 3: Approvals push through the mirror for a workspace task

**Files:**
- Modify: `hub/src/approvals.js`
- Modify: `hub/src/db.js` + `hub/src/sessions.js` (`repo` column)
- Test: `hub/src/approvals.test.js`, `hub/src/sessions.test.js`

**Interfaces:**
- Consumes: `pushFromMirror`, `mirrorPath` (Task 2).
- Produces:
  - `store.create({…, repo})`, with `session.repo: string|null`.
  - `createApprovals({…, workspace: { mirrorRoot, token, pushFromMirror } })`.
  - In `decide`:
    - When the device has `runAs`, it calls `workspace.pushFromMirror(...)` with the session's `repo` and `cwd`, instead of `pushCommand`.
    - No session (deleted) → `failed`, output `작업이 지워져서 올릴 수 없어요.`

- [ ] **Step 1: Write the failing tests**

```js
test('a workspace approval pushes through the mirror with the session repo', async () => { /* fake pushFromMirror records args: fullName, dir = session.cwd, sha, branch */ });
test('a pinned sha gone from the clone fails with the reason', async () => { /* fake returns {code:1, output:'그 커밋이 작업 폴더에 없어요.'} → failed */ });
test('allowing after the task was deleted fails without pushing', async () => {});
test('repo round-trips on the session', () => {});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/approvals.test.js src/sessions.test.js`

Expected: FAIL.

- [ ] **Step 3: Implement**

`addColumn(db, 'agent_sessions', 'repo', 'TEXT')`.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

Message: `feat(hub): workspace approvals push from the hub's mirror`.

---

### Task 4: Server — repos list, workspace tasks, one turn at a time

**Files:**
- Modify: `hub/src/config.js`
- Modify: `hub/src/server.js`
- Modify: `hub/src/workspace.js` (`oneTurnPerWorkspace`)
- Modify: `.env.example`
- Test: `hub/src/workspace.test.js`

**Interfaces:**
- Produces:
  - Config:
    - `githubToken` (`HUB_GH_TOKEN`)
    - `mirrorRoot` (`CC_MIRROR_ROOT`, default `/srv/cc-mirrors`)
    - `workRoot` (`CC_WORK_ROOT`, default `/home/ccworker/work`)
  - `oneTurnPerWorkspace(running: Session[], session, device): boolean`. It is true when the device has `runAs` and another session on it is running.
  - `GET /api/projects`
    - Returns `{ projects: [{ device, deviceLabel, repo, name }] }`.
    - `device` is the first enabled `runAs` device.
    - No token → 503 `{ error: 'no_github_token' }`. No workspace device → 503 `{ error: 'no_workspace' }`.
  - `POST /sessions` with `{ device: <workspace>, repo, text, askPush }`:
    - `repoOk` fails → 400.
    - The sync fails → 502 `{ error: 'sync_failed', output }`.
    - The clone fails → 502 `{ error: 'clone_failed' }`.
    - Otherwise the session gets `cwd = workPath(...)`, `repo`, and `baseSha`, and the first turn starts.
    - A `cwd` sent for a `runAs` device is ignored.
  - `DELETE /sessions/:id` for a `runAs` device also runs `rm -rf <cwd>` as that user, but only when `cwd` is under `workRoot`.
  - Worker `busy(s)` is `isHome(s) ? morning.running() : oneTurnPerWorkspace(store.running(), s, device-of(s))`.

- [ ] **Step 1: Write the failing test**

```js
test('oneTurnPerWorkspace: a second turn on the workspace is busy; other devices and the same session are not', () => {});
```

- [ ] **Step 2: Run it and watch it fail, then implement, wire the routes, and check**

Run: `cd hub && npm test && node --check src/server.js`

Then smoke-boot with a temp DB, as in stage 4:
- `/api/projects` without a login → 401.
- With a login and no token → 503.

- [ ] **Step 3: Commit**

Message: `feat(hub): repos from GitHub and coding tasks in the hub workspace`.

---

### Task 5: New-task screen lists workspace repos

**Files:**
- Modify: `frontend/src/lib/api.ts` (`Project = { device, deviceLabel, repo, name }`; `createTask({ device, repo, text, askPush })`)
- Modify: `frontend/src/screens/NewTask.tsx`, `NewTask.test.tsx`, `frontend/src/lib/api.test.ts`

- [ ] **Step 1: Write the failing tests**
  - Rows show `name` with `repo` under it.
  - Submit sends `repo`, not `cwd`.
  - A 503 `no_github_token` shows `허브에 GitHub 토큰이 없어요.`
  - The `unreachable` notes are removed.

- [ ] **Step 2: Run, implement, and pass**

Run: `cd frontend && npm test && npm run build`

Expected: all pass.

- [ ] **Step 3: Commit**

Message: `feat(app): new task picks a GitHub repo in the hub workspace`.

---

### Task 6: Setup script, docs, spec note, version; set up the hub

**Files:**
- Create: `deploy/hub-workspace.sh`, the one-time, idempotent setup, run on the hub as `ubuntu`. It:
  - creates user `ccworker` (`adduser --disabled-password --gecos ""`);
  - creates `/srv/cc-mirrors` (ubuntu, 755) and `/home/ccworker/work` (ccworker, 700);
  - copies `~/.local/bin/agy` to `/home/ccworker/.local/bin/agy`;
  - sets ccworker's global git `safe.directory '*'`, plus `user.name` and `user.email` from `CC_GIT_NAME` and `CC_GIT_EMAIL`;
  - makes sure `/home/ubuntu` is 750 and `.env` is 600;
  - ends with `sudo -n -u ccworker -H env | grep -c HUB_GH_TOKEN` and fails unless it prints 0.
- Modify: `deploy/README.md`, a new section "Coding tasks in the hub workspace (0.15.0)":
  - the setup;
  - the token: fine-grained, inoaole, chosen repos, Contents read/write and Metadata read;
  - the `devices.json` entry `{ "id": "workspace", "label": "작업 공간", "role": "hub", "runAs": "ccworker", "os": "linux", "agentProvider": "gemini" }`;
  - the agy login for ccworker;
  - limits: no installs, one turn at a time, starts from GitHub state.
- Modify: the spec §6.4 and §7, with a dated "변경" note saying tasks run in the hub workspace. The Mac keeps read-only lookups.
- Modify: `VERSION`, `hub/package.json`, `hub/package-lock.json` → `0.15.0`.

- [ ] **Step 1: Write the files and run both gates**

- [ ] **Step 2: Commit, final review, PR (Closes the new stage issue). The user merges.**

- [ ] **Step 3: After the merge, set up the hub**

1. The user creates the token and puts `HUB_GH_TOKEN=` in the hub's `.env` themselves. It is never printed.
2. Run `deploy/hub-workspace.sh`.
3. Add the `devices.json` entry.
4. Log in agy as ccworker: `sudo -u ccworker -H ~/.local/bin/agy`. The user opens the URL and pastes the code.
5. Deploy.

- [ ] **Step 4: End criterion, on the phone**
  - A task on a workspace repo leads to a "올려도 될까요" push.
  - 허용 → the branch is on GitHub.
  - 거절 → nothing is pushed.
  - 터미널 열기 opens in the clone, as ccworker.
