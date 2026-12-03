# 3단계: 내 하루를 아는 비서 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The home assistant answers questions about my day, my stocks, my devices and my tasks from hub data, with each source shown under the answer. It also writes one morning message and sends one push when something changed.

**Architecture:** The hub gets an MCP endpoint, a JSON-RPC `POST /mcp` route inside the existing process, with no new process and no SDK. It carries read-only tools: four over hub data and four fixed verbs on a device (list a folder, read a file, git, processes). The home session's `agy` is the only caller. It may call `mcp(hub/*)`; commands, file writes and URLs are denied by rule. Sources come from the `call_mcp_tool` events already in the transcript. The morning message is built by code from collected facts, written by one `runGemini` call and posted into the home transcript.

**Tech Stack:** Node 20 hub (Express, better-sqlite3, `node --test`), React 18 + Vite frontend (vitest), `agy` 1.5.22.

**Spec:** `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` §6 "3. 내 하루를 아는 비서", §7, §8, §9. Design: `DESIGN.md` Companion section.

## What `agy` showed on 2026-12-03 (this Mac, agy 1.5.22, a throwaway HTTP MCP server)

These results set the plan's choices. Each is cited by number.

1. **Registering a server.** `agy mcp add --header "Authorization: Bearer T" <name> <url>` registers an HTTP server in `~/.gemini/config/mcp_config.json`. It is global, so there is no per-call flag. agy sends `initialize`, `notifications/initialized` and `tools/list`. It also probes `GET /.well-known/oauth-protected-resource[/mcp]`.
2. **The call event.** A call arrives in stream-json as a `tool` step with `tool_name: "call_mcp_tool"` and `tool_info.parameters: { ServerName, ToolName, Arguments }`. On success the step ends `DONE` with `output`. A result with `isError: true` ends `ERROR` with `output` and `error.message`. **The mapper in `gemini.js` handles only `DONE`**, so today an `ERROR` step stays "running".
3. **agy reads a schema file first.** Before calling an MCP tool, agy reads `~/.gemini/antigravity-cli/mcp/<server>/<tool>.json` with `read_file`.
   - An **explicit deny** rule refuses that read, and agy carries on: the turn still answers.
   - With **no rule** at all, a `read_file` is auto-denied and **the turn ends with an empty response**, which the mapper reports as Blocked.
   - When rules conflict, deny wins over allow.
   - So the home session allows `read_file(<home>/.gemini/antigravity-cli/mcp/hub/*)`, denies `command`, `write_file`, `read_url` and `execute_url` explicitly, and adds no `read_file(*)` deny.
4. **Timing.** "맥북 api-server 무슨 브랜치야", answered with one MCP call:
   - `gemini-4-hydrogen-low`: 12.9 s, about the 10-second target.
   - `gemini-4-carbon-low`: 20 s.
   - `gemini-4-neon-low`: about 25 s.
   - `gemini-4-neon-high`: 33 s.
   - A turn with no tool: 7 s.
   - The home session therefore gets its own model, default `gemini-4-hydrogen-low`.
5. **Offline device.** The tool returned `isError` with "Could not reach device mini: it is offline.", and the answer said the device was offline and could not be checked. That is the spec's "못 붙었다고 답한다".

## Global Constraints

- The only LLM is `agy`. `agy` is the agent and hub data reaches it as tools. The hub never orchestrates an LLM (spec §3).
- Hub: 1 GB and tailnet-only. One `agy` at a time on the hub. The morning message never runs while a home turn is running.
- Security boundary unchanged: PIN session, single-use WS token, `spawn(file, args)` / `execFile` only, the device allowlist (`devices.json`, `enabled !== false`).
- The home assistant has only hub MCP tools: no files, no commands, no URLs. Workers may not use the hub MCP (spec §7). Device queries and web access are never open in the same conversation.
- **Paths that must never be read or listed through a device verb:**
  - Directories: `.ssh`, `.gnupg`, `.aws`, `.gemini`, `.claude`, `.kube`, `.docker`, `.config/gh`.
  - File names: `.netrc`, `.npmrc`, `.pypirc`, `.env*`, `*.pem`, `*.key`, `id_*`, `*credential*`, `*secret*`, `*token*`.
  - The check is made on the path **as resolved on the device**, after following symlinks.
- Push stays at the four kinds (spec §7). This stage adds only the morning message, at most one a day.
- Copy:
  - The app's own text is 해요체, short, no emoji, no exclamation marks.
  - Unknown is unknown.
  - Estimates carry `~`.
  - Answers carry provenance (DESIGN.md Honesty rules).
