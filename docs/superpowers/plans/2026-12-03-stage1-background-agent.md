# 1단계: 뒤에서 도는 에이전트 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gemini 작업이 앱을 닫아도, 허브가 재시작해도 기기의 tmux 안에서 끝까지 돌고, 끝나면 폰에 웹푸시가 오고, 앱을 열면 기록이 다 있다.

**Architecture:** 턴 하나가 기기의 tmux 세션 하나다. 허브는 프롬프트를 기기의 파일로 보내고 `tmux new-session -d`로 `agy`를 띄운 뒤, 출력 로그(`log.ndjson`)를 `tail -F`로 따라 읽는다. 다음 턴은 `--conversation <id>`로 이어간다(0단계 실험 1: 상주 프로세스가 필요 없다). 세션과 대화 기록, 로그를 어디까지 읽었는지는 SQLite에 있어서 허브가 재시작하면 그 자리부터 다시 읽는다. 턴이 끝나면 `web-push`로 푸시 한 번.

**Tech Stack:** Node 20, `better-sqlite3`, `ws`, `web-push`(새 의존성), tmux, `agy` 1.5.22, React + `vite-plugin-pwa`, `node --test`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` (6절 "1. 뒤에서 도는 에이전트", 8절 실험 결과, 9절)

**Issue:** #17 · **Branch:** `feat/background-agent` · **Version after merge:** `0.11.0`

## 미리 확인한 사실 (2026-12-03, 이 맥북, `agy` 1.5.22)

- `agy --input-format stream-json --output-format stream-json --model M --mode accept-edits < turn.in`은 stdin이 끝나면 턴 하나를 마치고 종료 코드 0으로 끝난다.
- 같은 명령에 `--conversation <id>`를 붙이면 앞 턴을 기억한다. `result` 이벤트에 `conversation_id`가 있다.
- `result.duration_seconds`는 대화 전체의 누적이다(두 번째 턴 실제 13초에 16.4). 턴 시간으로 쓰지 않는다.
- 허용 규칙이 없으면 셸 명령은 자동 거부된다(8절 실험 3). 이 단계는 그대로 둔다(아래 Global Constraints).

## Global Constraints

- 브랜치 `feat/background-agent`, PR 본문 `Closes #17`, squash 병합. GitHub 작업은 `inoaole` 계정(`gh auth switch --user inoaole && gh api user --jq .login`). 끝나면 기본 계정으로 되돌린다.
- 레포는 공개다. 비밀, 실제 호스트명, tailnet 주소, VAPID 개인키를 커밋하지 않는다. `git add`는 경로를 하나씩.
- 작업자 권한은 지금과 같다: `--mode accept-edits`, `--settings`의 허용 규칙 없음(스펙 6절 1: "지금과 같은 권한"). 그래서 작업자는 파일을 읽고 고칠 수 있지만 셸 명령은 못 돌린다. 승인과 권한은 4단계.
- 이 단계의 푸시는 한 종류: 작업 끝남 / 실패. 문구에 이모지 없음.
- 뒤에서 도는 작업은 `provider === 'gemini'` 세션만이다. `claude` 세션은 지금의 `createAgentBridge` 경로를 그대로 쓴다(되돌릴 길, 스펙 6절 0).
- 대상 기기: 허브(`role: 'hub'`)와 MacBook Pro. 둘 다 tmux와 `agy`가 있다.
- 앱 형태는 PWA. 네이티브 작업 없음.
- PR 전 네 곳 테스트: `hub`, `collector`, `frontend`는 `npm test`, `shared`는 `node --test`. `frontend`는 `npx tsc --noEmit -p .`도.
- 마지막 커밋에서 `VERSION`과 `hub/package.json`(+lock)을 `0.11.0`으로.

## 정한 것 (스펙 9절)

- **테이블:** `agent_sessions`, `transcript_events`, `push_subs`. `approvals`, `settings`는 이 단계에 없다.
- **기기 쪽 파일:** `$HOME/.cloud-claude/agent/<sessionId>/` 안에 `turn.in`(이번 턴 입력 한 줄), `log.ndjson`(모든 턴의 출력, 이어 붙임), `err.log`. 회전하지 않는다. 세션을 지우면 폴더째 지운다.
- **tmux 세션 이름:** `cc-<sessionId>`. 턴이 끝나면 명령이 끝나면서 tmux 세션도 사라진다.
- **턴 끝 표시:** 감싼 명령이 `agy` 종료 뒤 `{"cc_exit":<code>}` 한 줄을 로그에 붙인다.
- **서비스워커:** `injectManifest`로 바꾸지 않고 `workbox.importScripts: ['push-sw.js']`로 푸시 핸들러만 얹는다.

## Review Focus

