# 0.16.0: Task, machine-list and device screens in the Companion language — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The task screen, the machine list and the device screen look like home: Korean, bubbles and cards. Each agent has its own character: sprout, acorn, cloud and bean.

**Architecture:**
- **One chat.** `AgentChat` keeps only the home transcript, which learns two options: an avatar beside the speaker's bubbles, and a steps card in place of the sources line. The console variant is deleted.
- **`DeviceConsole` splits** into a task layout (a session with `repo`) and a device layout. The terminal becomes a full-screen layer.
- **Hub:**
  - stamps `at` on stored turn events;
  - passes a validated `character` through `/devices`;
  - answers `GET /sessions/:id/files`.

**Tech Stack:** React 18 + Vite + CSS Modules + vitest; Node 20 hub (`node --test`).

**Spec:** `docs/superpowers/specs/2026-12-03-companion-screens-design.md` (sections 3–7). Look and feel: `DESIGN.md`, Companion section; mockup TASK DETAIL.

## Global Constraints

- **Copy and chrome.**
  - Korean, 해요체, no emoji, no English UI text on these screens. Icons come from `components/icons`.
  - Colorless chrome with one action blue.
  - No browser `confirm()` or `alert()`: confirmations are in-app sheets.
- **Characters.** Kinds: `'sprout' | 'acorn' | 'cloud' | 'bean'`. Colors: the existing five plus `'steel'`.
- **Defaults.** A device without a character is `{kind:'cloud', color:'steel'}`.
- **Fixed copy:**
  - steps: `<file> 읽음`, `<file> 고침`, `명령 실행 · <cmd 40>`, `웹 검색 · <q>`, `허브 도구 · <tool>`
  - task screen: `이 작업에 한마디`, `터미널 열기`, `바뀐 파일 보기`, `작업 지우기`, `지우면 하던 일을 멈추고 작업 폴더도 지워요.`
  - device screen: `새 대화`, `이전 대화`, `새 대화로 이어가기`
  - machine list:
    - `기기`, `다시 확인`, `기기를 확인하는 중이에요`, `허브에 연결하지 못했어요`, `다시 시도`
    - `켜짐`, `꺼짐`, `꺼 둠`, `작업 N개 도는 중`
- **Kept as they are.**
  - Push links use `/machines/<device>?session=<id>`.
  - The 0.15.3 viewport pin.
  - Approvals: the cards and the decide flow.
- **Security.** The files endpoint runs as the device user, only in the session's `cwd` (`assertCwd`), with the sha checked (`assertSha`). The worker never gets the token.
- **Version.** `0.16.0` (`VERSION`, `hub/package.json`, `hub/package-lock.json`).
- **Gate.** `cd hub && npm test`, then `cd frontend && npm test && npm run build`.

## Known gap (not this plan)

- Device conversations run agy on the device. On the MacBook this hits the locked keychain over ssh (0.15.0 finding).
- The device screen is built and works end to end against any device whose agent can sign in. Making the MacBook's agent work is part of D.

## Review Focus

1. **Old transcripts.** Events have no `at` and the `tool_use` names are Claude's (`Bash`, `Read`). Steps must still render, without times. Tested in Task 3 (`stepLabel`) and Task 4 (a history with no `at`).
2. **A task folder deleted or never cloned.**
   - "바뀐 파일 보기" is hidden without `baseSha`.
   - A 410 from the endpoint shows `작업 폴더가 없어요.`
   - Tested in Task 5.
3. **Filenames with spaces, tabs or non-ASCII; binary files; more than 200 changes.** Tested in Task 1 (`parseChangedFiles`).
4. **Bad `character` values in `devices.json`** (an unknown kind or color, or a non-object). They are dropped, and the device gets the default. Tested in Task 1.
5. **A device screen with no live conversation.** The first message creates the session (`POST /sessions {device, text}`) and then attaches. Nothing is created just by opening the screen. Tested in Task 6.

---

### Task 1: Hub — event times, characters on `/devices`, the changed-files read

**Files:**
- Modify: `hub/src/worker.js` (stamp `at` where turn events are stored: the mapped events and the fallback `result` in `endTurn`)
- Modify: `hub/src/devices.js` (`characterOf`; `probeAll` adds `character` to each row)
- Modify: `hub/src/approvals.js` (`changedFilesCommand`, `parseChangedFiles`, next to `headCommand`)
- Modify: `hub/src/server.js` (`GET /sessions/:id/files`)
- Test: `hub/src/worker.test.js`, `hub/src/devices.test.js`, `hub/src/approvals.test.js`

