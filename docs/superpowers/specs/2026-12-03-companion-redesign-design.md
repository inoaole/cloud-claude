# Companion 개편 설계

2026-12-03 · 대화에서 합의한 내용을 정리한 문서. 화면은 `2026-12-03-companion-mockup.html`,
디자인 규칙은 `DESIGN.md`의 "Personal Assistant App Language: Companion"이 기준이다.

## 1. 의도

cloud-claude를 탭 여섯 개짜리 대시보드에서 **내 개인 비서**로 바꾼다. 앱을 열면 캐릭터가 이미
말을 걸고 있고, 시킨 일은 앱을 닫아도 뒤에서 돌고, 끝나거나 내가 필요하면 알려준다.

Meta Muse나 Pickle을 그냥 쓰지 않는 이유는 하나다. 내가 원하는 능력을 바로 붙일 수 있어야 한다.

실제로 하려는 일은 셋이다.

1. 집에서 일할 때 다른 기기까지 가지 않고 정보를 가져온다 (파일, 상태, 돌고 있는 것).
2. 밖에서 폰으로 코딩을 시킨다. 맡기고, 닫고, 필요할 때만 불린다.
3. 주식을 한눈에 본다.

## 2. 목표 · 비목표 · 실패 조건

**목표**
- 홈이 곧 대화다. 캐릭터, 이름표, "지금 하는 일" 한 줄, 그 아래 하나로 이어지는 대화.
- 시킨 일은 폰 화면과 무관하게 끝까지 돈다. 허브가 재시작해도 살아남는다.
- 되돌릴 수 없는 일은 폰에서 허용해야 실행된다.
- 주식은 첫 화면에서 합계, 봐야 할 종목, 보유 목록이 보인다.
- 탭은 대화 · 코드 · 주식 · 나.

**비목표 (이번 개편에서 안 함)**
- 다른 사용자. 이 앱은 한 명이 쓴다.
- Gmail · 캘린더 연동, 예약 · 결제 같은 바깥 심부름.
- 실시간 시세. 가격은 지금처럼 하루 한 번 아침 브리핑에서 온다.
- 3D 캐릭터. 지금은 음영을 넣은 벡터 그림이다.
- "새로 가르치기"의 실제 동작. 화면에 자리만 두고 구현은 뒤로 미룬다.
- Standing Order(야간 자율 에이전트). Claude 전제로 짠 설계라 보류한다.

**실패 조건 (동작해도 실패로 보는 것)**
- 일하는 중이 아닌데 "하는 중"으로 보이거나, 죽었는데 조용한 날처럼 보인다.
- 비서가 모르는 것을 아는 것처럼 답한다. 기기에 못 붙었으면 못 붙었다고 해야 한다.
- 알림이 잦아서 끄게 된다.
- 화면에 이모지나 색 입힌 틀이 돌아온다.

## 3. 제약

- **LLM은 Antigravity CLI(`agy`) 하나.** Google AI Pro. 약관상 공식 CLI를 headless로 돌리거나
  UI로 감싸는 건 허용, `agy`를 내 에이전트 루프의 모델 프록시로 쓰는 건 금지다. 그래서
  **`agy`가 에이전트**이고 허브 데이터는 도구로 붙인다. 허브가 LLM을 조율하지 않는다.
- **한도.** Pro는 5시간마다 채워지고 주간 상한이 있다(수치 비공개). 주기 작업은 코드로 먼저
  걸러서 바뀐 게 있을 때만 `agy`를 부른다.
- **허브는 1GB, tailnet 전용.** `agy` 세션 하나가 267 MiB RSS다(`deploy/README.md:72`). 그래서
  허브에서는 `agy`를 한 번에 하나만 돌리고, 비서의 턴은 줄을 세운다.
- **디자인.** DESIGN.md Companion 섹션. 이모지 금지, 틀은 무채색, 추정값은 `~`, 출처 표시.
- **보안 경계는 그대로.** PIN 세션, 단기 단일사용 WS 토큰, `spawn(file, args)`만, 기기 allowlist.