1. **턴 도중 허브 재시작.** 다시 읽기 시작한 지점부터 이어지고, 이미 보낸 이벤트가 두 번 쌓이거나 빠지지 않아야 한다. Gemini 변환기는 상태가 있어서 턴 시작부터 다시 먹이되 저장된 지점 뒤의 출력만 내보낸다. Task 3 테스트가 잡는다.
2. **기기가 꺼지거나 `agy`가 죽어 `cc_exit`가 안 온다.** 영원히 "하는 중"이면 안 되고 실패 푸시가 와야 한다. Task 3의 생존 확인 테스트.
3. **프롬프트에 따옴표, `$(...)`, 줄바꿈, 한글.** 프롬프트는 ssh의 stdin으로만 가고 명령 문자열에 들어가지 않는다. Task 2 테스트.
4. **같은 세션을 두 화면에서 열고 하나가 느리다.** 느린 소켓만 끊기고 다른 쪽과 작업은 계속된다. Task 3 테스트.
5. **만료된 푸시 구독(404/410).** 지워지고 나머지 구독에는 그대로 간다. Task 5 테스트.

---

### Task 1: 세션과 대화 기록을 SQLite로

**Files:**
- Modify: `hub/src/db.js` (`openDb`의 `CREATE TABLE` 묶음)
- Rewrite: `hub/src/sessions.js`
- Modify: `hub/src/sessions.test.js`, `hub/src/agent.test.js:6` 와 `transcriptHarness`, `hub/src/server.js` (import와 사용처)

**Interfaces:**
- Produces: `createSessionStore(db)` → `{ create({deviceId, cwd, title, provider, model}), get(id), list(deviceId?), setStatus(id, status), update(id, patch), remove(id), append(sessionId, event), read(sessionId), running() }`.
  - 세션 객체: `{ id, deviceId, kind: 'agent', title, cwd, provider, model, status, conversationId, logOffset, turnOffset, turnStartedAt, createdAt }`.
  - `update(id, patch)`는 `status`, `conversationId`, `logOffset`, `turnOffset`, `turnStartedAt`만 받는다.
  - `running()`은 `status === 'running'`인 세션 목록.
  - `append`/`read`는 지금의 `appendEvent`/`getTranscript`와 같은 규칙: `assistant_delta`는 저장하지 않음, 세션당 최근 500개, `output`·`text`는 4096자에서 자르고 `\n… (truncated in transcript)`.

테이블:
```sql
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, title TEXT NOT NULL, cwd TEXT,
  provider TEXT NOT NULL, model TEXT, status TEXT NOT NULL, conversation_id TEXT,
  log_offset INTEGER NOT NULL DEFAULT 0, turn_offset INTEGER NOT NULL DEFAULT 0,
  turn_started_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS transcript_events (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
);
```

- [ ] **Step 1: 테스트를 스토어 API로 옮긴다**

`sessions.test.js`의 12개 테스트를 `const s = createSessionStore(openDb(':memory:'))`로 바꾼다(검사 내용은 그대로). 새 테스트 둘:

```js
test('sessions and transcripts survive reopening the database file', () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'cc-')), 't.db');
  const a = createSessionStore(openDb(file));
  const s = a.create({ deviceId: 'hub', provider: 'gemini', model: 'm' });
  a.append(s.id, { type: 'user', text: 'hi' });
  a.update(s.id, { status: 'running', logOffset: 42, conversationId: 'c' });
  const b = createSessionStore(openDb(file));
  assert.equal(b.get(s.id).logOffset, 42);
  assert.equal(b.get(s.id).conversationId, 'c');
  assert.deepEqual(b.read(s.id), [{ type: 'user', text: 'hi' }]);
  assert.deepEqual(b.running().map((x) => x.id), [s.id]);
});

test('update ignores fields it does not own', () => {
  const st = createSessionStore(openDb(':memory:'));
  const s = st.create({ deviceId: 'hub' });
  st.update(s.id, { deviceId: 'other', title: 'x', logOffset: 7 });
  assert.equal(st.get(s.id).deviceId, 'hub');
  assert.equal(st.get(s.id).logOffset, 7);
});
```

`agent.test.js`의 `transcriptHarness`는 `const store = createSessionStore(openDb(':memory:'))`를 만들고 `transcript: { append: store.append, read: store.read }`를 넘기며, 테스트 안의 `appendEvent('session-1', …)`/`getTranscript('session-1')`은 `store.append`/`store.read`로 바꾼다. 하네스가 `store`를 돌려준다.

- [ ] **Step 2: 실패 확인**

Run: `cd hub && node --test src/sessions.test.js`
Expected: FAIL, `createSessionStore` is not exported.

- [ ] **Step 3: `openDb`에 테이블 둘, `sessions.js`를 `createSessionStore(db)`로**