**Interfaces:**
- Produces:
  - Stored and broadcast turn events carry `at: now()` when they have none.
  - `characterOf(device): {kind, color}`:
    - `kind` ∈ `acorn | cloud | bean`;
    - `color` ∈ `butter | sky | mint | peach | lilac | steel`, plus the kind's own natural palette `natural`;
    - invalid or missing → `{kind:'cloud', color:'steel'}`.
  - `GET /devices` rows gain `character`.
  - `changedFilesCommand(device, cwd, baseSha, opts)` prints, in order:
    1. the first line, the total count of changed tracked and untracked files;
    2. at most 200 lines of `ins\tdel\tpath`:
       - tracked files come from `git diff --numstat <sha>`;
       - untracked files are text → `<lines>\t0\t<path>`, binary → `-\t-\t<path>`.
  - `parseChangedFiles(stdout): {total: number, files: {path, ins: number|null, del: number|null}[]}`.
  - `GET /sessions/:id/files`:
    - 200 → `{total, files}`;
    - 404 → unknown session;
    - 409 `no_folder` → no `cwd` or no `baseSha`;
    - 410 `gone` → the command failed, because the folder is gone.

- [ ] **Step 1: Write the failing tests**
  - **worker:** after a log line with an assistant message and a result, every stored event after `user` has `at === clock.nowMs`.
  - **devices:**
    - `characterOf({character:{kind:'acorn',color:'natural'}})` → same;
    - `{kind:'dragon'}` → default;
    - `{kind:'bean',color:'red'}` → `{kind:'bean',color:'steel'}`;
    - `'acorn'` (not an object) → default;
    - `probeAll` rows include `character`.
  - **approvals:**
    - `parseChangedFiles('3\n2\t1\tsrc/a b.ts\n-\t-\timg.png\n5\t0\t새 파일.md\n')` → `{total:3, files:[{path:'src/a b.ts',ins:2,del:1},{path:'img.png',ins:null,del:null},{path:'새 파일.md',ins:5,del:0}]}`;
    - garbage lines are skipped;
    - empty output → `{total:0, files:[]}`;
    - `changedFilesCommand` refuses a non-sha base and a relative `cwd` (throws);
    - its script contains `git diff --numstat` and `--exclude-standard` and `head -200`;
    - for a `runAs` device it goes through `sudo -n -u`.

- [ ] **Step 2: Watch them fail.** `cd hub && npm test` → FAIL, because these functions do not exist.

- [ ] **Step 3: Implement.**
  - Untracked files: test with `grep -Iq . "$f"` for text, count with `wc -l < "$f"`.
  - Tracked files: use `git diff --numstat -z` and turn it into tab lines, or rely on `core.quotePath=false` with `-c core.quotePath=false` so non-ASCII paths stay readable. Pick one, and make the test fixture match.
  - The route uses `runOnDevice(changedFilesCommand(device, s.cwd, s.baseSha, {hubKeyPath}))` with a 15 s timeout.

- [ ] **Step 4: `cd hub && npm test`** → all pass.

- [ ] **Step 5: Commit** `feat(hub): turn events carry their time, devices carry a character, and a task's changed files can be read`

---

### Task 2: Front end — the four characters

**Files:**
- Modify: `frontend/src/components/Character.tsx` (+ `.module.css` if needed)
- Modify: `frontend/src/lib/api.ts`:
  - `Device.character?: CharacterSpec`;
  - `AgentSession.baseSha?: string | null`;
  - `getChangedFiles(id)`;
  - `startDeviceChat(device, text)`, which is `POST /sessions {device, text}` and returns `AgentSession`.
- Test: `frontend/src/components/Character.test.tsx`

**Interfaces:**
- Produces:
  - `type CharacterKind = 'sprout'|'acorn'|'cloud'|'bean'`
  - `type CharacterColor = … | 'steel' | 'natural'`
  - `interface CharacterSpec { kind: CharacterKind; color: CharacterColor }`
  - `Character({ kind = 'sprout', face, color, size, label })`. `color: 'natural'` means the kind's own palette:
    - acorn: tan body, brown cap;
    - cloud: white to pale blue;
    - bean: lilac;
    - sprout: falls back to butter.
  - `DEFAULT_WORKER: CharacterSpec = {kind:'cloud', color:'steel'}`
  - `getChangedFiles(id): Promise<{total:number; files:{path:string; ins:number|null; del:number|null}[]}>`. It throws `ApiError`; 410 means gone.