- Tests are `node --test` (hub) and `vitest` (frontend), with no infrastructure. The gate is `cd hub && npm test` and `cd frontend && npm test && npm run build`.
- Repo is public: no secrets, real hostnames, tailnet names or real holdings in code, tests or docs.
- Version 0.13.0 in `VERSION` and `hub/package.json`. Branch `feat/assistant-home`.

## Review Focus

1. **Offline or slow device.** A device query to a device that is asleep or off the tailnet must return "not reachable" quickly, from the tailnet status, without waiting on ssh. It must never hang the turn. (Task 4 test `device tool on an offline device answers without running a command`.)
2. **Secret file through a symlink.** A symlink inside an allowed folder that points into `~/.ssh` must be refused. (Task 3 test `a symlink into .ssh is refused`.)
3. **Morning message across restarts.** The hub restarts at 08:59 and again at 09:01. The morning message must still go out exactly once that day. If nothing changed, it must not go out at all. (Task 6 tests `runs once a day across instances` and `nothing changed: no agy, no post, no push`.)
4. **Bad bearer or malformed JSON-RPC on `/mcp`.** The answer must be 401, or a JSON-RPC error. No tool runs and the hub does not crash. (Task 2 tests.)
5. **Old transcript events.** Home transcripts from stage 2 have `user` events without `at` and no `morning` events. They must still render, with no divider for the turns that lack a time. (Task 7 test `old events without at render without a divider`.)

---

### Task 1: Tool errors close the tool step

**Files:**
- Modify: `hub/src/gemini.js` (the `tool` branch of `createGeminiMapper`)
- Test: `hub/src/gemini.test.js`

**Interfaces:**
- Produces: a `tool` step whose `state` is `'ERROR'` maps to `{ type: 'tool_result', id: 'agy-<index>', ok: false, output }`, once. `output` is `tool_info.output` when present, else `tool_info.error.message`.

- [ ] **Step 1: Write the failing test** `an ERROR tool step ends the tool as failed`. Feed an ACTIVE step for index 4, `tool_name: 'call_mcp_tool'`, parameters `{ ServerName: 'hub', ToolName: 'device_git', Arguments: { device: 'mini', path: '~/api' } }`. Then feed the same step with `state: 'ERROR'`, `tool_info.output: 'Could not reach mini'` and `error: { message: 'Could not reach mini' }`.
  - Expect the outputs to be `tool_use` (with that `input`) and then `tool_result` with `ok: false` and `output: 'Could not reach mini'`.
  - Expect a later `result` event to emit no second `tool_result` for `agy-4`.
- [ ] **Step 2:** `cd hub && node --test src/gemini.test.js`. Expected: FAIL, no `tool_result`.
- [ ] **Step 3:** In the `tool` branch, treat `s.state === 'ERROR'` like `DONE` with `ok: false`.
- [ ] **Step 4:** Re-run. Expected: PASS. Then `npm test` passes.
- [ ] **Step 5:** `git add hub/src/gemini.js hub/src/gemini.test.js && git commit -m "fix(hub): a failed agy tool step ends as failed, not running"`

### Task 2: The MCP endpoint

**Files:**
- Create: `hub/src/mcp.js`
- Create: `hub/src/mcp.test.js`
- Modify: `hub/src/config.js` (`mcpToken: process.env.HUB_MCP_TOKEN || ''`)
- Modify: `hub/src/server.js` (route, plus a 404 for `/.well-known/*` placed before the SPA fallback)
- Modify: `.env.example` (`HUB_MCP_TOKEN=`, with the comment "openssl rand -hex 32; also given to `agy mcp add`, see deploy/README.md")

**Interfaces:**
- Produces: `handleMcp(message, tools) → Promise<object | null>`.
  - `tools` is an array of `{ name, description, inputSchema, call(args) → Promise<{ text: string, isError?: boolean }> }`.
  - It returns a JSON-RPC response object, or `null` for a notification (a message with no `id`).
  - The caller answers HTTP 202 for `null`, else 200 JSON.
- Produces: the route `POST /mcp`, outside `requireAuth`.
  - `Authorization` must equal `Bearer ${config.mcpToken}`, compared with `crypto.timingSafeEqual` on equal-length buffers. Otherwise 401, and also 401 when `mcpToken` is empty.
  - Body parser `express.json({ limit: '64kb' })`, scoped above the global 4 kb one, as `/ingest` is.
  - `GET /mcp` gets 405.