순서는 `transcript_events.seq` 오름차순. 500개를 넘으면 같은 트랜잭션에서 가장 오래된 것부터 지운다. `remove(id)`는 두 테이블에서 모두 지운다. 모듈 수준 `Map`과 `_clear`는 없앤다.

`server.js`: `const store = createSessionStore(db)`를 `db` 바로 아래에 두고, 지금의 `createAgentSession`, `listAgentSessions`, `getAgentSession`, `removeAgentSession`, `setAgentStatus`, `appendEvent`, `getTranscript` 사용처를 `store.*`로 바꾼다. 부팅할 때 `claude` 세션 중 `starting`·`running`·`idle`인 것은 `exited`로 바꾼다(자식 프로세스는 허브와 함께 죽었다).

- [ ] **Step 4: 통과 확인**

Run: `cd hub && npm test`
Expected: 실패 0. 테스트 수는 320 + 2.

- [ ] **Step 5: Commit**

```bash
git add hub/src/db.js hub/src/sessions.js hub/src/sessions.test.js hub/src/agent.test.js hub/src/server.js
git commit -m "feat(hub): keep agent sessions and transcripts in SQLite"
```

---

### Task 2: 기기에서 돌릴 명령 만들기

**Files:**
- Modify: `hub/src/agent.js` (`buildAgentCommand`의 기기별 분기를 꺼낸다)
- Create: `hub/src/worker-commands.js`, `hub/src/worker-commands.test.js`

**Interfaces:**
- Produces (in `agent.js`): `deviceCommand(device, inner, opts = {}) → { file, args }`. 지금 `buildAgentCommand`의 `role === 'hub'` / `tailscale-ssh` / ssh 세 갈래를 그대로 옮긴 것이고, `buildAgentCommand`는 이것을 부른다. `opts.hubKeyPath`만 쓴다.
- Produces (in `worker-commands.js`), 모두 `{ file, args }`를 돌려주고 잘못된 입력에는 throw:
  - `startTurnCommand(device, session, opts)` — stdin으로 받은 한 줄을 `turn.in`에 쓰고 tmux로 턴을 띄운다.
  - `tailCommand(device, sessionId, offset, opts)` — `tail -c +<offset+1> -F <log>`.
  - `aliveCommand(device, sessionId, opts)` — `alive` 또는 `gone` 한 줄을 출력한다.
  - `stopCommand(device, sessionId, opts)` — `tmux kill-session -t cc-<id>`, 세션이 없어도 종료 코드 0.
  - `removeCommand(device, sessionId, opts)` — stop과 같고 그 뒤 폴더를 지운다.
  - `WORKER_EXIT_KEY = 'cc_exit'`

검증: 세션 id `/^[A-Za-z0-9_-]{8}$/`(지금 `crypto.randomBytes(6).toString('base64url')`), conversation id `/^[0-9a-f-]{36}$/`, 모델은 지금의 `/^[a-zA-Z0-9_.-]+$/`, cwd는 `assertCwd`, offset은 0 이상의 정수.

`startTurnCommand`가 기기에서 실행하는 내용(`inner`):
```sh
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
d="$HOME/.cloud-claude/agent/<id>"; mkdir -p "$d" && cat > "$d/turn.in" && \
tmux new-session -d -s cc-<id> <sq(script)>
```
`script`(tmux 안의 셸이 돌린다):
```sh
export PATH=…같은 줄…; d="$HOME/.cloud-claude/agent/<id>"; [cd <sq(cwd)> &&] \
agy --input-format stream-json --output-format stream-json --model <model> --mode accept-edits \
  [--conversation <cid>] < "$d/turn.in" >> "$d/log.ndjson" 2>> "$d/err.log"; \
echo "{\"cc_exit\":$?}" >> "$d/log.ndjson"
```

- [ ] **Step 1: 실패하는 테스트**

