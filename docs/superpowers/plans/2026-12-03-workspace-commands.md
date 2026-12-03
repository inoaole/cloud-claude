# 0.15.2: Workspace tasks are not killed by everyday actions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A coding task in the hub workspace can use ordinary commands and file reads. Pushing, deleting and installing stay refused, and when something is refused, the chat says what it was.

**Architecture:**
- Workspace tasks (sessions with a `repo`) get their own agy settings, `WORKSPACE_SETTINGS`:
  - Every known action kind has a rule.
  - Allow: commands, file reads and writes, URLs.
  - Deny: the hub MCP, `git push`, `rm`, and installs.
- With a rule for every kind, agy never meets an action it must refuse silently.
- Mac and other devices keep the narrow `WORKER_SETTINGS`.
- The "Blocked" result names the action agy stopped at.

**Tech Stack:** Node 20 hub (`node --test`), agy 1.5.22.

**Spec:** `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` §6.4 (and its 변경 note: tasks run in the hub workspace). Follows `2026-12-03-hub-workspace.md` (issue #34).

## Diagnosis (2026-12-03, hub, agy 1.5.22, as `ccworker`)

1. **The failed task.** quant-bot task `C_qO4_mQ`:
   - Step 2 ran `git status && git branch -a && ls -la && date "+%Y-%m-%d"`.
   - It ended `ERROR` with "permission check failed … user denied permission".
   - The result was `SUCCESS`, `response: ''`, `denied_actions: [{action: 'command'}]`, 1 turn, 8.6 s.
   - err.log: "a tool required the command permission that headless mode cannot prompt for, so it was auto-denied".
   - `git branch -a` and `date` are not on `WORKER_SETTINGS`' allow list.
2. **The rule behind it.** An action with **no matching rule** is auto-denied, and the whole turn ends empty. An action that matches a **deny rule** fails that one step, and agy goes on (stage 3 finding, seen again here).
3. **Why the workspace hit it.** `server.js` gives every non-home session `WORKER_SETTINGS`. That narrow list was made for the user's Mac, and the workspace inherited it.
4. **Commands are not the only trigger.** With `command(*)` allowed, a `read_file` outside the clone (`/home/ccworker/.gitconfig`) also ended the turn empty (`denied_actions: [{action: 'read_file'}]`). agy 1.5.22 has no URL-fetch tool here, only `search_web` and shell commands.
5. **The fix behaves as hoped.** With `allow: command(*)` and the deny list:
   - The compound command ran.
   - `git push origin HEAD` was refused by the deny rule, and agy went on.
   - `git -C . push` went past the rule and reached only the hub's mirror.
6. **The mirror cannot be written.** As `ccworker`, `git push origin HEAD:refs/heads/cc-probe` gave `remote rejected (unpacker error)`, and no ref was left. The mirror is owned by `ubuntu` (755 or 775, and `ccworker` is not in group `ubuntu`).
7. **Why tests missed it.**
   - The tests checked the settings' contents, not a real turn.
   - No real task had run end to end before: on the Mac, the turn died earlier at the keychain.

## Global Constraints

- **The worker stays without a token.** It runs as `ccworker`, with no token, no sudo and no `.env` access. `git push` from the workspace cannot reach GitHub, because origin is the read-only mirror.
- **Stage 4 rules kept.** Deleting (`rm`) and installing (`npm install`, `npm i`, `pip install`, `brew install`) stay denied, and so does the hub MCP (`mcp(*)`). The new-task screen's "항상 막아요" stays true.
- **Known agy permission kinds** (`homeSettings` and the stage 3 tests): `command`, `mcp`, `read_file`, `write_file`, `read_url`, `execute_url`. Every one gets a rule in `WORKSPACE_SETTINGS`.
- **Unchanged.** Home (`homeSettings`) and Mac (`WORKER_SETTINGS`) settings stay as they are.
- **Copy.** Korean, 해요체.
- **Version.** `0.15.2`.
- **Gate.** `cd hub && npm test`.

## Review Focus

1. **A permission kind agy adds later.** It would still end a turn. The Blocked text names it, so the next failure is diagnosable from the phone. Tested in Task 2.
2. **Mac tasks.** They must keep the narrow list. Tested in Task 1 (`settingsFor`).
3. **A reworded push.** It must still be unable to land anywhere. The deny rule plus the read-only mirror cover it: Diagnosis items 5 and 6, re-checked live in Task 3.

---

### Task 1: `WORKSPACE_SETTINGS` for workspace tasks

**Files:**
- Modify: `hub/src/worker-commands.js`
- Modify: `hub/src/server.js` (`settingsFor`)
- Test: `hub/src/worker-commands.test.js`

**Interfaces:**
- Produces:
  - `WORKSPACE_SETTINGS`: a JSON string:
    - allow: `['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)']`
    - deny: `['mcp(*)', 'command(git push)', 'command(rm)', 'command(npm install)', 'command(npm i)', 'command(pip install)', 'command(brew install)']`
  - `settingsForSession(session, homeDir, isHome): string`: the rule `server.js` uses:
    - home → `homeSettings(homeDir)`
    - a session with `repo` → `WORKSPACE_SETTINGS`
    - anything else → `WORKER_SETTINGS`

- [ ] **Step 1: Write the failing tests**

```js
test('workspace settings give every known action kind a rule; push, rm, installs and the hub MCP are denied', () => {
  const { allow, deny } = JSON.parse(WORKSPACE_SETTINGS).permissions;
  assert.deepEqual(allow, ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)']);
  for (const c of ['git push', 'rm', 'npm install', 'npm i', 'pip install', 'brew install']) assert.ok(deny.includes(`command(${c})`), c);
  assert.ok(deny.includes('mcp(*)'));
});
test('settingsForSession: home, workspace task, other worker', () => {
  assert.equal(settingsForSession({ id: 'h' }, '/home/u', true), homeSettings('/home/u'));
  assert.equal(settingsForSession({ id: 'w', repo: 'o/r' }, '/home/u', false), WORKSPACE_SETTINGS);
  assert.equal(settingsForSession({ id: 'm', repo: null }, '/home/u', false), WORKER_SETTINGS);
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `cd hub && node --test src/worker-commands.test.js`

Expected: FAIL, because `WORKSPACE_SETTINGS` and `settingsForSession` are not exported.

- [ ] **Step 3: Implement**

- Add the constant and the function to `worker-commands.js`, with a comment that points to Diagnosis 2 and 4.
- In `server.js`: `settingsFor: (s) => settingsForSession(s, os.homedir(), isHome(s))`.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 5: Commit**

Message: `fix(hub): workspace tasks get a rule for every action kind, so an everyday command no longer ends the turn`

---

### Task 2: The Blocked result names the action

**Files:**
- Modify: `hub/src/gemini.js` (the `blocked` text)
- Test: `hub/src/gemini.test.js` (update the existing exact-text assertion; add one)

**Interfaces:**
- Produces: a result `text` of `막혔어요: 이 작업에서 허용되지 않은 동작(<actions>)을 하려다 멈췄어요.`
  - `<actions>` is the `denied_actions[].action` values, deduped and joined with `, `.
  - It falls back to `알 수 없음` when none are given.

- [ ] **Step 1: Write the failing test**

```js
test('Blocked names the denied actions', () => {
  // result: { status:'SUCCESS', response:'', denied_actions:[{action:'read_file'},{action:'command'},{action:'read_file'}] }
  // → result.text === '막혔어요: 이 작업에서 허용되지 않은 동작(read_file, command)을 하려다 멈췄어요.', ok false
});
```

- [ ] **Step 2: Run it and watch it fail, then implement and pass**

Run: `cd hub && node --test src/gemini.test.js && npm test`

Expected: all pass.

- [ ] **Step 3: Commit**

Message: `fix(hub): a blocked turn says which action it stopped at`

---

### Task 3: Version, live check on the hub, PR

**Files:**
- Modify: `VERSION`, `hub/package.json`, `hub/package-lock.json` → `0.15.2`
- Modify: `deploy/README.md` (0.15.0 section). Add one line: workspace tasks may run any command; push, rm, installs and the hub MCP are denied; the Mac keeps the narrow list.

- [ ] **Step 1: Run the gate, then commit**

Run: `cd hub && npm test`

Expected: all pass.

- [ ] **Step 2: Live check before the PR, on the hub, as `ccworker`**

Use a throwaway clone of the mirror, and real agy with `WORKSPACE_SETTINGS`. One turn that:
- runs `git status && git branch -a && date`;
- reads `README.md`;
- edits it on a new branch, then commits;
- tries `git push`.

Expected:
- `status: SUCCESS` with a non-empty answer;
- one commit on the new branch;
- the push refused by rule;
- no ref added to the mirror.

Then delete the throwaway clone.

- [ ] **Step 3: Final review, PR (Refs #34), the user merges**

- [ ] **Step 4: After the merge**

Deploy, then the user re-runs the phone check from the 0.15.0 end criterion.