- Methods:
  - `initialize` → `{ protocolVersion: <echo params.protocolVersion or '2025-06-18'>, capabilities: { tools: {} }, serverInfo: { name: 'cloud-claude-hub', version: config.version } }`.
  - `tools/list` → `{ tools: [{ name, description, inputSchema }] }`.
  - `tools/call` → `{ content: [{ type: 'text', text }], isError: Boolean(isError) }`.
    - An unknown tool gives `isError: true` with "Unknown tool: <name>".
    - A thrown `call` gives `isError: true` with "Tool failed: <message>". Every `call` throw is caught.
  - `ping` → `{}`.
  - Any other method → error `-32601`.
  - A non-object message, or one with no string `method` → error `-32600` with `id: null`.

- [ ] **Step 1: Write the failing tests** in `mcp.test.js`:
  - `initialize echoes the protocol version`
  - `a notification gets null`
  - `tools/list lists name, description, inputSchema only`
  - `tools/call returns the tool text`
  - `a throwing tool is an isError result, not a throw`
  - `unknown tool is an isError result`
  - `unknown method is -32601`
  - `garbage is -32600`
- [ ] **Step 2:** `cd hub && node --test src/mcp.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `handleMcp` in `hub/src/mcp.js`. Wire the route in `server.js` with `tools = []` for now; Task 4 fills it in.
- [ ] **Step 4:** Re-run. Expected: PASS. Then run `npm test`.
- [ ] **Step 5:** Smoke the route by hand. Start the hub with `HUB_MCP_TOKEN=x HUB_PORT=8799 node src/server.js` from `hub/`.
  - `curl -s -XPOST localhost:8799/mcp -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'` → 401.
  - The same request with `-H 'Authorization: Bearer x'` → `{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}`.
  - `curl -s -o /dev/null -w '%{http_code}' localhost:8799/.well-known/oauth-protected-resource` → 404.
  - Stop the hub.
- [ ] **Step 6:** `git add hub/src/mcp.js hub/src/mcp.test.js hub/src/config.js hub/src/server.js .env.example && git commit -m "feat(hub): MCP endpoint for the home assistant"`

### Task 3: Fixed device verbs with a path guard

**Files:**
- Create: `hub/src/device-query.js`
- Create: `hub/src/device-query.test.js`

**Interfaces:**
- Consumes: `deviceCommand(device, inner, opts)` and `sq` from `agent.js`.
- Produces: `queryCommand(device, verb, path, opts) → { file, args }`.
  - `verb` is one of `'ls' | 'read' | 'git' | 'ps'`.
  - `path` is ignored for `ps` and required for the others.
  - Throws `Error('bad verb')` or `Error('bad path')`.
- Produces: `queryScript(verb, path) → string`, the inner shell, exported so the test can run it.
- Produces: `DENIED_EXIT = 4`, `NOT_FOUND_EXIT = 3`, `NOT_A_FILE_EXIT = 5`, `READ_CAP = 65536`.
- Path rules:
  - A string of 1–1024 characters with no NUL and no newline.
  - A leading `~/` (or a bare `~`) becomes `"$HOME"/` followed by the `sq`-quoted rest.
  - Everything else is `sq`-quoted as is.
- The script resolves the path first; the verb runs only after the check passes:
  - A directory resolves with `cd -P -- "$p" && pwd`.
  - A file resolves as its parent directory's `cd -P … && pwd` plus `/` plus its basename. A file that is itself a symlink is followed: resolve its target with `readlink`, one level only. If the target is relative, it is relative to the link's directory.
  - A path that does not exist exits 3.
  - The resolved path goes through one shell `case` built from the constraint lists in Global Constraints. A directory matches as `*/<dir>` or `*/<dir>/*`; a file name matches as `*/<pattern>`. A match exits 4, before any verb runs.
- Verbs:

  | verb | runs |
  |---|---|
  | `ls` | `ls -la -- "$r" \| head -200` |
  | `read` | `[ -f "$r" ] \|\| exit 5; head -c 65536 -- "$r"` |
  | `git` | `git -C "$r" status -sb 2>&1 \| head -60; git -C "$r" log -1 --format='%h %s (%cr)' 2>&1` |
  | `ps` | `ps -eo pid,etime,comm \| head -80` (command names only: arguments can hold secrets) |