```js
const hub = { id: 'hub', role: 'hub' };
const mac = { id: 'mac', sshUser: 'dev', sshHost: 'mac.example', connect: 'ssh' };
const session = { id: 'Ab3_-xYz', cwd: '/tmp/work', model: 'gemini-4-neon-high', conversationId: null };

test('the prompt never appears in the command: it travels on stdin', () => {
  const { file, args } = startTurnCommand(hub, session, {});
  assert.equal(file, 'bash');
  assert.match(args.at(-1), /cat > "\$d\/turn\.in"/);
  assert.match(args.at(-1), /tmux new-session -d -s cc-Ab3_-xYz/);
});

test('a continued turn passes --conversation, a first turn does not', () => {
  assert.doesNotMatch(startTurnCommand(hub, session, {}).args.at(-1), /--conversation/);
  const cid = '09b81b83-45af-40de-b4fc-7de66a735b57';
  assert.match(startTurnCommand(hub, { ...session, conversationId: cid }, {}).args.at(-1), new RegExp(`--conversation ${cid}`));
});

test('the turn script records agy\'s exit code after it ends', () => {
  assert.match(startTurnCommand(hub, session, {}).args.at(-1), /cc_exit/);
});

test('unsafe ids, models, cwds and offsets are refused before anything runs', () => {
  assert.throws(() => startTurnCommand(hub, { ...session, id: 'a;rm -rf' }, {}));
  assert.throws(() => startTurnCommand(hub, { ...session, model: 'm $(x)' }, {}));
  assert.throws(() => startTurnCommand(hub, { ...session, cwd: '/tmp/$(x)' }, {}));
  assert.throws(() => startTurnCommand(hub, { ...session, conversationId: '../x' }, {}));
  assert.throws(() => tailCommand(hub, session.id, -1, {}));
});

test('tail resumes one byte after the stored offset', () => {
  assert.match(tailCommand(hub, session.id, 0, {}).args.at(-1), /tail -c \+1 -F /);
  assert.match(tailCommand(hub, session.id, 512, {}).args.at(-1), /tail -c \+513 -F /);
});

test('a Mac device goes over ssh with one quoted remote string', () => {
  const { file, args } = aliveCommand(mac, session.id, { hubKeyPath: '/k' });
  assert.equal(file, 'ssh');
  assert.match(args.at(-1), /^bash -lc '/);
});

test('the turn script really runs: exit code lands in the log (hub device, fake agy)', () => {
  // spawnSync the start command for the hub device with HOME=<tmp> and a PATH whose
  // first entry holds an `agy` shell stub that prints one NDJSON line and exits 3,
  // and a `tmux` stub that runs its last argument with `sh -c` in the foreground.
  // Expect <tmp>/.cloud-claude/agent/<id>/turn.in == the stdin line,
  // and log.ndjson == '<stub line>\n{"cc_exit":3}\n'.
});
```

마지막 테스트는 주석대로 쓴다: 실제 셸 인용이 맞는지 보는 유일한 테스트다. 스텁은 테스트가 임시 폴더에 만든다.

- [ ] **Step 2: 실패 확인**

Run: `cd hub && node --test src/worker-commands.test.js`
Expected: FAIL, 모듈이 없다.

- [ ] **Step 3: `deviceCommand`를 꺼내고 `worker-commands.js`를 쓴다**

`buildAgentCommand`의 기존 테스트가 그대로 통과해야 한다(꺼내기만 한다). `sq`(POSIX 작은따옴표)는 `agent.js`에서 export해 같이 쓴다.

- [ ] **Step 4: 통과 확인**

Run: `cd hub && npm test`
Expected: 실패 0.

- [ ] **Step 5: Commit**

```bash
git add hub/src/agent.js hub/src/worker-commands.js hub/src/worker-commands.test.js
git commit -m "feat(hub): build the tmux turn, tail and stop commands for a device"
```

---

### Task 3: 뒤에서 도는 작업자

**Files:**
- Create: `hub/src/worker.js`, `hub/src/worker.test.js`

**Interfaces:**
- Consumes: Task 1 `store`, Task 2 명령들, `createEventMapper('gemini')`, `wrapUserMessage(text, 'gemini')`, `agentPromptFits(text)`(`agent.js`).
- Produces: `createAgentWorker({ store, run, spawn, notify, now = Date.now, timers = globalThis, livenessMs = 60_000, goneGraceMs = 5_000 })` →
  - `attach(ws, device, session)` — 구독자로 붙인다.
  - `resume(device, session)` — 부팅 때 `running` 세션의 읽기를 다시 시작한다.
  - `stop(device, sessionId)`, `remove(device, sessionId)` — 둘 다 Promise.
  - `closeAll()` — 읽기 프로세스를 모두 끝낸다(기기의 작업은 그대로 둔다).
- 주입하는 것:
  - `run({ file, args }, stdin?) → Promise<{ code, stdout }>` — 짧은 명령(시작, 생존 확인, 멈춤, 지우기).
  - `spawn({ file, args }) → child` — `tail -F`처럼 오래 도는 읽기. `stdout`에서 `data`, 자식에서 `exit`.
  - `notify({ title, body, url })` — Task 5가 만든다. 실패해도 작업자는 계속 간다.

동작:
- **보내는 메시지**는 지금의 `/agent` 프로토콜 그대로: 붙자마자 `{type:'history', events: store.read(id), running: status === 'running'}`, 그다음 실시간 이벤트(`assistant_delta`, `assistant`, `tool_use`, `tool_result`, `result`, `status`).
- **사용자 입력** `{type:'user', text}`: 이미 `running`이면 그 소켓에만 `{type:'status', state:'busy'}`를 보내고 무시한다. `agentPromptFits`가 거짓이면 1009로 닫는다. 아니면:
  `store.append(user)` → `store.update({status:'running', turnOffset: logOffset, turnStartedAt: now()})` → `run(startTurnCommand, wrapUserMessage(text,'gemini'))` → 성공하면 `tailCommand`(offset = `logOffset`)를 `spawn`. 시작이 실패하면 실패 턴으로 끝낸다(아래).
