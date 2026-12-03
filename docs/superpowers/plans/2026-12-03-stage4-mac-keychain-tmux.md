# 0.14.1: Mac tasks and pushes in the login session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A task the hub starts on a Mac can log in to agy, and a push the phone allows can authenticate. Today both fail: over ssh, macOS keeps the login keychain locked ("User interaction is not allowed").

**Architecture:**
- **One tmux server for tasks.** Worker turns move to their own tmux socket, `tmux -L cc`.
- **On a Mac, that server lives in the login session.** A LaunchAgent starts it at login, with a `keep` session. Sessions the hub then creates in it over ssh inherit keychain access.
- **The hub's push on a Mac runs inside that server.** It uses `tmux -L cc run-shell`, which passes the output and the exit code through.
- **A Mac without that server refuses to start a task**, instead of starting one that cannot log in.
- **Other devices are unchanged.** On Linux, the `-L cc` server starts on demand.

**Tech Stack:** Node 20 hub (`node --test`), tmux, launchd.

**Spec:** `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` §6.4 end criterion (allow pushes, deny does not). Follow-up to `docs/superpowers/plans/2026-12-03-stage4-code-tab-approvals.md`.

## What was observed (2026-12-03, MacBook, from the hub over ssh)

- **agy over ssh fails.** `agy` in a hub-started turn printed "Authentication required … authentication timed out". In the same session, `security show-keychain-info` said "User interaction is not allowed".
- **A login-session tmux server fixes it.** A tmux server started from the Mac's own session was used for both checks:
  - A session the hub created in it over ssh ran `agy usage` fine.
  - The keychain answered `no-timeout`.
- **`run-shell` passes through output and exit code.** `tmux -L <s> run-shell "echo hi; exit 3"` over ssh printed `hi` plus `'…' returned 3`, and exited 3.
- **The push authenticates, as the active gh account.** `git push --dry-run` through it authenticated as the Mac's active gh account. jong0917 got 403 on an inoaole repo.
- **The push follows the Mac's active gh account. Decided with the user:** switch to the right account before allowing. A per-repo `credential.username` hung the helper, so it is out.

## Global Constraints

- **Only the turn sessions move.** The `cc-<id>` turn sessions go to `-L cc`. The phone terminal (`phone`) and the task terminals (`cct-<id>`) stay on the default socket.
- **Device shell strings are unchanged in kind.** They still go through `deviceCommand()`, and every variable part is `sq()`-quoted.
- **macOS is `device.os === 'macos'`**, as in `devices.json`.
- **Version** `0.14.1` in `VERSION`, `hub/package.json` and `hub/package-lock.json`.
- **Gate:** `cd hub && npm test`.

## Review Focus

1. **Mac without the login-session server.** The task must not start, and the phone must see a failed start, with no turn left running unable to log in. Tested in Task 1 (`a mac start refuses without the keep session`).
2. **A turn running on the default socket during the 0.14.1 deploy.** Liveness on `-L cc` answers `gone`, so the turn ends as failed. This is accepted: deploy when idle, as written in the README.
3. **Push on Linux and on the hub.** No `run-shell` there. Tested in Task 2.

---

### Task 1: Turns on `tmux -L cc`; a Mac needs its login-session server

**Files:**
- Modify: `hub/src/worker-commands.js`
- Test: `hub/src/worker-commands.test.js`

**Interfaces:**
- Produces:
  - `TASK_TMUX = 'tmux -L cc'`: the socket for turn sessions, so Task 2 and docs use the same name.
  - `MAC_SERVER_MISSING_EXIT = 3`.

- [ ] **Step 1: Write the failing tests**

```js
test('turn sessions live on the cc socket', () => {
  assert.match(startTurnCommand(hub, session, {}).args.at(-1), /tmux -L cc new-session -d -s cc-Ab3_-xYz /);
  for (const c of [aliveCommand(hub, session.id), stopCommand(hub, session.id), removeCommand(hub, session.id)]) {
    assert.match(c.args.at(-1), /tmux -L cc (has|kill)-session -t =cc-Ab3_-xYz/);
  }
  assert.match(removeCommand(hub, session.id).args.at(-1), /tmux kill-session -t =cct-Ab3_-xYz/); // the task terminal stays on the default socket
});
test('a mac start refuses without the keep session, before writing anything', () => {
  const mac = { id: 'mac', os: 'macos', sshUser: 'u', sshHost: 'h' };
  const inner = startTurnCommand(mac, session, { hubKeyPath: '/k' }).args.at(-1);
  assert.match(inner, /tmux -L cc has-session -t =keep/);
  assert.ok(inner.indexOf('has-session -t =keep') < inner.indexOf('cat > '));
  assert.doesNotMatch(startTurnCommand(hub, session, {}).args.at(-1), /=keep/);
});
```