## 4. 고려한 접근

### 구조

**A. 허브의 비서 + 기기의 작업자 (선택)**
- 비서는 허브에서 도는 `agy` 하나. 타임라인 · 노트 · 주식 · 기기 조회를 MCP 도구로 받는다.
- 코딩 작업은 해당 기기의 tmux 안에서 `agy`가 돈다. 허브는 로그를 따라 읽는다.
- 쓰기 동작(작업 시작, 올리기 등)은 허브 코드가 승인 행을 만들고 폰이 허용해야 실행한다.
- 얻는 것: 비서가 내 하루를 알고, 작업이 허브 재시작에도 살고, 승인이 프롬프트가 아니라
  코드로 강제된다. 잃는 것: 코딩할 기기마다 `agy` 로그인이 필요하다.

**B. 지금처럼 기기별 `agy`만**
- 가장 적게 고친다. 하지만 비서가 허브 데이터를 모르고, 기기를 먼저 골라야 하고, 작업이
  허브 프로세스의 자식이라 재시작에 죽는다. 세 가지 일 중 1번을 못 한다.

**C. 허브가 LLM을 조율하고 `agy`는 모델로만**
- 약관이 금지하는 형태다. 제외.

### 홈

- **카드 먼저(대시보드)** 는 시안에서 세 번 거부됐다.
- **대화가 홈(선택).** Muse · Pickle과 같은 구조. 브리핑 · 확인 · 주식 요약이 대화 안의 카드다.

## 5. 지금 있는 것과 없애는 것

**쓰는 것**
- `hub/src/agent.js` `buildAgentCommand()`: 기기에서 `agy`를 띄우는 명령. `role: 'hub'`면 SSH
  없이 허브에서 띄운다.
- `hub/src/gemini.js`: `agy`의 NDJSON을 폰 이벤트로 바꾼다. 승인 이벤트는 다루지 않는다.
- `hub/src/brief.js` `runGemini()` · `childEnv()`: 도구를 전부 막은 한 턴짜리 호출. 삭제 전에
  `agent.js`로 옮긴다.
- `hub/src/db.js`: `events`, `notes`, `briefings` 테이블. `hub/src/market.js`: 아침 브리핑.
- `hub/src/devices.js`: 기기 상태와 꺼진 이유. `hub/src/pty.js`: tmux 터미널.

**고장 난 것 (2번 일을 막는 원인)**
- `frontend/src/screens/AgentChat.tsx:215`: 소켓이 닫히면 다시 붙지 않는다. iOS가 앱을 내리면
  소켓이 끊기므로, 돌아왔을 때 화면이 멈춰 있다.
- `hub/src/sessions.js`: 세션과 대화 기록이 메모리에만 있다. 허브가 재시작하면 사라진다.
- 에이전트가 허브 프로세스의 자식이라 SSH가 끊기면 같이 죽는다.
- 푸시가 없다. 끝났는지 알려면 앱을 열어둬야 한다.

**없애는 것**
- Timeline 탭(빈 스텁), Projects 탭과 브리프 러너 · cron, Today 탭, Shell 모드(`CommandChat`).
- 삭제 대상 파일 목록은 CTO 검토에서 나온 것으로, 지우기 전에 import를 다시 확인한다:
  hub `projects.js` `plan.js` `brief.js`와 테스트 셋, `/api/projects*` · `/timeline` 라우트,
  frontend `Projects*` `ProjectTimeline.tsx` `Timeline.tsx` `Today*` `CommandChat*`,
  `deploy/agents/cloud-claude-brief.md`, `projects.example.json`, 허브의 2시간 cron.
- Today의 데이터(`/rollup`, `/note`)는 남긴다. 비서가 "어제 뭐 했지"에 답할 때 쓴다.

## 6. 만드는 순서

한 덩어리가 아니라 다섯이다. 각각 따로 계획하고 따로 병합한다.

### 0. 브랜치 정리와 실험
- `feature/v1-implementation`을 main에 병합한다. 시험 병합 결과 충돌은 `hub/src/agent.js`,
  `hub/src/agent.test.js`, `hub/src/server.js` 세 파일이다.