- **읽기:** `tail`의 출력을 바이트로 쌓아 `\n`(0x0A)에서 자른다. 줄마다 `logOffset`을 그 줄 끝 바이트로 올리고 같은 줄 처리와 함께 `store.update`. 빈 줄과 JSON이 아닌 줄은 오프셋만 올린다.
  - `{"cc_exit":N}` 줄 → 턴 끝(아래).
  - 그 밖의 줄 → 세션의 변환기에 먹이고, 나온 메시지마다 `store.append` + 구독자에게 보낸다. `result`의 `ms`는 `now() - turnStartedAt`으로 바꿔 넣는다(`duration_seconds`는 누적이라 쓰지 않는다). `result`에 `conversation_id`가 있으면 원본 이벤트에서 꺼내 `store.update({conversationId})`.
- **재시작 뒤 이어 읽기(`resume`):** `tailCommand`를 `turnOffset`에서 시작한다. 새 변환기에 턴 시작부터 다시 먹이되, 줄 끝 바이트가 저장된 `logOffset` 이하인 줄의 출력은 내보내지도 저장하지도 않는다. 그다음 바로 생존 확인을 한 번 한다.
- **턴 끝:** `cc_exit`이 왔는데 이 턴에 `result`가 없었으면 `{type:'result', ok:false, ms, text:'The task exited with code N before finishing.'}`를 저장하고 보낸다. 상태는 `idle`. `tail` 자식을 끝낸다. 그리고 `notify`를 한 번:
  - 성공: `{ title: session.title, body: '작업이 끝났어요.', url }`
  - 실패: `{ title: session.title, body: '작업이 실패했어요: ' + text(앞 80자), url }`
  - `url = /machines/<deviceId>?session=<id>`
- **생존 확인:** `running`인 동안 `livenessMs`마다, 그리고 `resume` 직후 `aliveCommand`를 돌린다. `gone`이 나오면 `goneGraceMs` 기다렸다가(남은 `cc_exit`를 읽을 시간) 그때도 `running`이면 `cc_exit`이 없는 실패 턴으로 끝낸다. 문구: `'The task stopped without finishing. The device may have restarted.'` 생존 확인 명령 자체가 실패(기기에 못 붙음)하면 아무것도 하지 않고 다음 주기를 기다린다.
- **멈춤(`{type:'stop'}` 또는 `stop()`):** `stopCommand`를 돌리고, `running`이면 `{type:'result', ok:false, text:'Stopped.'}`로 턴을 끝낸다. 이때는 푸시하지 않는다(내가 멈췄다).
- **느린 구독자:** 보낼 때 `ws.bufferedAmount > 1 MiB`이면 그 소켓만 4005 `client_too_slow`로 닫고 구독에서 뺀다. 다시 붙으면 `history`로 따라잡는다.
- **지우기(`remove`):** 읽기를 끝내고 `removeCommand`를 돌리고, 열린 소켓을 1000으로 닫는다. 스토어에서 지우는 것은 서버가 한다.

ponytail: 동시 실행 턴 수에 상한을 두지 않는다. 턴은 기기에서 돌고 허브에는 턴마다 ssh `tail` 하나만 남는다. 허브 메모리가 문제가 되면 `config.relayLimits.agent`로 막는다.

- [ ] **Step 1: 가짜 `run`/`spawn`/`timers`로 실패하는 테스트**

`agent.test.js`의 `FakeClock`, `FakeWs`를 쓰거나 같은 모양으로 둔다. 가짜 `spawn`은 `stdout`이 `EventEmitter`인 자식을 돌려주고 테스트가 `emit('data', Buffer)`로 로그를 흘린다. Gemini 줄은 0단계에서 본 모양: `{"event":"step_update","step_update":{"step_index":0,"step_type":"agent_response","state":"DONE","text_delta":"hi"}}`, `{"event":"result","result":{"status":"SUCCESS","response":"hi","conversation_id":"<uuid>","duration_seconds":16.4}}`.