- [ ] **Step 1: Write the failing tests.** They build a temp `HOME` and run `queryScript` with `execFile('bash', ['-c', script], { env: { HOME: tmp, PATH } })`:
  - `reads a file under ~` gives code 0 and the content.
  - `ls of a folder lists it`
  - `.ssh/id_ed25519 is refused` gives code 4 and no key text on stdout.
  - `a symlink into .ssh is refused`: `~/proj/k → ~/.ssh/id_ed25519`. Code 4, and stdout does not contain the key.
  - `a symlinked folder into .ssh is refused`: `~/s → ~/.ssh`, then `read ~/s/id_ed25519`. Code 4.
  - `.env and *.pem are refused`
  - `missing path exits 3`
  - `read of a folder exits 5`
  - `a quote in the path is data, not shell`: the file `~/a'b` reads fine, and `~/x;touch pwned` gives code 3 with no `pwned` file created.
  - `queryCommand rejects a bad verb and a newline path`
- [ ] **Step 2:** `cd hub && node --test src/device-query.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `hub/src/device-query.js`.
- [ ] **Step 4:** Re-run. Expected: PASS on macOS. The CI on Ubuntu runs it too.
- [ ] **Step 5:** `git add hub/src/device-query.js hub/src/device-query.test.js && git commit -m "feat(hub): read-only device verbs with a resolved-path guard"`

### Task 4: The hub tools

**Files:**
- Create: `hub/src/hub-tools.js`
- Create: `hub/src/hub-tools.test.js`
- Modify: `hub/src/server.js` (pass `createHubTools(...)` to the `/mcp` route)

**Interfaces:**
- Consumes:
  - `handleMcp` tool shape (Task 2).
  - `queryCommand`, `DENIED_EXIT`, `NOT_FOUND_EXIT`, `NOT_A_FILE_EXIT` (Task 3).
  - `buildRollup`, `todayInTz`, `assertDate` (rollup.js); `getNote` (notes.js).
  - `latestFor`, `latestBriefing`, `lastBriefing`.
  - `probeAll`, `readTailnetStatus`, `loadDevices`.
  - `store.list()`; `me.get().homeSessionId`.
- Produces: `createHubTools({ db, store, me, loadDevices, readStatus, probe, run, commandOpts, tz, now }) → tool[]`. The tools are named `timeline`, `stocks`, `devices`, `tasks`, `device_ls`, `device_read`, `device_git` and `device_processes`.
  - `run` is server.js `runOnDevice` (it never rejects and returns `{ code, stdout }`).
  - `probe` is `probeAll`; `readStatus` is `readTailnetStatus`.
- Each tool's description is one English line that says what it returns. Device tools take `{ device: string }` (the device id from `devices`), and all but `device_processes` also take `path: string`.
- Results are text, capped at 16 000 characters with "… (cut)".

  | tool | args | returns |
  |---|---|---|
  | `timeline` | `{ date?: 'YYYY-MM-DD' }`, default today in `tz` | JSON of the rollup without `pulse`, plus `note` |
  | `stocks` | none | JSON of `latestFor(...)`: `state`, `date`, and each check's `ticker`, `price`, `triggered`, `action`, `position` (and `last` when present) |
  | `devices` | none | JSON rows `{ id, label, os, status, reason }` |
  | `tasks` | none | JSON rows `{ id, title, deviceId, status, lastResultOk, turnStartedAt }`, newest first, at most 20, the home session left out |

- Device tools:
  - Look the device up among enabled devices. An unknown id gives `isError` with "Unknown device: <id>. Call devices for the list."
  - Then probe that one device. When the status is not `online`, return `isError` "Could not reach <label> (<id>): <detail>." and do not run anything.
  - Then run `queryCommand`. Exit codes:
    - 255 → `isError` "Could not reach <label> (<id>) over ssh."
    - 4 → `isError` "Refused: that path holds credentials."
    - 3 → `isError` "Not found: <path>."
    - 5 → `isError` "Not a file: <path>."
    - Any other non-zero code → `isError` "Failed (exit <n>)", followed by stdout.
  - `device_read` output containing `\0` → "Binary file, not shown."

- [ ] **Step 1: Write the failing tests** in `hub-tools.test.js`. Use an in-memory `openDb(':memory:')`, a real `createSessionStore` and `createMe`, and fakes for `run` and `probe`:
  - `timeline returns today's note`
  - `tasks leaves the home session out`
  - `device tool on an offline device answers without running a command`: `probe` → offline, `run` is never called, `isError`, and the text includes "Could not reach".
  - `unknown device names the devices tool`
  - `exit 4 is a refusal`
  - `exit 255 is not reachable`
  - `binary read is not shown`
  - `stocks with no briefing says missing, not zero`: `state: 'missing'`.