- 충돌을 푸는 기준: 구조(세션 관리, 수명 주기, 흐름 제어)는 브랜치 것을 쓰고, 그 위에 main의
  제공자 선택(`claude` | `gemini`)과 `gemini.js` 연결을 다시 얹는다. Claude 경로는 되돌릴 길로
  남기고 이번에 지우지 않는다.
- 8절의 `agy` 실험을 이 단계에서 먼저 돌린다. `agy`가 로그인된 이 맥북
  (`~/.local/bin/agy`)에서 돌릴 수 있다. 결과를 이 문서 8절에 적은 뒤 1단계와 3단계 계획을 쓴다.
- **끝난 기준:** main에서 기존 테스트 통과, 폰에서 Gemini 대화 두 턴 왕복, 실험 결과 기록.

### 1. 뒤에서 도는 에이전트
매일 겪는 불편이고 디자인과 무관해서 맨 앞이다.
- 세션과 대화 기록을 SQLite에 저장한다.
- 작업은 기기의 tmux 안에서 돌린다. 허브는 로그를 따라 읽고, 재시작 후 다시 붙는다.
- 화면이 다시 보이면 소켓을 자동으로 다시 연다.
- 웹푸시(VAPID + 서비스워커)를 붙인다. 이 단계에서는 "작업 끝남 / 실패" 한 종류만 보낸다.
  PWA는 이미 폰 홈 화면에 설치돼 있고(`docs/SPRINTS.md` Sprint 0), 서비스워커는
  `vite-plugin-pwa`가 만든다(`frontend/vite.config.ts`).
- 대상 기기는 `agy`가 이미 로그인된 곳부터다: 허브와 MacBook Pro. 다른 기기는 `agy`
  로그인을 한 뒤 같은 방식으로 붙인다.
- 이 단계의 작업자는 지금과 같은 권한(`--mode accept-edits`)으로 돈다. 승인은 4단계에서 붙는다.
- **끝난 기준:** 작업을 시키고 앱을 닫는다. 허브를 재시작한다. 작업이 끝나면 푸시가 오고,
  앱을 열면 기록이 다 있다.

### 2. 새 틀과 주식
- Companion 토큰, Wanted Sans 자체 호스팅, 캐릭터 컴포넌트(표정 셋, 색 다섯), 알약 탭바.
- 5절의 탭과 코드를 지운다.
- 주식 화면: 합계, 비서 한마디, 보유 목록과 추세선. 추세선은 `briefings`에 쌓인 날짜별
  가격에서 뽑는 새 엔드포인트로 그린다.
- 주식 데이터는 전부 최신 브리핑의 `watchlist_checks[]`에서 온다(`frontend/src/lib/api.ts`의
  `WatchlistCheck`): `ticker`, `price`, `rule`, `triggered`, `action`,
  `position { quantity, avg_cost, pnl_rate }`, `origin`. 보유 종목은 `position`이 있는 항목이다.
  합계는 폰에서 `price × quantity`로 계산해 `~`를 붙인다. 보유 종목과 손절 규칙은 앱 밖의
  브리핑 생성기에서 관리하고, 앱에는 입력 화면을 만들지 않는다.
- 이 단계의 "비서 한마디"는 `triggered === true`인 항목으로 코드가 만드는 고정 문장이다.
- 나 화면: 캐릭터 이름과 색, 할 수 있는 일(고정 목록), 내 기기(`/devices`).
- 이 단계의 홈은 허브 `agy`와의 대화를 새 틀에 얹은 것이다. 도구는 아직 없다.
- **끝난 기준:** 폰에서 네 탭이 시안과 같은 모습으로 뜨고, 주식이 스크롤 없이 읽힌다.

### 3. 내 하루를 아는 비서
- 허브 안에 MCP 엔드포인트를 둔다. 읽기 도구: 타임라인, 노트, 주식, 기기 목록, 작업 목록,
  기기에서 정해진 동사만 실행하는 조회(`ls`, 파일 읽기, `git status`, 프로세스 목록).