```js
test('a message starts a turn on the device with the prompt on stdin');
  // run called once with startTurnCommand's {file,args} and stdin === wrapUserMessage('go','gemini');
  // then spawn called with tailCommand at offset 0; status 'running'; transcript [user]
test('log lines become chat events, the transcript, and the stored offset');
  // after emitting two lines: subscriber got assistant + result; store.read has user, assistant, result;
  // logOffset === total bytes of both lines
test('a result line saves the conversation id for the next turn');
test('result.ms is measured by the hub, not taken from duration_seconds');
  // turnStartedAt 1000, clock 4000 at result → ms 3000
test('cc_exit ends the turn: idle, tail killed, one push with the session title');
test('cc_exit with no result records a failed turn and pushes the failure');
test('a second message while a turn runs is refused with status busy');
test('a line split across two chunks, with multibyte text, is read once and counted in bytes');
test('Review Focus 1: resume after a restart replays nothing already stored and loses nothing after it');
  // store a session mid-turn: turnOffset 0, logOffset = bytes of line 1 (already stored as assistant 'a').
  // resume → tail spawned at offset 0; emit lines 1 and 2 → only line 2's events are stored/sent.
  // The Gemini DONE step that spans both lines still produces its full text.
test('Review Focus 2: device gone and no cc_exit → failed turn and a push after the grace');
test('Review Focus 2: a liveness check that cannot reach the device changes nothing');
test('Review Focus 4: a slow subscriber is dropped with 4005, the other keeps receiving');
test('stop kills the tmux session, ends the turn as Stopped, and does not push');
test('a failed start (run exits non-zero) ends the turn as failed and pushes');
test('notify throwing does not stop the worker');
```

각 테스트의 검사 내용은 이름 아래 주석과 위 "동작"에 적힌 값 그대로다.

- [ ] **Step 2: 실패 확인**

Run: `cd hub && node --test src/worker.test.js`
Expected: FAIL, 모듈이 없다.

- [ ] **Step 3: `createAgentWorker` 구현**

- [ ] **Step 4: 통과 확인**

Run: `cd hub && npm test`
Expected: 실패 0.

- [ ] **Step 5: Commit**

```bash
git add hub/src/worker.js hub/src/worker.test.js
git commit -m "feat(hub): run Gemini turns in device tmux and follow their logs"
```

---

### Task 4: 서버에 붙이기

**Files:**
- Modify: `hub/src/server.js` (`/agent` 업그레이드, `DELETE /sessions/:id`, 부팅, 종료)

**Interfaces:**
- Consumes: Task 1 `store`, Task 3 `createAgentWorker`, Task 2 `deviceCommand`의 `{file,args}` 모양.
- Produces: 동작만. 다음 Task가 `notify`를 채운다(이 Task에서는 `notify: () => {}`).

- [ ] **Step 1: 연결**
  - `run`: `execFile(file, args, { timeout: config.ptyLimits.connectMs, maxBuffer: 1 MiB })`, `stdin`이 있으면 자식 stdin에 쓰고 닫는다. `{ code, stdout }`로 resolve(실패해도 reject하지 않는다).
  - `spawn`: `spawn(file, args, { env: process.env, detached: true })`.
  - `/agent` 업그레이드: `session.provider === 'gemini'`이면 `worker.attach(ws, device, session)`, 아니면 지금의 `bridgeAgent`.
  - `DELETE /sessions/:id`: gemini면 `await worker.remove(device, id)` 뒤 `store.remove(id)`. 기기를 못 찾아도 스토어에서는 지운다.
  - 부팅: `loadDevices` 뒤 `store.running()` 중 gemini 세션마다 `worker.resume(device, session)`. 기기가 목록에 없으면 실패 턴으로 끝내지 말고 `error` 상태로만 둔다.
  - 종료 핸들러의 `closeAll`에 `worker.closeAll()`을 더한다.

- [ ] **Step 2: 로컬 종단 확인 (이 맥북, 실제 `agy`)**

0단계에서 쓴 방식대로 허브를 임시 포트(`HUB_PORT=18080`)와 임시 `DEVICES_FILE`(`role: "hub"`, `agentProvider: "gemini"`), 임시 `DB_FILE`로 띄우고 스크립트로:
1. PIN 인증 → 세션 생성 → `/agent`에 붙어 `Reply with exactly: one`.
2. `result`가 오기 전에 소켓을 닫고 **허브 프로세스를 SIGTERM으로 끝낸 뒤 다시 띄운다.**
3. 다시 붙는다. 기대: `history`에 `user`, `assistant`(`one`), `result`가 한 번씩. `tmux ls`에 `cc-…`가 없다.
4. 두 번째 메시지 `What word did you just reply with?` → 답에 `one`(대화가 이어짐).
5. 세션 삭제 → `$HOME/.cloud-claude/agent/<id>`가 없다.

Expected: 위 다섯이 모두 맞는다. 결과를 PR 본문에 적는다.

- [ ] **Step 3: 테스트와 Commit**

Run: `cd hub && npm test`
Expected: 실패 0.

