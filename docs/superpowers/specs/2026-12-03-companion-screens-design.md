# B: The task, machine-list and device screens in the Companion language, and characters for the workers

Status: draft, 2026-12-03. Follows `2026-12-03-feedback-round1-design.md` section B. Companion rules: `DESIGN.md`, "Personal Assistant App Language: Companion". Mockup: `2026-12-03-companion-mockup.html` (TASK DETAIL).

## 1. Why

- Only home looks like the Companion design.
- Three screens are still the old English console:
  - opening a task (from the code tab, or right after "맡기기");
  - opening a machine;
  - the machine list.
- The owner wants one look across the app.
- The owner wants the agents told apart at a glance. A coding task or a device must never look like the home assistant, and the workers must not look like each other.

How the owner uses a machine (their words): "자료 같은 거 필요할 때 물어서 가져오는 정도, 파일, 사진 동영상 등등, 혹은 blender 같은 거 다른 GPU 서버에서 해달라고 명령". So a machine screen is a conversation with that machine's worker. It is not a coding screen. Coding runs only in the hub workspace (0.15.0).

## 2. Goals, non-goals, anti-goals

**Goals**
- The task screen follows the approved TASK DETAIL mockup.
- The machine list and the device screen use the same language: Korean, bubbles, white cards, no segmented Agent/Terminal switch.
- Every agent has its own character (section 3).

**Non-goals (later stages)**
- **D:** getting photos and videos from a device onto the phone. This is a new hub capability with its own path-safety design.
- **Line-by-line diff viewer.** "바뀐 파일 보기" shows files and line counts only.
- **Registering a GPU server.** A device entry is added when the owner has one. This design only reserves its character.
- **Stocks** (C).

**Anti-goals**
- **Two chat implementations.** The old `console` variant of `AgentChat` is deleted. A restyled copy would drift again, which is how this feedback happened.
- **English text, "You"/"Done", raw tool chips, or emoji** anywhere on these screens.
- **A character used as decoration.** A character appears only where its agent speaks or is listed (DESIGN.md rule, now per agent).

## 3. Characters

| Agent | Character | Where it lives | Default color |
|---|---|---|---|
| Assistant (home) | sprout (existing) | the hub | owner's choice (Me tab) |
| Coding worker | **acorn**: an acorn body with its cap worn like a hard hat | the `workspace` device | its natural tan and brown |
| MacBook Pro worker | **cloud**: a small cloud | `macbook-pro` | white to pale blue |
| GPU server worker (future) | **bean**: a taller bean with work goggles pushed up | a future device | lilac |

- The three new drawings are the ones the owner approved in the visual companion (`.superpowers/brainstorm/.../worker-new.html`). They follow the same style as the assistant:
  - radial-gradient body;
  - top-left gloss;
  - ground shadow;
  - the same eyes, blush and mouth.
- Each new character has the three faces too: smile, work and sleep. They are drawn as variants of the existing `Face`, moved to fit each body.
- **Assignment.** A device entry in `devices.json` may carry `"character": {"kind": "acorn"|"cloud"|"bean", "color": "<name>"}`.
  - The hub passes it through `GET /devices`.
  - A device without one shows the cloud in a neutral gray. This is the builder's call; it is marked here.
  - The coding worker is the `workspace` device's character.
  - More devices than characters: reuse a kind with another color.
- **Names on screen** come from the agent's role, not a personal name:
  - "코딩 작업자 · <task title>" in a task;
  - the device label ("MacBook Pro") on a device.
  - Only the assistant has a personal name (자비스).
- **DESIGN.md** gets a short "Worker characters" part under "The character" and a decisions-log row for 2026-12-03.

## 4. Screens

### 4.1 Task screen (`/machines/<device>?session=<id>` where the session has a `repo`)

The URL stays the same so push-notification links keep working.