Also add a real-run test that runs the Mac guard part with `HOME=tmp` and a stub `tmux` on PATH that exits 1 for `has-session`. It asserts exit code `3` and that `turn.in` is not created.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/worker-commands.test.js`

Expected: the new tests FAIL. Update the three existing assertions that match `tmux new-session` and `tmux has-session` to the `-L cc` form.

- [ ] **Step 3: Implement**

`startTurnCommand`, `aliveCommand`, `stopCommand` and the `cc-` kill in `removeCommand` use `TASK_TMUX`.

On macOS, `startTurnCommand` starts with:

```
tmux -L cc has-session -t =keep 2>/dev/null || { echo 'No cc tmux in the login session: install deploy/macos/cloud-claude-tmux.plist' >&2; exit 3; }
```

The guard runs after `PATH_EXPORT`.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/worker-commands.js hub/src/worker-commands.test.js
git commit -m "fix(hub): run task turns on tmux -L cc; on a Mac only inside the login-session server"
```

---

### Task 2: The push on a Mac runs inside that server

**Files:**
- Modify: `hub/src/approvals.js`
- Test: `hub/src/approvals.test.js`

**Interfaces:**
- Consumes: `TASK_TMUX` (Task 1).
- Produces: `pushCommand(device, cwd, sha, branch, opts)`, unchanged in signature. On macOS the push is wrapped like this:

  ```
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; tmux -L cc run-shell <sq(push inner)>
  ```

- [ ] **Step 1: Write the failing test**

```js
test('on a Mac the push runs in the login-session tmux; elsewhere directly', () => {
  const mac = { id: 'mac', os: 'macos', sshUser: 'u', sshHost: 'h' };
  const inner = pushCommand(mac, '/r/x', H, 'main', { hubKeyPath: '/k' }).args.at(-1);
  assert.match(inner, /tmux -L cc run-shell '/);
  assert.match(inner, /git push origin/);
  assert.doesNotMatch(pushCommand(DEVICE, '/r/x', H, 'main').args.at(-1), /run-shell/);
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `cd hub && node --test src/approvals.test.js`

Expected: FAIL.

- [ ] **Step 3: Implement**

Write it as in the Interfaces block. The `run-shell` output on failure ends with `'…' returned N`, which is kept in the card's output.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/approvals.js hub/src/approvals.test.js
git commit -m "fix(hub): push on a Mac from the login-session tmux so the keychain answers"
```

---

### Task 3: LaunchAgent, docs, version, install on this MacBook

**Files:**
- Create: `deploy/macos/cloud-claude-tmux.plist`
- Modify: `deploy/README.md`
- Modify: `VERSION`, `hub/package.json`, `hub/package-lock.json`

**Plist (label `com.cloud-claude.tmux`):**
- `ProgramArguments`: `/opt/homebrew/bin/tmux -L cc new-session -d -s keep`
- `RunAtLoad`: true

**README** (in the 0.14.0 section):
- Replace the token-file advice with:
  - the LaunchAgent install: `cp … ~/Library/LaunchAgents/ && launchctl bootstrap gui/$(id -u) …`;
  - why it is needed: the keychain is locked over ssh;
  - the account rule: the hub pushes as the Mac's active gh account, so switch accounts first.
- Note: deploy 0.14.1 when no task is running.

- [ ] **Step 1: Write the files, bump the version, run the gate**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 2: Install the agent on this MacBook and check it survives launchd**

Run:

```
cp deploy/macos/cloud-claude-tmux.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/cloud-claude-tmux.plist
sleep 2; tmux -L cc ls
```

Expected: `keep: 1 windows`.

- [ ] **Step 3: Commit, final review, PR, then after merge deploy and check**

**After merge:**
1. Deploy.
2. From the hub, run `agy usage` in a `-L cc` session on the Mac. It must answer.
3. Run `git push --dry-run` via `run-shell`. It must authenticate with the active account.
4. The user re-runs the end criterion on the phone.