- 홈 대화는 하나로 이어진다. 허브가 재시작해도 이어진다.
- 답 아래에 출처를 붙인다. 출처는 도구 호출 기록에서 앱이 만든다.
- 아침 브리핑: 코드가 먼저 바뀐 것을 모으고, `agy`를 한 번 불러 첫 말을 쓰게 한다. 푸시 한 번.
- "지금 하는 일" 한 줄과 캐릭터 표정은 실행 중인 작업에서 나온다.
- **끝난 기준:** "맥미니 api-server 무슨 브랜치야"에 10초 안팎으로 출처와 함께 답한다. 꺼진
  기기를 물으면 못 붙었다고 답한다.

### 4. 코드 탭과 승인
- 새 작업: 할 말, 프로젝트(기기는 따라옴), 먼저 물어볼 동작.
- 목록: 확인이 필요해요 / 하는 중 / 끝난 일. 하는 중에는 터미널 마지막 세 줄.
- 승인의 뜻: **작업자는 막힌 동작을 직접 하지 못하고, 허용되면 허브가 대신 실행한다.**
  작업자 `agy`는 막을 동작을 거부 규칙으로 받은 채 돈다(`--settings`의 `permissions.deny`).
  작업이 끝나면 허브가 `approvals` 행을 만들고 푸시를 보낸다. 폰이 허용하면 허브가 정해진
  명령을 그 기기에서 실행한다. 작업자는 허브를 부르지 않는다.
- 첫 버전에서 승인으로 다루는 동작은 **올리기(`git push`) 하나**다. 지우기와 설치하기는 작업자에게
  막기만 하고, 막혀서 못 했다고 결과에 적는다. 시안의 "먼저 물어볼 동작" 세 개 중 올리기만
  실제로 켜고 끌 수 있다.
- 승인 카드는 대화와 작업 상세 양쪽에서 같은 모습으로 뜬다.
- 손절 규칙 푸시는 새 브리핑이 들어올 때 `triggered === true`인 항목이 있으면 보낸다.
- 끝난 일에는 고친 파일 수와 증감 막대(`git diff --stat`).
- 작업 상세에서 같은 폴더의 터미널 열기.
- **끝난 기준:** 밖에서 작업을 맡기고, "올려도 될까요" 푸시를 받아 허용하면 push가 된다.
  거절하면 안 된다.

### 나중
새로 가르치기, 3D 캐릭터, 캘린더 · 메일, Standing Order.

## 7. 정한 것

**사용자가 정한 것**
- 포지셔닝은 "내 개인 비서". Muse · Pickle 느낌.
- Timeline · Projects 삭제. LLM은 `agy`(Google AI Pro)만.
- Companion 디자인과 지금의 화면 구조. 이모지 금지.
- 에이전트는 명령하면 뒤에서 돌아야 한다.

**내가 정한 것 (틀리면 고친다)**
- 구조 A (허브 비서 + tmux 작업자 + 코드로 강제하는 승인).
- 순서: 브랜치 → 뒤에서 도는 에이전트 → 새 틀과 주식 → 비서 → 코드 탭.
- `feature/v1-implementation`은 버리지 않고 병합한다.
- Today 탭과 한 줄 회고 입력을 없앤다. 데이터는 남긴다.
- Shell 모드를 없앤다. Terminal은 작업 상세에서 연다.
- 네 번째 탭 이름은 "나". 캐릭터 이름과 색은 허브에 저장한다.
- 알림은 네 종류만: 아침 브리핑, 확인 필요, 작업 끝남 · 실패, 손절 규칙 도달.
- 비서 대화에서 기기 조회와 웹 접근을 한 대화에 같이 열지 않는다(주입 방어).
- 허브 비서는 파일 · 명령 · URL 도구를 막고 허브 MCP만 쓴다. 작업자는 허브 MCP를 못 쓴다.
- 첫 버전의 승인 대상은 올리기 하나. 지우기 · 설치하기는 막기만 한다.
- 브랜치 충돌은 브랜치의 구조 위에 main의 Gemini 연결을 얹어서 푼다. Claude 경로는 남긴다.
- `agy` 실험은 계획을 쓰기 전에 이 맥북에서 먼저 돌린다.
- 작업자를 처음 붙이는 기기는 허브와 MacBook Pro.
- 보유 종목과 손절 규칙의 입력 화면은 만들지 않는다. 브리핑 생성기가 계속 관리한다.