- Drawings: port the bodies, the cap, the goggles and the face offsets from `/private/tmp/claude-501/s/449528831196/scratchpad/viz/gen2.py` (the approved drawings). Each kind supports the faces `smile | work | sleep`.

- [ ] **Step 1: Failing tests.**
  - Each kind renders `data-kind=<kind>` on the svg.
  - Two kinds give different `[data-part="body"]` paths.
  - `acorn` has `[data-part="cap"]`, and `bean` has `[data-part="goggles"]`.
  - `color:'steel'` uses the steel gradient (its first stop is `#EEF1F6`).
  - The default kind is `sprout`, so existing callers are unchanged.
- [ ] **Step 2: Watch them fail** (`npx vitest run src/components/Character.test.tsx`).
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `cd frontend && npm test && npm run build` → all pass.
- [ ] **Step 5: Commit** `feat(app): acorn, cloud and bean characters for the workers`

---

### Task 3: Front end — step labels

**Files:**
- Create: `frontend/src/lib/steps.ts`, `frontend/src/lib/steps.test.ts`

**Interfaces:**
- Produces `stepLabel(name: string, input: Record<string, unknown>): string`, following the spec 4.1 table. The rules:
  - **File name:** the basename of the first of `Path | TargetFile | AbsolutePath | file_path | path`.
  - **"고침":** names matching `/write|replace|edit|create_file/i`, and `Edit`, `Write`, `MultiEdit`.
  - **Command:** `CommandLine | command`, cut to 40 characters with `…`.
  - **Search:** `query`.
  - **Hub tool:** `ToolName`.
  - **Anything else:** the raw name.

- [ ] **Step 1: Failing tests.** One assertion per row:
  - `read_file {Path:'/w/r/README.md'}` → `README.md 읽음`
  - `Read {file_path:'src/a.ts'}` → `a.ts 읽음`
  - `replace_file_content {TargetFile:'/x/b.ts'}` → `b.ts 고침`
  - `Edit {file_path:'c.ts'}` → `c.ts 고침`
  - `run_command {CommandLine:'npm test -- --watch=false --reporter=dot --silent'}` → `명령 실행 · npm test -- --watch=false --reporter=dot --…` (40 characters, then `…`)
  - `Bash {command:'ls'}` → `명령 실행 · ls`
  - `search_web {query:'x'}` → `웹 검색 · x`
  - `call_mcp_tool {ToolName:'devices'}` → `허브 도구 · devices`
  - `mystery {}` → `mystery`
  - `read_file {}` → `파일 읽음`
- [ ] **Step 2: Watch them fail.** **Step 3: Implement.** **Step 4:** `npx vitest run src/lib/steps.test.ts` → pass.
- [ ] **Step 5: Commit** `feat(app): Korean step labels for agy and Claude tools`

---

### Task 4: Front end — one chat (delete the console variant)

**Files:**
- Modify: `frontend/src/screens/AgentChat.tsx`, `AgentChat.module.css`
- Test: `frontend/src/screens/AgentChat.test.tsx`. Rewrite the console-only tests (`You`, `Done`, `~4.2s`, tool chips) to the new rendering. Keep every behavior test: history, busy, close, keyboard, approvals, notes.

**Interfaces:**
- Consumes: `stepLabel` (Task 3), `Character` and `CharacterSpec` (Task 2).
- Produces:
  - `AgentChat({ id, sessionId, label, onStatus, onBusy, avatar?, steps?, placeholder? })`. The `variant` prop is removed. Home calls it with none of the three new props: no avatar, sources line, placeholder `메시지`.
    - `avatar?: CharacterSpec`: a 30px character before the first assistant bubble of each turn. Work face while the turn runs.
    - `steps?: boolean`: a turn's tool blocks render as one steps card before its first assistant bubble.
      - Each row: a check, or a gray mark when failed or running; the `stepLabel`; the time `HH:MM` from the block's `at` when present.
      - Tapping a row toggles a 20-line monospace output box.
    - `placeholder?: string`, default `메시지`.
  - Tool blocks keep `at` from the event.
  - Close and status texts become Korean:
    - `DEFAULT_CLOSE_TEXT`: `연결이 끊겼어요. 작업은 계속될 수 있어요. 다시 열면 이어서 보여 드려요.`
    - 4006: `허브의 대화 수가 가득 찼어요. 안 쓰는 대화를 지우고 다시 열어 주세요.`
    - `BUSY_TEXT`: `이미 하고 있는 일이 있어요. 끝나면 다시 말해 주세요.`
    - Terminal status texts: translated in place.
  - Delete: `variant`, `STARTERS`, `Chips` use, `toolCategory`, `toolTarget`, `summarize`, `approvalOnly`, and the `.console`, `.transcript`, `.turn` and `.tool*` CSS.
  - Keep the `[class*="transcript"]` hook used by the keyboard tests, or move those tests to the home list's class.