- [ ] **Step 2:** `cd hub && node --test src/hub-tools.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `createHubTools`. Wire it in `server.js` as `createHubTools({ db, store, me, loadDevices: () => loadDevices(config.devicesFile), readStatus: readTailnetStatus, probe: probeAll, run: runOnDevice, commandOpts: { hubKeyPath: config.hubKeyPath }, tz: config.tz, now: Date.now })`.
- [ ] **Step 4:** Re-run. Expected: PASS. Then run `npm test`.
- [ ] **Step 5:** `git add hub/src/hub-tools.js hub/src/hub-tools.test.js hub/src/server.js && git commit -m "feat(hub): hub data and device queries as MCP tools"`

### Task 5: The home session runs as the assistant

**Files:**
- Modify: `hub/src/worker-commands.js`
  - `turnScript(session, settings = WORKER_SETTINGS)`.
  - `startTurnCommand(device, session, opts)` passes `opts.settings`.
  - Export `WORKER_SETTINGS`, which adds `deny: ['mcp(*)']`.
  - Export `homeSettings(homeDir)`.
- Modify: `hub/src/worker.js`
  - New options `settingsFor(session) → settingsJson` and `prepare(session, text) → string`.
  - The stored `user` event gets `at: now()`.
  - New method `post(id, evt)`.
- Create: `hub/src/home.js` with `homePrepare` and `HOME_PREAMBLE`.
- Modify: `hub/src/me.js`
  - `ensureHomeSession` uses `config.homeModel`.
  - It moves an existing home session to that model through `store.update(id, { model })`. Add `model` to `UPDATABLE` in `sessions.js`.
- Modify: `hub/src/config.js` (`homeModel: process.env.HOME_AGENT_MODEL || 'gemini-4-hydrogen-low'`)
- Modify: `hub/src/server.js` (pass `settingsFor` and `prepare` for the home session id)
- Tests:
  - `worker-commands.test.js`
  - `worker.test.js`
  - `home.test.js` (new)
  - `me.test.js`
  - `sessions.test.js`

**Interfaces:**
- Produces: `homeSettings(homeDir) → string`, JSON of:
  - `allow: ['mcp(hub/*)', \`read_file(${homeDir}/.gemini/antigravity-cli/mcp/hub/*)\`]`
  - `deny: ['command(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)']`
  - There is no `read_file(*)` deny (result 3).
- Produces: `WORKER_SETTINGS`, today's allow list plus `deny: ['mcp(*)']`.
- Produces: in `createAgentWorker`, `startTurn` follows this order:
  1. `store.append(id, { type: 'user', text, at: now() })`.
  2. `input = prepare(store.get(id), text)`, which may clear `conversationId`.
  3. `s = store.update(id, { status: 'running', … })`.
  4. `run(startTurnCommand(device, s, { ...commandOpts, settings: settingsFor(s) }), wrapUserMessage(input, 'gemini'))`.
- Produces: `worker.post(id, evt)` = `store.append(id, evt)` plus a broadcast to watchers. Used by Task 6.
- Produces: `homePrepare({ me, store, tz, now }) → (session, text) => string`, using settings keys `homeDay` and `homeMorningSeen`:
  - When `homeDay` ≠ today in `tz`, it sets `conversationId` to null and `homeDay` to today. A new day means a new `agy` conversation, which keeps each turn's context and quota small.
  - When `conversationId` is null, it prefixes `HOME_PREAMBLE`, filled with `me.get().name`.
  - When the transcript's newest `morning` event is later than `homeMorningSeen`, it prefixes `"[오늘 아침 네가 먼저 보낸 말]\n<text>\n\n"` and sets `homeMorningSeen` to that event's `at`.
  - It returns `prefix + text`.
- `HOME_PREAMBLE` is exact copy, in Korean, for `agy`:
  `너는 "{name}", 이 사람의 개인 비서다. 한국어 해요체로 짧게 답한다. 이 사람의 하루, 주식, 기기, 작업은 hub 도구로 확인하고, 도구로 확인한 것만 사실로 말한다. 기기에 못 붙었거나 도구가 실패하면 못 했다고 그대로 말한다. 기기 id는 devices 도구로 찾는다. 이모지는 쓰지 않는다.\n\n`

- [ ] **Step 1: Write the failing tests.**
  - `homeSettings allows only hub MCP and its schema files`.
  - `worker settings deny mcp`.
  - `turnScript uses the settings it is given`: the settings string appears `sq`-quoted.
  - worker: `startTurn stores at and sends the prepared input`. The fake `run` captures stdin, and `prepare` is given the session after the user event is stored.
  - worker: `settingsFor picks the settings per session`.
  - worker: `post stores and broadcasts`.
  - home:
    - `first turn of a new day drops the conversation and adds the preamble`
    - `same day keeps the conversation and adds nothing`
    - `an unseen morning message is prefixed once`
  - me: `ensureHomeSession moves the home session to the home model`.
- [ ] **Step 2:** Run each file with `node --test`. Expected: FAIL on the new tests only.
- [ ] **Step 3:** Implement. In `server.js`, `settingsFor` returns `homeSettings(os.homedir())` for `me.get().homeSessionId` and `WORKER_SETTINGS` otherwise, and `prepare` uses `homePrepare(...)` for the home session and returns `text` otherwise.
- [ ] **Step 4:** `cd hub && npm test`. Expected: all pass.
- [ ] **Step 5:** `git add` the files listed above, then `git commit -m "feat(hub): the home session is the assistant — hub tools only, a fresh conversation each day"`

### Task 6: The morning message

**Files:**
- Create: `hub/src/morning.js`
- Create: `hub/src/morning.test.js`
- Modify: `hub/src/agent.js` (`agyUsage(execFn) → Promise<number | null>`)
- Modify: `hub/src/server.js`
  - A 10-minute interval, `unref`'d.
  - A trigger after a successful `POST /api/market/briefing` for today.

**Interfaces:**
- Consumes: `runGemini(prompt, input)` (agent.js); `worker.post` (Task 5); `pusher.notify`; `latestFor`; `buildRollup`; `store.list()`; `probeAll`.
- Produces: `agyUsage(execFn)`. It runs `~/.local/bin/agy usage --json` with a 15-second timeout and returns the smallest `remaining_fraction` among buckets whose `id` contains `weekly`, or `null` on any failure.
- Produces: `gatherMorning({ db, store, homeSessionId, devices, tz, now, since }) → facts`:
  - `facts` has the shape `{ date, tasks: [{ title, ok }], stocks: { state, triggered: [ticker] }, yesterday: { commitCount, sessions }, offline: [label] }`.
  - `tasks` are non-home sessions whose newest `result` came after `since`. Use the `turnStartedAt` of sessions with `status !== 'running'`.
  - `changed(facts)` is true when there are any tasks, any triggered stocks, any offline devices, or `stocks.state !== 'ready'`.
- Produces: `morningText(facts) → string`, the code-only text used when `agy` is not used. Exact copy, with the parts joined by a space:
  - `좋은 아침이에요.`
  - when there are tasks: `밤사이 작업 {n}개가 끝났어요{failed ? ` (실패 ${failed}개)` : ''}.`
  - when stocks are triggered: `손절 규칙에 닿은 종목이 있어요: {tickers}.`
  - when `stocks.state !== 'ready'`: `오늘 주식 브리핑은 아직 못 받았어요.`
  - when devices are offline: `{labels}에 연결이 안 돼요.`
- Produces: `createMorning({ settings: { get, set }, gather, changed, runGemini, usage, post, push, homeBusy, name, tz, now }) → { maybeRun(reason: 'tick' | 'briefing') }`.
  - It runs at most once per KST date, keyed by `morningDate`. The key is written **before** the `agy` call, so a crash cannot run it twice.
  - It does nothing before 06:00 in `tz`.
  - On `'tick'` it waits until 09:00. On `'briefing'` it runs at once, from 06:00.
  - It skips this round, without writing the key, while `homeBusy()` is true.
  - When `!changed(facts)`, it writes the key and stops: no `agy`, no post, no push.
  - When `usage()` is below 0.1 or null, it uses `morningText`. Otherwise it calls `runGemini(MORNING_PROMPT(name), JSON.stringify(facts))`, and a throw falls back to `morningText`.
  - It then calls `post(homeId, { type: 'morning', text, at: now() })` and `push({ title: name, body: text.slice(0, 80), url: '/', sessionId: 'morning' })` once. The `'morning'` session id is not the home id, so the home suppression does not drop it.
  - `MORNING_PROMPT` is fixed copy: `너는 "{name}", 개인 비서다. 아래 JSON은 코드가 모은 오늘 아침의 사실이다. 이것만 근거로 해요체 두세 문장의 첫 인사를 써라. 없는 사실은 지어내지 말고, 못 받은 것은 못 받았다고 써라. 이모지 금지.`

- [ ] **Step 1: Write the failing tests** in `morning.test.js`. Use fake clocks in `Asia/Seoul`, and fake `runGemini`, `post` and `push`:
  - `before 06:00 nothing happens`
  - `tick before 09:00 waits; briefing at 07:10 runs`
  - `runs once a day across instances`: two `createMorning` over the same settings map.
  - `nothing changed: no agy, no post, no push`
  - `low quota uses the code text`
  - `agy failure uses the code text`
  - `busy home turn defers without marking the day`
  - `morningText says unknown stocks as not received`
  - `gatherMorning counts only tasks finished after since and leaves home out`
  - `agyUsage reads the weekly fraction and is null on garbage`
- [ ] **Step 2:** `cd hub && node --test src/morning.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement.
  - In `server.js`, `homeBusy` is `store.get(me.get().homeSessionId)?.status === 'running'`.
  - `since` is the `morningAt` setting, or 24 h ago.
  - The briefing trigger runs only when the posted briefing's `date` is today in `tz`.
- [ ] **Step 4:** `cd hub && npm test`. Expected: all pass.
- [ ] **Step 5:** `git add hub/src/morning.js hub/src/morning.test.js hub/src/agent.js hub/src/server.js && git commit -m "feat(hub): one morning message and one push, only when something changed"`

### Task 7: Sources, the morning message and day dividers in the home chat

**Files:**
- Create: `frontend/src/lib/sources.ts`
- Create: `frontend/src/lib/sources.test.ts`
- Modify: `frontend/src/screens/AgentChat.tsx`
  - The reducer handles `morning` and `at`.
  - `HomeTranscript` hides tool lines, draws the source line and the dividers.
- Modify: `frontend/src/screens/AgentChat.module.css` (`.sources`)
- Test: `frontend/src/screens/AgentChat.test.tsx`

**Interfaces:**
- Consumes: the transcript events `tool_use` (`name: 'call_mcp_tool'`, `input: { ServerName, ToolName, Arguments }`), `tool_result`, `morning { text, at }` and `user { text, at? }`.
- Produces: `sourcesOf(blocks: Block[]) → string[]`.
  - It uses only tool blocks with `name === 'call_mcp_tool'` and `input.ServerName === 'hub'`, in order, without duplicates.
  - Labels:

    | ToolName | label |
    |---|---|
    | `timeline` | `하루 기록` |
    | `stocks` | `주식 브리핑` |
    | `devices` | `기기 상태` |
    | `tasks` | `작업 목록` |
    | `device_ls` | `{device} 폴더` |
    | `device_read` | `{device} 파일` |
    | `device_git` | `{device} git` |
    | `device_processes` | `{device} 프로세스` |
    | anything else | the ToolName |

  - `{device}` is `Arguments.device`.
  - A failed block appends ` (못 봄)`.
- Produces: `Turn.at?: number`. A `user` or `morning` event with `at` sets it.
  - A `morning` event becomes its own turn: `prompt: ''`, one assistant block, `status: 'done'`.
  - `HomeTranscript` draws no "me" bubble when `prompt` is `''` or `'(earlier)'`.
- Produces: `dayLabel(at: number, now: number) → '오늘' | '어제' | 'M월 D일'`, in local time.
  - `HomeTranscript` draws a divider before the first turn of each day that has an `at`.
  - With no turns at all, it keeps the single `오늘`.
  - Turns without `at` get no divider.
- Home view: tool blocks are not drawn as lines. Under a turn's last assistant bubble, when `sourcesOf` is non-empty, it draws `<p className={styles.sources}>출처 · {labels.join(' · ')}</p>`, styled 12px, `var(--t2)` and left-aligned. A turn with no hub tool gets no line (spec: sources come from tool records). The console view is unchanged.

- [ ] **Step 1: Write the failing tests.**
  - `sources.test.ts`:
    - `labels hub tools in order without duplicates`
    - `marks a failed source`
    - `ignores read_file and other servers`
    - `dayLabel says 오늘, 어제, then the date`
  - `AgentChat.test.tsx` (home variant, `history`):
    - `shows 출처 under a hub-tool answer and no tool line`
    - `a morning event renders as an assistant bubble without a prompt`
    - `old events without at render without a divider`
    - `turns on two days get 어제 and 오늘 dividers`
- [ ] **Step 2:** `cd frontend && npx vitest run src/lib/sources.test.ts src/screens/AgentChat.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cd frontend && npm test && npm run build`. Expected: PASS, and the design-rules test still passes.
- [ ] **Step 5:** `git add frontend/src/lib/sources.ts frontend/src/lib/sources.test.ts frontend/src/screens/AgentChat.tsx frontend/src/screens/AgentChat.module.css frontend/src/screens/AgentChat.test.tsx && git commit -m "feat(frontend): sources under answers, the morning message, day dividers"`

### Task 8: "지금 하는 일" and the face come from running tasks

**Files:**
- Modify: `frontend/src/screens/Home.tsx`
- Test: `frontend/src/screens/Home.test.tsx`

**Interfaces:**
- Consumes: `listAllSessions()` (api.ts) and `getMe().homeSessionId` (from the `getHomeSession` session id).
- Produces: `doingLine({ homeBusy, homeStartedAt, tasks, now, night }) → { text: string, busy: boolean }`, exported from Home.tsx for the test. `tasks` are the running non-home sessions.
  - When the home chat is busy: `답을 찾는 중이에요`.
  - With one running task: `{title} 하는 중 · ~{n}분`, where `n = max(1, round((now − turnStartedAt) / 60000))`. When `turnStartedAt` is missing: `{title} 하는 중`.
  - With more than one: `작업 {k}개 하는 중`.
  - At night with nothing running: `지금은 쉬는 중이에요`.
  - Otherwise: `''`.
  - `busy` is true whenever anything is running. The face is `work` when busy, `sleep` at night, and `smile` otherwise.
- `listAllSessions()` is fetched on mount, on the existing 30-second interval and on `visibilitychange` to visible. A failed fetch keeps the last list.

- [ ] **Step 1: Write the failing tests:**
  - `one running task shows its title and minutes`
  - `two running tasks show the count`
  - `a running task opened mid-turn shows its real minutes`: `turnStartedAt` is 22 minutes ago, so the line shows `~22분`. This is the deferred stage 2 minor.
  - `home busy wins`
  - `the home session is not counted as a task`
- [ ] **Step 2:** `cd frontend && npx vitest run src/screens/Home.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cd frontend && npm test && npm run build`. Expected: PASS.
- [ ] **Step 5:** `git add frontend/src/screens/Home.tsx frontend/src/screens/Home.test.tsx && git commit -m "feat(frontend): the home line and face follow running tasks"`

### Task 9: Release 0.13.0 and the done check

**Files:**
- Modify: `VERSION`, `hub/package.json` → `0.13.0`
- Modify: `deploy/README.md`, new section "Assistant tools and morning message (0.13.0)"
- Modify: `.env.example` (`HOME_AGENT_MODEL=gemini-4-hydrogen-low`)

The README section covers:
- `HUB_MCP_TOKEN` in `.env`.
- The one-time `agy mcp add --header "Authorization: Bearer $HUB_MCP_TOKEN" hub http://127.0.0.1:<HUB_PORT>/mcp`, run as `ubuntu`.
- `HOME_AGENT_MODEL`.
- That the morning message needs no cron.
- That workers deny `mcp(*)`.

- [ ] **Step 1:** Bump the versions and write the docs. `git commit -m "chore: release 0.13.0 — the assistant knows my day"`.
- [ ] **Step 2:** Push the branch and open the PR against `main` (inoaole account). CI must be green.
- [ ] **Step 3:** After the user merges, run these on the hub over `ssh hub`:
  1. Add `HUB_MCP_TOKEN` (`openssl rand -hex 32`) to `~/cloud-claude/.env`, after a backup.
  2. Run `./deploy/deploy.sh` from the Mac.
  3. Run the `agy mcp add …` command on the hub.
  4. Check that `agy mcp list` shows `hub enabled`.
- [ ] **Step 4: The done check, on the phone's home tab.**
  - Ask "<a device> <a project> 무슨 브랜치야". Expected:
    - It answers in about 10 s, timed from send to answer.
    - The answer has a `출처 · <device> git` line.
  - Ask about a device that is off. Expected: the answer says it could not reach the device, and the source line reads `(못 봄)`.
  - The next morning: one push and one morning bubble. A quiet morning sends nothing.
  - If the answer comes back empty with Blocked, check the schema path in `homeSettings` against `ls ~/.gemini/antigravity-cli/mcp/` on the hub (result 3).