## 8. 위험과 먼저 해볼 실험

| 위험 | 실험 | 안 되면 | 결과 (2026-12-03) |
|---|---|---|---|
| headless `agy`가 대화 이어가기(`--conversation`), MCP, 도구 차단을 문서대로 하는가 | 1시간: `agy -p`를 같은 대화로 두 번, 도구 하나짜리 MCP 연결, `command` 차단 후 쓰기 시도 | 대화 이어가기가 안 되면 허브에 상주 프로세스 하나를 둔다 | 셋 다 된다. 상주 프로세스는 필요 없다. MCP 도구와 셸 명령은 허용 규칙이 있어야 돈다. 아래 1 · 2 · 3 |
| iOS 웹푸시가 tailnet 전용 허브에서 실제로 오는가 | 30분: 폰에서 구독하고 테스트 푸시 | 텔레그램 봇으로 보낸다 | 아직. 1단계에서 한다 |
| 거부 규칙이 걸린 `agy`가 막힌 동작 앞에서 어떻게 끝나는가 | 0단계에서: `git push`를 막고 시켜본 뒤 종료 코드와 마지막 출력을 본다 | 멈춰서 기다리면 시간 제한으로 끊고, 작업 설명에 "올리지 말 것"을 넣어 처음부터 시도하지 않게 한다 | 기다리지 않고 바로 끝난다. 다만 거부 규칙은 돌려 쓴 명령을 못 막는다. "안 되면" 대안을 같이 쓴다. 아래 3 |
| 추세선을 그릴 만큼 `briefings`가 쌓였는가 | 허브 DB에서 날짜 수 확인 | 날짜가 모자란 종목은 선 없이 숫자만 | 아직. 허브 DB에서 확인한다 |
| 주간 한도 | 턴 수를 SQLite에 세고, 호출 전 `agy usage` 확인 | 아침 브리핑을 코드만으로 만든다 | `agy usage`가 있다. 아래 4 |

### 0단계 실험 결과

`agy` 1.5.22, MacBook Pro, 2026-12-03. 실험 파일은 레포 밖 임시 폴더에만 두었다.

**1. 대화 이어가기: 된다.**
- `agy -p … --output-format json`은 한 줄 JSON을 낸다. 키는 `conversation_id`, `status`,
  `response`, `duration_seconds`, `num_turns`, `usage`(`input_tokens`, `output_tokens`,
  `thinking_tokens`, `cache_read_tokens`, `total_tokens`). 종료 코드 0, 10초 안팎.
- 그 `conversation_id`를 `--conversation`에 넘기면 이어진다. 두 번째 답에 `one`이 들어 있고
  `num_turns`가 2가 된다. 다른 폴더에서 불러도 이어진다.
- 두 번째 턴의 `duration_seconds`(22.9)는 실제로 걸린 시간(12초)보다 컸다. 턴 시간으로 쓰지 않는다.
- 대화 하나가 디스크에 600KB쯤 남는다(`agy conversations list`). 지울 때는 `agy conversations clean`.

**2. MCP: 된다. 허용 규칙이 있어야 한다.**
- 등록은 `agy mcp add <이름> <명령> [인자…]`(stdio). 전역 설정에 남고 어느 폴더에서 불러도 보인다.
  원격 HTTP MCP는 `agy mcp add --header "Authorization: Bearer …" <이름> <URL>`로 등록한다
  (help로 확인. 돌려본 것은 stdio뿐이다).
- 허용 규칙 없이 부르면 headless는 물어볼 수 없어서 자동으로 거부한다. 종료 코드 0,
  `status: "SUCCESS"`, `response: ""`, `denied_actions: [{action: "mcp", display_name: "McpTool"}]`.