```bash
git add hub/src/server.js
git commit -m "feat(hub): route Gemini sessions to the background worker and resume them on boot"
```

---

### Task 5: 웹푸시

**Files:**
- Create: `hub/src/push.js`, `hub/src/push.test.js`, `frontend/public/push-sw.js`, `frontend/src/screens/Settings.test.tsx`
- Modify: `hub/src/db.js`, `hub/src/config.js`, `hub/src/server.js`, `hub/package.json`(`web-push`), `.env.example`, `frontend/vite.config.ts`, `frontend/src/lib/api.ts`, `frontend/src/screens/Settings.tsx`, `frontend/src/screens/DeviceConsole.tsx`, 해당 테스트

**Interfaces:**
- Produces (hub): `createPusher({ db, send, audit })` → `{ subscribe(sub), notify({ title, body, url }) }`.
  - `send(subscription, payloadString)`은 `web-push`의 `sendNotification`(테스트에서는 가짜).
  - `subscribe`는 `{ endpoint, keys: { p256dh, auth } }`만 받는다. `endpoint`는 `https:`이고 2048자 이하, 키는 문자열 512자 이하. 아니면 throw.
  - `notify`는 모든 구독에 보내고, `statusCode`가 404나 410인 구독은 지운다. 다른 실패는 `audit('push_error', { status })`만. 끝까지 throw하지 않는다.
- Produces (routes): `GET /api/push/key` → `{ key }`(VAPID 공개키, 없으면 `{ key: null }`), `POST /api/push/subscribe` → 204. 둘 다 `requireAuth`.
- Produces (frontend): `getPushKey(): Promise<string | null>`, `savePushSubscription(sub: PushSubscriptionJSON): Promise<void>`.

테이블: `CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, keys TEXT NOT NULL, created_at INTEGER NOT NULL)`.

설정: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`(기본 `https://github.com/inoaole/cloud-claude`). 키가 없으면 푸시를 끄고 부팅 때 경고 한 줄. 키는 `npx web-push generate-vapid-keys`로 만들어 허브의 `.env`에만 둔다.

- [ ] **Step 0: 실험 먼저 (스펙 8절 두 번째 행, 30분)**

나머지를 쓰기 전에 이 Task의 hub 부분과 서비스워커, 설정 화면 버튼만으로 허브에 올려 폰에서 구독하고 테스트 푸시 한 번(`node -e`로 `notify` 호출)을 받아본다. 폰 확인은 사용자가 한다. **안 오면 멈추고** 사용자에게 알린다(대안: 텔레그램 봇). 결과를 설계 문서 8절 표의 "결과" 칸에 적는다.

- [ ] **Step 1: 실패하는 테스트**

```js
test('subscribe stores one row per endpoint and replaces keys on resubscribe');
test('subscribe refuses http endpoints, oversized endpoints and missing keys');
test('Review Focus 5: a 410 subscription is deleted and the others still get the push');
test('a 500 from one push service is logged with its status only, nothing is deleted');
test('notify sends {title, body, url} as one JSON payload');
```
프런트:
```ts
it('Settings offers notifications and saves the subscription after permission is granted');
  // stub Notification.requestPermission → 'granted', navigator.serviceWorker.ready.pushManager.subscribe → fake
  // expect savePushSubscription called with the fake's toJSON()
it('Settings says notifications need the Home Screen app when PushManager is missing');
it('DeviceConsole opens the session named in ?session= directly');
```

- [ ] **Step 2: 실패 확인**

Run: `cd hub && node --test src/push.test.js` 와 `cd frontend && npx vitest run src/screens/Settings.test.tsx src/screens/DeviceConsole.test.tsx`
Expected: FAIL.

- [ ] **Step 3: 구현**
  - `push.js`, 테이블, 설정, 두 라우트. `server.js`에서 `notify: pusher.notify`를 Task 3 작업자에 넘긴다.
  - `push-sw.js`: `push` → `self.registration.showNotification(title, { body, data: { url } })`, `notificationclick` → 열린 창이 있으면 그 창을 `url`로 보내 focus, 없으면 `clients.openWindow(url)`.
  - `vite.config.ts`의 `workbox`에 `importScripts: ['push-sw.js']`.
  - `Settings.tsx`에 `Group header="Notifications"`, `Cell title="Task finished"`. 누르면 권한 요청 → 구독 → 저장. 상태 값: `On`, `Off`, `Blocked`, `Needs Home Screen app`. 이모지 없음.
  - `DeviceConsole.tsx`: `?session=<id>`가 있으면 처음부터 그 세션의 `AgentChat`을 연다.

- [ ] **Step 4: 통과 확인**

Run: `cd hub && npm test`, `cd frontend && npm test && npx tsc --noEmit -p .`
Expected: 실패 0, tsc 통과.

- [ ] **Step 5: Commit**