```
‹   golf-ai README 다듬기                  ⋯
    golf-ai · 작업 공간 · ~3분
┌──────────────────────────────┐
│ ✓ README.md 읽음          23:41 │   steps card
│ ✓ README.md 고침 ▮▮▯      23:43 │
└──────────────────────────────┘
(acorn) README 정리했어요. 올려도 될까요?
[approval card, unchanged]
[터미널 열기] [바뀐 파일 보기]
( 이 작업에 한마디                    ↑ )
```

**Header**
- Back, then the task title, then one line: `repo name · device label · ~elapsed`.
- The `⋯` button holds "작업 지우기", with a confirm step inside the sheet (not a browser dialog).

**Conversation**
- It is the home transcript, made character-aware:
  - the user's messages are right bubbles;
  - the worker's text is left bubbles with the worker's 30px character;
  - preparation notes are worker lines.
- The approval card and its updates render as today.
- Failure and stop lines use the home wording ("실패했어요 · …", "멈췄어요").

**Steps card**
- The turn's tool calls are shown as one card of Korean lines: a check, a label, a time.
- Labels:

| Tool (agy / Claude) | Label |
|---|---|
| `read_file` / `Read` | `<file name> 읽음` |
| `write_file`, `replace_file_content` and the like / `Edit`, `Write` | `<file name> 고침` |
| `run_command` / `Bash` | `명령 실행 · <first 40 chars of the command>` |
| `search_web` / `WebSearch` | `웹 검색 · <query>` |
| `call_mcp_tool` | `허브 도구 · <tool name>` |
| anything else | `<tool name>` |

  - A failed step shows a gray mark instead of the check.
  - Tool output is not shown inline. Tapping a step expands its output in a code box (12px, mono, at most 20 lines).
- Tool names seen on the hub so far: `run_command` (`CommandLine`), `read_file` (`Path`), `search_web` (`query`), `call_mcp_tool` (`ToolName`). The edit tool's name and input key must be read from a real transcript when building.

**Pills**
- "터미널 열기": the task terminal, full screen, as today.
- "바뀐 파일 보기": a sheet listing the changed files with added and removed line counts (diff bars as in the code tab).
  - It needs a small hub read: `GET /sessions/:id/files`.
  - The hub runs `git diff --numstat <baseSha>` (plus untracked files) in the task's folder, as the device's user, and returns `[{path, ins, del}]`.
  - It is read-only, like the existing head command. Builder's call on caching.
  - Before the clone exists (no `baseSha`), the pill is hidden.

**Composer**
- Placeholder "이 작업에 한마디".
- While a turn runs, the send button becomes stop. This is the home composer's behavior.

### 4.2 Machine list (`/machines`)

```
기기                              [다시 확인]
┌──────────────────────────────────┐
│ (cloud)  MacBook Pro      켜짐 · 방금 │
│ (acorn)  작업 공간        작업 1개 도는 중 │
│ (gray)   Mac mini          꺼짐       │
└──────────────────────────────────┘
```

- Title "기기" (27px), with one round pill: "다시 확인".
- One white card. Each row has the character at 36px, the label, and a status line:
  - online: `켜짐`. The workspace shows `작업 N개 도는 중` when tasks run.
  - offline: `꺼짐 · <reason in Korean>`.
  - disabled: `꺼 둠`.
- Off and disabled characters use the sleep face.
- Loading reads `기기를 확인하는 중이에요`. Failure reads `허브에 연결하지 못했어요` with "다시 시도".
- Tapping a row:
  - `workspace` opens the code tab;
  - any other online device opens its device screen;
  - offline rows do nothing.

### 4.3 Device screen (`/machines/<device>`, no session, or a session without `repo`)

- Laid out like home:
  - the round back button;
  - the device's character (64px) with a name chip (the device label), top-center;
  - a `⋯` button with "새 대화" and "이전 대화";
  - one line on what it is doing;
  - the conversation;
  - the dock with the composer.
- A "터미널 열기" pill sits above the composer.
- Opening a device continues its most recent conversation. With none, it starts one on the first message, as the old console did.
- "이전 대화" lists that device's earlier conversations in a sheet (the old `AgentSessions` content, restyled).
- The Agent/Terminal segmented control is removed. The terminal opens full screen and closes back to the conversation.