- [ ] **Step 1: Failing tests (new behavior).**
  - With `steps`: a history of `user`, `tool_use read_file {Path:'/w/README.md'}` with `at`, `tool_result ok`, `assistant`, `result`. It shows `README.md 읽음` and the `HH:MM` of that `at`, and no `Done` text.
  - The same history with no `at` shows the label and no time.
  - Tapping the row shows the tool output.
  - With `avatar={{kind:'acorn',color:'natural'}}`, an `svg[data-kind="acorn"]` is rendered next to the assistant bubble.
  - A busy refusal shows the Korean `BUSY_TEXT`.
  - There is no English text: `queryByText(/You|Done|Failed|Message AI/)` is null.
- [ ] **Step 2: Watch them fail.** **Step 3: Implement, and rewrite the old console assertions.**
- [ ] **Step 4:** `cd frontend && npm test && npm run build` → all pass.
- [ ] **Step 5: Commit** `feat(app): one Companion chat for home, tasks and devices; the console view is gone`

---

### Task 5: Front end — the task screen

**Files:**
- Create: `frontend/src/screens/TaskScreen.tsx`, `TaskScreen.module.css`, `frontend/src/components/Sheet.tsx` (+ css). Sheet is a bottom sheet with a scrim, closed by tapping the scrim or by Escape.
- Modify: `frontend/src/screens/DeviceConsole.tsx`:
  - it becomes a router: with `?session=` it loads that session (`listAgentSessions(device)` then find by id);
  - `repo` → `TaskScreen`; otherwise → `DeviceScreen` (Task 6);
  - it keeps the viewport pin;
  - it owns the full-screen terminal layer, with a close button `닫기`.
- Test: `frontend/src/screens/TaskScreen.test.tsx`; update `DeviceConsole.test.tsx`.

**Interfaces:**
- Consumes: `AgentChat` (Task 4), `getChangedFiles` (Task 2), `Character`, `killAgentSession` (the existing delete).
- Produces: `TaskScreen({ session: AgentSession, device: Device | null, onTerminal: () => void })`.
  - **Header:** back; the title; the line `<repo name> · <device label> · ~<elapsed since createdAt: N분 or N시간>`; `⋯`.
  - **`⋯` sheet:** `작업 지우기`. A second step shows `지우면 하던 일을 멈추고 작업 폴더도 지워요.` with `지우기` and `취소`. On `지우기`: `killAgentSession(id)`, then navigate to `/code`.
  - **Chat:** `AgentChat` with `avatar` = the device's character (default `DEFAULT_WORKER`), `steps`, placeholder `이 작업에 한마디`.
  - **Pills:** `터미널 열기` → `onTerminal`. `바뀐 파일 보기` is shown only when `session.baseSha`.
    - It opens a Sheet that fetches on open.
    - Rows: `path` with `+ins −del` and diff bars (reuse `diffBars` from `Code.tsx`; move it to `lib/` if it is not exported).
    - Footer `외 N개` when `total > files.length`.
    - 410 → `작업 폴더가 없어요.`

- [ ] **Step 1: Failing tests.**
  - The header shows the title and `golf-ai · 작업 공간 · ~3분`, with `createdAt = now − 3 min`.
  - No `바뀐 파일 보기` pill without `baseSha`.
  - With `baseSha`, tapping it lists `README.md` with `+2 −1`, and `외 1개` for `total:2` with one file.
  - A 410 shows `작업 폴더가 없어요.`
  - The delete flow calls `killAgentSession` only after the second tap, then shows `/code`.
  - `DeviceConsole` with `?session=` of a repo session renders `TaskScreen`, with no `Agent`/`Terminal` segmented control.
- [ ] **Step 2: Watch them fail.** **Step 3: Implement.**
- [ ] **Step 4:** `cd frontend && npm test && npm run build` → all pass.
- [ ] **Step 5: Commit** `feat(app): the task screen follows the TASK DETAIL mockup`

---

### Task 6: Front end — the device screen and the machine list