- `--settings '{"permissions":{"allow":["mcp(<서버>/<도구>)"]}}'`를 주면 불린다. 도구가 돌려준
  문자열이 답에 그대로 들어온다. `mcp(<서버>/*)`도 된다. `mcp(<서버>)`만으로는 안 된다.
- 3단계에서는 허브 비서를 부를 때 `mcp(<허브 서버>/*)`를 허용 규칙으로 넘긴다.

**3. 막힌 동작: 바로 끝난다. 거부 규칙만으로는 막지 못한다.**
로컬 bare 원격에만 시험했다.
- 허용 규칙이 없으면 `--mode accept-edits`여도 headless는 셸 명령을 전부 자동으로 거부한다.
  10~15초에 끝나고 시간 제한까지 기다리지 않는다. 종료 코드 0, `status: "SUCCESS"`,
  `response: ""`, `denied_actions: [{action: "command", display_name: "Bash"}]`, stderr에 안내 한 줄.
  `error` 키는 없다.
- 허브가 지금 쓰는 stream-json 모드도 같다. 도구 단계가 `state: "ERROR"`로 오고
  `tool_info.error.message`에 `permission check failed … user denied permission`이 들어 있다.
  **지금의 Gemini 에이전트는 셸 명령을 돌리지 못한다.** 1단계에서 작업자를 띄울 때
  `permissions.allow`를 넘겨야 한다.
- `allow: ["command(*)"]`에 `deny: ["command(git push)"]`를 더하면 push가 막힌다. 종료 코드 0,
  `status: "SUCCESS"`, 답에 "denied by a user-configured permission deny rule"이 들어 있다.
  이때는 `denied_actions`가 없어서, 막혔는지를 구조화된 값으로는 알 수 없다.
- 거부 규칙은 명령 문자열의 앞부분이 같은지만 본다. `command(git push*)`와
  `command(git push:*)`는 아무것도 막지 못했고 push가 나갔다. `command(git push)`를 걸어도
  `git -C . push origin main`은 나갔다.
- 4단계에서는 거부 규칙을 실수 방지로만 쓴다. "작업자는 직접 올리지 못한다"는 작업자에게 push
  수단을 주지 않는 쪽으로 지켜야 하고, 방법은 4단계 계획에서 정한다.

**4. 사용량과 ACP**
- `agy usage`가 있다. 종료 코드 0, 토큰을 쓰지 않는다. 텍스트는 탭으로 나뉜 줄이다:
  `Gemini Models`, `Weekly Limit Remaining`, `NN%`, 초기화 시각(ISO). `Five Hour Limit Remaining`
  줄도 같은 모양이다.
- `agy usage --json`이면 `command.data.groups[].buckets[]`에 `id`(`gemini-weekly` 등), `window`,
  `remaining_fraction`, `reset_time`이 있다. 호출 전 확인에는 `remaining_fraction`을 쓴다.
- `agy acp`는 Agent Client Protocol stdio 서버를 띄운다. help만 봤고 돌려보지 않았다. 지금의
  stream-json으로 두 턴 대화가 되므로 바꿀 이유는 아직 없다. 결정은 1단계 계획에서 한다.

## 9. 계획 작성자에게 맡기는 것

- 테이블 모양(`sessions`, `transcript_events`, `approvals`, `push_subs`, `settings`)과 인덱스.
- tmux 세션 이름 규칙, 로그 파일 위치와 회전.
- MCP를 허브 프로세스 안의 HTTP 라우트로 둘지 stdio 스크립트로 둘지. 프로세스를 늘리지 않는
  쪽을 먼저 시도한다.
- 서비스워커를 `injectManifest`로 바꿀지 `importScripts`로 푸시 핸들러만 얹을지.
- 캐릭터를 SVG 컴포넌트로 둘지 스프라이트로 둘지. 시안의 SVG가 출발점이다.
- 각 단계의 테스트. 기존 원칙대로 인프라 없이 도는 `node --test`와 `vitest`.