```bash
git add hub/src/push.js hub/src/push.test.js hub/src/db.js hub/src/config.js hub/src/server.js hub/package.json hub/package-lock.json .env.example \
  frontend/public/push-sw.js frontend/vite.config.ts frontend/src/lib/api.ts frontend/src/screens/Settings.tsx frontend/src/screens/DeviceConsole.tsx \
  frontend/src/screens/Settings.test.tsx frontend/src/screens/DeviceConsole.test.tsx
git commit -m "feat: push a notification when a background task finishes or fails"
```

---

### Task 6: 화면이 다시 보이면 다시 붙기

**Files:**
- Modify: `frontend/src/screens/AgentChat.tsx`, `frontend/src/screens/AgentChat.test.tsx`

**Interfaces:**
- Consumes: Task 3의 `history`(대화 전체, 항상 최신)와 `{type:'status', state:'busy'}`.

- [ ] **Step 1: 실패하는 테스트**

```ts
it('reopens the socket when the page becomes visible after a close');
  // emitClose(1006) → set document.visibilityState 'visible' and dispatch 'visibilitychange'
  // → a second WebSocket is constructed
it('does not open a second socket when one is already open');
it('history on a reconnect replaces stale turns instead of being ignored');
  // turn 'go' on screen marked failed by the close; reconnect; history [user go, assistant done, result ok]
  // → one turn, status Done, text 'done'
it('a busy status re-enables nothing and shows that a task is already running');
```

- [ ] **Step 2: 실패 확인**

Run: `cd frontend && npx vitest run src/screens/AgentChat.test.tsx`
Expected: 새 테스트 넷 FAIL.

- [ ] **Step 3: 구현**
  - `visibilitychange`에서 `document.visibilityState === 'visible'`이고 `wsRef.current`가 없으면 `connectRef.current()`. 컴포넌트가 내려가면 리스너를 뗀다.
  - `HYDRATE`는 지금 "빈 대화일 때만"이다. 항상 이벤트로 새로 만들어 바꾼다(허브의 기록이 진실이다). 지금 테스트 `history does not duplicate turns already on screen`는 그대로 통과해야 한다.
  - `busy`: `TERMINAL_STATUS_TEXT`와 별개로 `'A task is already running in this chat.'`를 빈 대화 안내 자리나 턴 아래에 잠깐 보여준다. 문구는 이것 하나.

- [ ] **Step 4: 통과 확인**

Run: `cd frontend && npm test && npx tsc --noEmit -p .`
Expected: 실패 0.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/screens/AgentChat.tsx frontend/src/screens/AgentChat.test.tsx
git commit -m "feat(frontend): reconnect the agent chat when the app comes back"
```

---

### Task 7: 배포 문서, 버전, 실기기 확인

**Files:**
- Modify: `deploy/README.md`, `VERSION`, `hub/package.json`, `hub/package-lock.json`, `hub/src/sessions.js` 머리 주석

- [ ] **Step 1: 문서와 버전**
  - `deploy/README.md`에 한 절: VAPID 키 만들기와 `.env` 세 줄, `npm install`(`web-push`), 허브와 맥에 `tmux`와 로그인된 `agy`가 있어야 한다는 것, 기기 쪽 폴더 `~/.cloud-claude/agent/`.
  - `sessions.js` 머리 주석을 지금 동작(SQLite, 45초 kill 없음)으로.
  - `printf '0.11.0\n' > VERSION`, `cd hub && npm version 0.11.0 --no-git-tag-version`.

- [ ] **Step 2: 네 곳 테스트**

Run: `(cd hub && npm test) && (cd shared && node --test) && (cd collector && npm test) && (cd frontend && npm test && npx tsc --noEmit -p .)`
Expected: 모두 실패 0.

- [ ] **Step 3: Commit, 푸시, PR**

```bash
git add deploy/README.md VERSION hub/package.json hub/package-lock.json hub/src/sessions.js
git commit -m "chore: release 0.11.0 — background agent"
git push -u origin feat/background-agent
gh pr create --base main --title "feat: background agent with push" --body "Closes #17 …(로컬 종단 결과, 폰 확인 목록)"
```

- [ ] **Step 4: 실기기 확인 (사용자)**

`deploy/README.md` 절차로 허브에 올린 뒤, 스펙의 끝난 기준 그대로:
- 폰에서 설정 → Notifications를 켠다.
- 허브 기기와 MacBook Pro 각각에서 Gemini 작업을 하나 시키고 **앱을 닫는다.**
- 작업 도중 허브를 재시작한다: `sudo systemctl restart cloud-claude-hub`.
- 작업이 끝나면 푸시가 온다. 푸시를 누르면 그 대화가 열리고 기록이 다 있다.

통과하면 squash 병합.