**Files:**
- Create: `frontend/src/screens/DeviceScreen.tsx` (+ css)
- Modify:
  - `frontend/src/screens/AgentSessions.tsx`: restyled as the `이전 대화` list in Korean, rendered inside a Sheet; `Kill` becomes `지우기`; `+ New session` is removed (`새 대화` lives in `⋯`).
  - `frontend/src/screens/Machines.tsx` (+ css)
  - `frontend/src/screens/DeviceConsole.tsx`: device route; `workspace` without a session → `<Navigate to="/code" replace />`.
- Test: `DeviceScreen.test.tsx`; update `Machines.test.tsx` and `AgentSessions.test.tsx`.

**Interfaces:**
- Consumes: `Device.character`, `startDeviceChat`, `listAgentSessions`, `AgentChat`, `Sheet`.
- Produces:
  - **`DeviceScreen({ device: Device, onTerminal })`:**
    - **Header:** back; the 64px character with the device label as its name chip; `⋯` with `새 대화` and `이전 대화`.
    - **The doing line:** `일하는 중이에요` while busy, otherwise empty.
    - **Which session it shows:** the device's newest session with no `repo` and a status other than `exited` or `error`.
      - With none, it shows an empty chat with the Composer.
      - On the first send it calls `startDeviceChat(device.id, text)`, then mounts `AgentChat` on the returned id. The hub already broadcasts the started turn as history (0.15.3).
    - **`새 대화`** clears to that empty state.
    - **`이전 대화`** opens the sheet. Picking an `exited` or `error` session shows its transcript, with a `새 대화로 이어가기` button in place of the composer.
    - **The `터미널 열기` pill** → `onTerminal`.
  - **`Machines`:**
    - Title `기기` with a round `다시 확인` pill.
    - One card. Each row: the 36px `Character` (sleep face when not online), the label, and a status line:
      - online: `켜짐`;
      - online workspace with N running repo sessions (from `listAgentSessions('workspace')`): `작업 N개 도는 중`;
      - offline: `꺼짐 · <reason>`:
        - `asleep` → `잠자는 중`
        - `ssh-closed` → `원격 로그인이 꺼져 있어요`
        - `firewall` → `방화벽에 막혔어요`
        - `not-on-tailnet` → `테일넷에 없어요`
        - `no-address` → `주소가 없어요`
        - others → `연결할 수 없어요`;
      - disabled: `꺼 둠`.
    - Tapping: `workspace` → `/code`; online → `/machines/<id>`; others inert.

- [ ] **Step 1: Failing tests.**
  - **Machines:**
    - rows show the characters (`data-kind`), `켜짐`, `꺼짐 · 잠자는 중` and `꺼 둠`;
    - the workspace row shows `작업 1개 도는 중` and links to `/code`;
    - there is no English (`online`, `Recheck`, `Hub`).
  - **DeviceScreen:**
    - with a live session, the chat mounts on it;
    - with only exited sessions, `startDeviceChat` is not called on open; it is called once on the first send, and the chat mounts on the returned id;
    - `이전 대화` lists the sessions without `repo` only;
    - an exited one shows `새 대화로 이어가기`.
  - **DeviceConsole:** `/machines/workspace` without a session lands on `/code`.
- [ ] **Step 2: Watch them fail.** **Step 3: Implement.** `DeviceConsole` loses `Segmented`, `STATUS` and the English labels.
- [ ] **Step 4:** `cd frontend && npm test && npm run build` → all pass.
- [ ] **Step 5: Commit** `feat(app): the device screen and the machine list in the Companion language, with each worker's character`

---

### Task 7: Docs, version, hub config, review, PR

**Files:**
- `DESIGN.md`:
  - under "The character", a "Worker characters" paragraph: the kinds, the `natural` palette, where each appears, names by role;
  - a decisions-log row for 2026-12-03.
- `VERSION`, `hub/package.json`, `hub/package-lock.json` → `0.16.0`.
- `deploy/README.md`: one line on `"character"` in a `devices.json` entry, with an example for `workspace` (acorn/natural) and `macbook-pro` (cloud/natural).

- [ ] **Step 1: Gate.** `cd hub && npm test`; `cd frontend && npm test && npm run build` → all pass. Commit `chore: 0.16.0`.
- [ ] **Step 2: Final review** (fresh reviewer, whole branch, with the Review Focus above). **Step 3: PR as inoaole. The user merges.**
- [ ] **Step 4: After the merge.**
  - On the hub, add `character` to the `workspace` and `macbook-pro` entries in `devices.json`, editing the hub's file in place without printing hosts or tokens.
  - Deploy.
  - Check `/devices` returns the characters.
  - The user checks on the iPhone: a task chat, the machine list, the device screen, the files sheet, and the keyboard on each.