## 5. How it is built (one sensible way)

- **`AgentChat`.**
  - One variant. The home transcript gains a `speaker: { kind, color, name }` prop. It also gains the steps card and the expandable step output.
  - The console variant, its English strings and `STARTERS` chips are deleted.
  - Home passes the assistant as speaker.
- **`Character`.**
  - It gains `kind: 'sprout' | 'acorn' | 'cloud' | 'bean'` (default `sprout`).
  - It gains a neutral `steel` color.
  - The three new bodies and their face placements are ported from the approved companion drawing.
- **`DeviceConsole`** splits by what it shows:
  - the task layout when the session has a `repo`;
  - the device layout otherwise.
  - It keeps the visual-viewport pin from 0.15.3.
- **Hub:**
  - `character` passes through `GET /devices` (validated: a known kind and a known color; otherwise dropped);
  - `GET /sessions/:id/files` (section 4.1);
  - `devices.json` on the hub gets `character` for `workspace` and `macbook-pro`. This is a config change, not code.

Rejected: restyling the console variant in place. It keeps two chats that drift apart, which is the anti-goal.

## 6. Constraints

- Korean, 해요체, no emoji. Line icons from `components/icons`.
- Colorless chrome with one action blue (`DESIGN.md`).
- The worker (`ccworker`) never sees the GitHub token. The files endpoint runs as the device user, with the path fixed to the task's folder under `workRoot`.
- Gate: `cd hub && npm test`, then `cd frontend && npm test && npm run build`. The owner checks on the iPhone.

## 7. Answers to the builder check (2026-12-03)

These were settled from the code or as the author's call (marked "call"), not by the owner:

1. **Step times.** Stored tool events have no time today; only `user` carries `at`.
   - The hub stamps `at: now()` on every event it stores from a turn (`tool_use`, `tool_result`, `assistant`, `result`). This is one line where the worker stores mapped events.
   - A step shows its time when `at` is present. Older transcripts show steps without times. (call)
2. **Providers.** Workspace tasks run agy (`gemini`). Device conversations on the MacBook run Claude. The steps card is shared by both screens, so both columns of the mapping stay.
3. **Files sheet.** (call)
   - Changed tracked files: `git diff --numstat <baseSha>`.
   - Untracked files: `git ls-files --others --exclude-standard`, counted as added lines (`wc -l`).
   - Binary files show `-`. At most 200 files, then "외 N개".
   - It works while the task's folder exists, whether the task is running, finished or pushed. A deleted task has no folder and no sheet.
   - Nothing in the clone is modified (no `git add -N`).
4. **Device conversation.** (call)
   - Opening a device shows its latest session that has no `repo` and can still take a message (status not `exited` or `error`).
   - Otherwise it shows an empty conversation, and the first message creates a new session. This is the old console's create-on-first-message behavior.
   - "이전 대화" lists the device's sessions without `repo`, newest first. Opening an exited one shows its transcript read-only, with "새 대화로 이어가기".
   - No new hub query is needed: `GET /sessions?device=` already exists. The client filters it.
5. **`/machines/workspace` without a session** redirects to `/code`. Every workspace session has a `repo` (0.15.0), so no device layout ever shows the acorn without a task. (call)
6. **"작업 지우기" on a running task** stops it and removes its folder. This is what `DELETE /sessions/:id` already does. The confirm sheet says so: "지우면 하던 일을 멈추고 작업 폴더도 지워요." (call)
7. **Deep links.** None use a terminal parameter. Pushes and the code tab use `?session=` only, which section 4.1 keeps.

## 8. Left to the builder

- Spacing, step-card density, sheet styling, within DESIGN.md.
- Exact face placement on each new body.
- How "~elapsed" is computed: from the session's `createdAt`, or the first turn.
- Whether the files list is fetched on open or when the pill is tapped (on tap is enough).
