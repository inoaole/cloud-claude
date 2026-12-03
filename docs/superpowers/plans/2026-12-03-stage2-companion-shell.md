# 2단계: 새 틀과 주식 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 앱을 Companion 디자인으로 옮긴다. 탭은 대화 · 코드 · 주식 · 나 넷이고, 홈은 캐릭터와 허브 `agy`와의 대화, 주식은 스크롤 없이 한 화면이다.

**Architecture:** 프런트의 틀(토큰, 글꼴, 알약 탭바, 캐릭터)을 먼저 깔고 화면 넷을 그 위에 올린다. 허브는 작은 것 셋만 더한다: 캐릭터 이름과 색, 홈 대화 세션을 담는 `settings` 표와 `/api/me` · `/api/home`, 주식 추세선용 `/api/market/trend`. 없애는 탭의 코드는 허브와 프런트 양쪽에서 지운다.

**Tech Stack:** React 18 + Vite + `vite-plugin-pwa`, CSS Modules, vitest + Testing Library, Node 20 hub(`better-sqlite3`, Express), `node --test`. 글꼴: Wanted Sans Variable, JetBrains Mono(둘 다 SIL OFL, 자체 호스팅).

**Spec:** `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` (2절 목표, 5절 없애는 것, 6절 "2. 새 틀과 주식", 7절). **디자인 기준:** `DESIGN.md` "Personal Assistant App Language: Companion" 절과 승인된 시안 `docs/superpowers/specs/2026-12-03-companion-mockup.html`. 값이 다르면 시안이 이긴다.

**Issue:** #18 · **Branch:** `feat/companion-shell` (1단계 PR #26 병합 뒤의 main에서) · **Version after merge:** `0.12.0`

## Global Constraints

- **실행 전 조건: #26이 main에 병합돼 있어야 한다.** 이 계획은 1단계의 `AgentChat`(다시 붙기, busy), 설정의 알림 줄, `store.list()`를 쓴다.
- GitHub 작업은 `inoaole` 계정, `git add`는 경로를 하나씩, 공개 레포에 비밀 · 호스트명 · 실제 보유 종목을 넣지 않는다. 테스트와 시드 데이터의 종목과 수량은 지어낸 값이다.
- 브랜치 `feat/companion-shell`, PR 본문 `Closes #18`, squash 병합.
- **이모지 금지**(화면, 문구, 아이콘 자리 전부). 아이콘은 시안의 `<symbol>`을 옮긴 선 아이콘만 쓴다.
- 틀은 무채색, 파랑은 하나(`--blue`). 색은 캐릭터만. 웨이트 800 금지. 그라데이션은 페이지 배경 하나만.
- 문구는 해요체, 짧게. 버튼은 동작을 말한다. 느낌표 없음.
- 추정값은 앞에 `~`. 모르는 것은 "못 받음"처럼 모른다고 쓴다. 0으로 채우지 않는다. 오래된 값은 나이를 말한다.
- 가격은 오를 때 `--up`(빨강), 내릴 때 `--dn`(파랑). 한국식.
- 밤 테마는 `prefers-color-scheme: dark`. 움직임은 `prefers-reduced-motion`이면 끈다.
- 프런트의 검사 관문은 `npm test && npm run build`(`tsc -b` 포함). `npx tsc --noEmit -p .`는 아무것도 검사하지 않는다.
- PR을 열면 CI(`.github/workflows/ci.yml`, #28)가 네 곳 테스트와 빌드를 돈다. CI가 초록이어야 병합한다. PR 전에도 로컬에서 네 곳 테스트: `hub`, `collector`, `frontend`는 `npm test`, `shared`는 `node --test`.
- 마지막 커밋에서 `VERSION`과 `hub/package.json`(+lock)을 `0.12.0`으로.

## 정한 것

- **탭과 경로:** 대화 `/`, 코드 `/code`, 주식 `/stocks`, 나 `/me`. 아이콘만 있는 알약 탭바(`aria-label`은 한국어 이름). 옛 경로 `/today` `/timeline` `/projects*` `/market` `/settings`는 각각 `/`, `/`, `/`, `/stocks`, `/me`로 넘긴다(홈 화면 북마크 대비).
- **기기 화면:** `/machines`(목록)와 `/machines/:id`(Agent · Terminal 콘솔)는 탭 없이 남긴다. 홈의 왼쪽 둥근 버튼(시안의 메뉴 아이콘)이 `/machines`로 간다. Shell 모드는 없앤다.
- **홈의 오른쪽 둥근 버튼(종):** `/me#notifications`로 간다.
- **입력창:** 시안의 `+`와 마이크는 넣지 않는다. 동작이 없는 버튼은 거짓말이다. 입력칸과 보내기 버튼만.
- **홈 대화:** 허브 기기(`role: 'hub'`)의 Gemini 세션 하나. id는 `settings.homeSessionId`에 두고, 없거나 지워졌으면 `/api/home`이 새로 만든다. 3단계가 이 대화에 도구를 붙인다.
- **"지금 하는 일" 줄과 표정:** 홈 세션이 턴을 도는 중이면 `일하는 중이에요 · ~N분`과 work 표정. 아니면 밤(22:00–06:00, 폰 시간)에는 `지금은 쉬는 중이에요`와 sleep 표정, 낮에는 줄 없이 smile 표정. 다른 작업까지 보는 것은 3단계.
- **캐릭터 이름과 색:** 기본값은 시안대로 `자비스`, `butter`. 이름은 앞뒤 공백을 뺀 1–12자, 제어 문자 금지. 색은 `butter | sky | mint | peach | lilac`.
- **코드 탭:** 모든 기기의 세션 목록. "하는 중"(status `running`)은 카드, "끝난 일"은 줄. 마지막 결과가 실패면 파란 체크 대신 회색 느낌표로 보인다. "확인이 필요해요", 터미널 세 줄, 고친 파일 수는 4단계. 오른쪽 위 `+`는 `/machines`로 간다(새 작업 화면은 4단계).
- **주식:** 데이터는 최신 브리핑의 `watchlist_checks[]`. 보유 종목 = `position`이 있는 항목. 합계는 폰에서 `price × quantity`의 합, 앞에 `~`. 가격을 못 받은 보유 종목이 있으면 합계 옆에 `N개 못 받음`을 붙이고 그 종목은 합에서 뺀다. 전일 대비는 추세 데이터에서 바로 앞 날짜의 같은 계산과 비교한다(그날 가격이 다 있을 때만, 아니면 생략).
- **비서 한마디(주식):** 코드가 만드는 고정 문장. 아래 함수 하나가 정한다(Task 6).
- **브리핑 원문과 오디오:** 지금의 `Market` 화면을 `/stocks/briefing`으로 옮겨 남기고(내용 그대로, 새 토큰만 적용), 주식 화면 맨 아래 흰 알약 `오늘 브리핑`으로 연다.
- **나 탭:** 캐릭터(104), 이름(누르면 고침), 색 다섯; 할 수 있는 일(고정 넷, "새로 가르치기"는 `준비 중`이라고 쓰고 동작 없음); 내 기기(`/devices`); 알림(1단계 설정 줄), 버전, 잠그기.
- **글꼴 파일:** `frontend/public/fonts/`에 `WantedSansVariable.woff2`(wanteddev/wanted-sans v1.0.3의 variable woff2)와 `JetBrainsMono-Regular.woff2`, `JetBrainsMono-Medium.woff2`(JetBrains/JetBrainsMono 릴리스), 각 `OFL.txt`. 바깥 CDN을 부르지 않는다.
- **`brief.js`의 `runGemini`, `childEnv`:** 지우기 전에 `agent.js`로 옮긴다(스펙 5절, 3단계 아침 브리핑이 쓴다). 테스트도 같이 옮긴다.

## Review Focus

1. **브리핑이 없거나(pending · missing) 실패했거나 보유 종목 가격이 비어 있다.** 합계가 0이나 빈칸으로 보이면 안 되고, 무엇을 모르는지와 언제 값인지가 보여야 한다. Task 6 테스트.
2. **추세 데이터가 하루치뿐이거나 중간에 빈 날이 있다.** 선이 없는 날을 이어 그리지 않고, 두 점이 안 되면 선 없이 숫자만(스펙 8절). Task 2와 Task 6 테스트.
3. **홈 세션이 지워졌거나 `devices.json`에 허브 기기가 없다.** 홈이 영원히 연결 중이면 안 되고 이유를 한 줄로 말한다. Task 2와 Task 5 테스트.
4. **이름 입력: 빈 값, 13자 이상, 줄바꿈.** 허브가 거부하고 화면은 원래 이름으로 돌아간다. Task 2와 Task 8 테스트.
5. **작은 화면(iPhone SE, 375×667)과 밤 테마.** 탭바와 입력창이 겹치지 않고 키보드 위에 남는다. 밤에도 글자가 읽힌다. Task 9의 화면 대조에서 두 크기와 두 테마를 다 찍는다.

---

### Task 1: 캐릭터와 선 아이콘

**Files:**
- Create: `frontend/src/components/Character.tsx`, `Character.module.css`, `Character.test.tsx`
- Rewrite: `frontend/src/components/icons.tsx` (시안의 `<symbol>`들을 컴포넌트로)

**Interfaces:**
- Produces: `Character({ face = 'smile', color, size, label }: { face?: 'smile' | 'work' | 'sleep'; color: CharacterColor; size: number; label?: string })`, `type CharacterColor = 'butter' | 'sky' | 'mint' | 'peach' | 'lilac'`, `CHARACTER_COLORS: CharacterColor[]`.
- Produces: `IconChat`, `IconTerm`, `IconChart`, `IconMe`, `IconMenu`, `IconBell`, `IconUp`, `IconChev`, `IconBack`, `IconMore`, `IconPush`, `IconLock`, `IconMoon`, `IconMac`, `IconCheck`, `IconPlus` — 모두 `SVGProps<SVGSVGElement>`를 받고 `viewBox="0 0 22 22"`(체크는 `0 0 12 12`), 선 1.9, 둥근 끝. 채움이 있는 탭 아이콘은 `className`으로 채움 부분(`.f`)을 켠다.

캐릭터 SVG는 시안 129–144행과 370행의 조합을 그대로 옮긴다(viewBox `0 0 120 124`, 그림자, 새싹, 몸통, 광택, 표정). 한 화면에 여러 캐릭터가 있어도 `id`가 겹치지 않게 그라데이션 · 필터 · clipPath id에 `useId()`를 붙인다. `label`이 있으면 `role="img"`와 `aria-label`, 없으면 `aria-hidden`. 눈 깜빡임은 CSS 애니메이션으로, `prefers-reduced-motion: reduce`면 없다.

기존 `icons.tsx`의 아이콘 중 지금 쓰이는 것(`IconMachines` 등)은 Task 3이 화면을 지운 뒤에 남는 사용처만 본다. 이 Task에서는 새 아이콘을 더하고, 옛 이름은 Task 3에서 사용처와 함께 지운다.

- [ ] **Step 1: 실패하는 테스트**

```tsx
it('draws the chosen face', ...)          // face 'work' → 평평한 입 path `M59 82h8`이 있다; 'sleep' → 눈이 path 두 개
it('fills the body with the chosen color', ...)  // color 'mint' → 몸통 fill이 mint 그라데이션 id를 가리키고, 그 그라데이션의 가운데 stop이 #8FDDB6
it('two characters on one screen do not share gradient ids', ...)
it('is labelled when it speaks for the assistant, hidden otherwise', ...)
it('sizes to 64 × 66 in the header', ...) // size 64 → width 64, height round(64*124/120)=66
```

- [ ] **Step 2:** `cd frontend && npx vitest run src/components/Character.test.tsx` → FAIL(모듈 없음)
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `cd frontend && npm test && npm run build` → 실패 0
- [ ] **Step 5: Commit** `feat(frontend): companion character and line icons`

---

### Task 2: 허브 — 이름 · 색, 홈 세션, 추세

**Files:**
- Modify: `hub/src/db.js`, `hub/src/sessions.js`, `hub/src/server.js`, `hub/src/market.js`
- Create: `hub/src/me.js`, `hub/src/me.test.js`
- Modify: `hub/src/sessions.test.js`, `hub/src/market.test.js`

**Interfaces:**
- Produces (db): `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`; `latestBriefingsByDate(db, limit) → Array<{ date, payload }>` — 날짜마다 `latestBriefing`과 같은 규칙(실패 기록이 실제 브리핑을 가리지 않음)으로 고른 하나, 오래된 날짜부터, 최근 `limit`일.
- Produces (me.js): `createMe(db)` → `{ get(): { name, color, homeSessionId }, update({ name?, color? }) }`. 잘못된 이름 · 색은 throw. `setHomeSessionId(id)`.
- Produces (market.js): `trendFrom(rows) → { dates: string[], prices: Record<ticker, Array<number | null>> }` — `rows`는 `latestBriefingsByDate`의 결과. 각 날짜의 `watchlist_checks[].price`를 같은 위치에 둔다. 그날 브리핑에 없는 종목이나 `price: null`은 `null`.
- Produces (sessions.js): `list()`의 각 세션에 `lastResultOk: boolean | null`(마지막 `result` 이벤트의 `ok`, 없으면 null).
- Produces (routes, 모두 `requireAuth`):
  - `GET /api/me` → `{ name, color }`
  - `PUT /api/me` body `{ name?, color? }` → 200 `{ name, color }` 또는 400 `{ error: 'bad_name' | 'bad_color' }`
  - `POST /api/home` → `{ session }`(허브 기기의 Gemini 세션; 있으면 그것, 지워졌으면 새로) 또는 503 `{ error: 'no_hub_device' }`
  - `GET /api/market/trend?days=30` → `trendFrom(...)`. `days`는 2–90, 기본 30.

- [ ] **Step 1: 실패하는 테스트**

```js
test('me: defaults to 자비스 and butter');
test('me: trims the name and keeps it', () => { me.update({ name: '  나비  ' }); assert.equal(me.get().name, '나비'); });
test('Review Focus 4: me refuses an empty, 13-character or multi-line name and a color outside the five', () => {
  for (const name of ['', '   ', 'x'.repeat(13), 'a\nb']) assert.throws(() => me.update({ name }));
  assert.throws(() => me.update({ color: 'red' }));
  assert.equal(me.get().name, '자비스');
});
test('me: remembers the home session id across reopening the db file');
test('trendFrom lines up prices by date and leaves gaps as null', () => {
  // two dates; NVDA priced both days, SMCI null on day 2, AMD only on day 1
  assert.deepEqual(trendFrom(rows), { dates: ['2026-11-28', '2026-12-01'], prices: { NVDA: [120, 118.2], SMCI: [38, null], AMD: [161, null] } });
});
test('latestBriefingsByDate: a failed record never hides that day\'s real briefing');
test('list() carries lastResultOk: true, false, or null with no result yet');
```
`server.js`의 `/api/home`은 테스트 하네스가 없어서 로직을 `me.js`의 `ensureHomeSession({ me, store, devices, config })`로 두고 거기를 테스트한다:
```js
test('Review Focus 3: ensureHomeSession creates a Gemini session on the hub device and remembers it');
test('ensureHomeSession returns the remembered session while it exists, and a new one after it was deleted');
test('ensureHomeSession with no hub device in devices.json → { error: "no_hub_device" }');
```

- [ ] **Step 2:** `cd hub && node --test src/me.test.js src/market.test.js src/sessions.test.js` → FAIL
- [ ] **Step 3:** 구현. 라우트는 `server.js`에 얇게.
- [ ] **Step 4:** `cd hub && npm test` → 실패 0
- [ ] **Step 5: Commit** `feat(hub): character settings, home session and price trend`

---

### Task 3: 없애는 탭과 코드

**Files (지운다):**
- hub: `src/projects.js`, `src/projects.test.js`, `src/plan.js`, `src/plan.test.js`, `src/brief.js`, `src/brief.test.js`; `server.js`의 `/api/projects*`, `/timeline` 라우트와 import; `config.js`의 `projectsFile`, `briefsDir`, `briefProvider`
- frontend: `screens/Projects.*`, `ProjectTimeline.tsx`, `Timeline.tsx`, `Today.*`, `CommandChat.*`; `lib/api.ts`의 Projects · Timeline · Rollup · Note 함수와 타입(허브의 `/rollup` `/note` 라우트는 남긴다); `DeviceConsole`의 Chat 모드
- 그 밖: `deploy/agents/cloud-claude-brief.md`, `projects.example.json`, `.env.example`의 해당 줄, `vite.config.ts`의 `/rollup` `/note` 프록시는 남김
- Move first: `brief.js`의 `runGemini`, `childEnv` → `agent.js`, 그 테스트 → `agent.test.js`

- [ ] **Step 1: 옮기기.** `runGemini`, `childEnv`와 그 테스트를 `agent.js` / `agent.test.js`로 옮긴다. `cd hub && npm test` → 실패 0.
- [ ] **Step 2: 지우기 전 확인.** 지울 파일마다 `grep -rn "<모듈 이름>" hub/src frontend/src shared collector deploy`로 남은 import가 없는지 본다(스펙 5절: "지우기 전에 import를 다시 확인한다"). 결과를 커밋 메시지 본문에 적는다.
- [ ] **Step 3: 지우고 `DeviceConsole`의 모드를 Agent · Terminal 둘로.** `DeviceConsole.test.tsx`에 `it('offers Agent and Terminal, not Shell')`.
- [ ] **Step 4:** 네 곳 테스트와 `npm run build` → 실패 0.
- [ ] **Step 5: Commit** `refactor: remove the Today, Timeline, Projects and Shell surfaces`

PR 본문에 사용자가 할 일 한 줄: 허브의 2시간 브리프 cron을 지운다(`crontab -e`).

---

### Task 4: 틀 — 토큰, 글꼴, 알약 탭바, 경로

**Files:**
- Rewrite: `frontend/src/styles/tokens.css`, `frontend/src/styles/global.css`
- Create: `frontend/public/fonts/*`(위 "정한 것"), 그리고 Task 5–8이 채울 빈 화면 넷: `Home.tsx`, `Code.tsx`, `Stocks.tsx`, `Me.tsx`(제목만)
- Rewrite: `frontend/src/components/AppShell.tsx` + css, `TabBar.tsx` + css, `frontend/src/lib/tabs.tsx`, `frontend/src/App.tsx`
- Modify: `frontend/vite.config.ts`(`globPatterns`에 `woff2`는 이미 있음, `navigateFallbackDenylist`에 `/api/me`는 `/api`로 덮임 — 확인만)
- Test: `frontend/src/components/TabBar.test.tsx`, `frontend/src/App.test.tsx`(없으면 만든다)

**Interfaces:**
- Produces: CSS 변수 이름은 DESIGN.md 표와 시안 그대로: `--sf --bub --me --fill --line --t1 --t2 --t3 --blue --blue-t --ink --ink-t --up --dn --sh --sh-s --bg --term`, 그리고 `--ui`(Wanted Sans 스택), `--mono`(JetBrains Mono 스택). 밤 값은 `@media (prefers-color-scheme: dark)`.
- Produces: `TABS = [{ path: '/', label: '대화', Icon: IconChat }, { path: '/code', label: '코드', Icon: IconTerm }, { path: '/stocks', label: '주식', Icon: IconChart }, { path: '/me', label: '나', Icon: IconMe }]`.
- Produces: `AppShell({ children, dock? })` — 머리글 없음(각 화면이 자기 머리를 그린다), 내용 영역이 스크롤, 아래 `dock`(홈은 입력창 + 탭바, 나머지는 탭바만)은 safe-area 위에 고정. 지금 `AppShell.module.css`의 iPhone safe-area 처리를 유지한다.

- [ ] **Step 1: 실패하는 테스트**

```tsx
it('shows four icon-only tabs named 대화, 코드, 주식, 나 and marks the current one');
it('old paths land on the new tabs', ...)   // /today → 대화, /market → 주식, /settings → 나, /projects/x → 대화
it('device console stays full-screen without the tab bar', ...)  // /machines/hub
```

- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현. `@font-face`는 `font-display: swap`, Wanted Sans는 `font-weight: 100 900`.
- [ ] **Step 4:** `cd frontend && npm test && npm run build` → 실패 0. `dist/fonts/WantedSansVariable.woff2`가 있다.
- [ ] **Step 5: Commit** `feat(frontend): companion tokens, fonts, pill tab bar and routes`

---

### Task 5: 홈 — 캐릭터와 대화

**Files:**
- Modify: `frontend/src/screens/Home.tsx` + css + test, `frontend/src/screens/AgentChat.tsx` + css + test, `frontend/src/components/Composer.tsx` + css, `frontend/src/lib/api.ts`

**Interfaces:**
- Consumes: Task 1 `Character`, Task 2 `/api/me`, `/api/home`, Task 4 `AppShell` dock.
- Produces (api.ts): `getMe(): Promise<{ name: string; color: CharacterColor }>`, `updateMe(p): Promise<{ name; color }>`, `getHomeSession(): Promise<AgentSession>`(503이면 `ApiError` status 503).
- Produces: `AgentChat`에 `variant?: 'home' | 'console'`(기본 `'console'`)와 `onBusy?(busy: boolean, startedAt: number | null)`. 홈 변형은 시안의 말풍선(나 `--me` 오른쪽, 비서 `--bub` 왼쪽, 모서리 하나 7px), 날짜 구분 `오늘`, 도구 사용은 비서 말풍선 사이의 작은 회색 줄(`도구 이름 · 무엇을`)로 보인다. 콘솔 변형은 지금 모습에 새 토큰만.
- Composer: 흰 알약 52px, 입력칸 + 검은 둥근 보내기(`IconUp`). 바쁠 때는 같은 자리에 멈춤 버튼(검은 원 안 사각형).

홈 머리: 왼쪽 둥근 버튼(`IconMenu`, `aria-label="내 기기"`, `/machines`), 가운데 캐릭터 64와 이름표, 오른쪽 둥근 버튼(`IconBell`, `aria-label="알림"`, `/me#notifications`). 그 아래 "지금 하는 일" 줄("정한 것" 그대로). 대화가 비었으면 비서 말풍선 하나: `무엇을 도와드릴까요?`.

- [ ] **Step 1: 실패하는 테스트**

```tsx
it('opens on the character with its name and the hub conversation');
it('shows 일하는 중이에요 · ~N분 and the work face while a turn runs');   // onBusy(true, now-3*60_000) → '~3분'
it('at night with nothing running shows 지금은 쉬는 중이에요 and the sleep face');  // vi.setSystemTime 23:10
it('Review Focus 3: with no hub device the home says so instead of connecting forever');
  // getHomeSession rejects 503 → '허브 기기를 찾지 못했어요. devices.json을 확인해 주세요.'
it('my message is a pale blue bubble on the right, the reply a gray one on the left');
it('the menu and bell buttons go to 내 기기 and 알림');
```

- [ ] **Step 2–4:** FAIL → 구현 → `npm test && npm run build` 실패 0
- [ ] **Step 5: Commit** `feat(frontend): home is the conversation`

---

### Task 6: 주식

**Files:**
- Create: `frontend/src/screens/Stocks.tsx` + css + test, `frontend/src/lib/stocks.ts` + `stocks.test.ts`, `frontend/src/components/Sparkline.tsx` + test
- Move: `frontend/src/screens/Market.tsx` → `StocksBriefing.tsx`(경로 `/stocks/briefing`, 내용 그대로, 새 토큰), `Market.test.tsx` → `StocksBriefing.test.tsx`
- Modify: `frontend/src/lib/api.ts`(`getMarketTrend(days = 30)`)

**Interfaces:**
- Consumes: Task 2 `/api/market/trend`, 기존 `getMarketLatest()`.
- Produces (`lib/stocks.ts`, 순수 함수):
  - `holdings(checks: WatchlistCheck[]) → Holding[]` — `position`이 있는 것만. `Holding = { ticker, quantity, avgCost, price: number | null, changeRate: number | null }`(`changeRate` = `pnl_rate`).
  - `total(holdings) → { value: number | null; missing: number }` — 가격 있는 것만 더한다. 하나도 없으면 `value: null`.
  - `dayChange(trend, holdings) → { amount: number; rate: number } | null` — 마지막 두 날짜에서 모든 보유 종목 가격이 있을 때만.
  - `remark(checks) → string`:
    - `triggered === true`가 있으면 `정해둔 선에 닿은 종목이 있어요: NVDA, AMD.`
    - 없고 `triggered === null`이 있으면 `가격을 못 받은 종목이 N개 있어요. 정해둔 선은 확인하지 못했어요.`
    - 둘 다 없으면 `오늘은 정해둔 선에 닿은 종목이 없어요.`
  - `closeLabel(briefingDate, today) → string` — 오늘이면 `수 종가`(요일 한 글자 + ` 종가`), 아니면 `N일 전 종가`.
- Produces: `Sparkline({ values: (number | null)[], size: 'hero' | 'row' })` — `null`에서 선을 끊는다(시안 283행), 마지막 점에 원, 점선 기준선은 첫 값 높이. 값이 둘 미만이면 아무것도 그리지 않는다. 색은 첫 값 대비 마지막 값으로 `--up` / `--dn`, 같으면 `--t3`.

화면 배치는 시안 266–291행 그대로: 제목 `주식`, 오른쪽 흰 알약(`closeLabel`), 가운데 `내 주식` / `$` 위첨자 + 합계 / 변화 알약(`+$257 (2.1%)` + `~추정`) / 추세선, 캐릭터 30과 회색 말풍선(`remark`), 흰 카드의 보유 종목 줄(종목 · `12주 · 평단 $122.40` / 작은 추세선 / 가격과 변화율, 가격 없으면 `—`와 `못 받음`), 맨 아래 `오늘 브리핑` 알약.

브리핑이 `pending`이면 합계 자리에 `06:30에 와요`, `missing`이면 `오늘 브리핑이 안 왔어요` 그리고 마지막으로 받은 날짜가 있으면 그 날의 값을 `N일 전 종가`로 보여준다(오래된 값은 나이를 말한다).

- [ ] **Step 1: 실패하는 테스트**

```ts
// stocks.test.ts — 종목과 수량은 지어낸 값
test('Review Focus 1: total adds priced holdings only and counts the missing ones', () => {
  expect(total([h('AAA', 10, 5), h('BBB', 2, null)])).toEqual({ value: 50, missing: 1 });
  expect(total([h('BBB', 2, null)])).toEqual({ value: null, missing: 1 });
});
test('dayChange needs every holding priced on both of the last two days');
test('remark names triggered tickers, admits unknown prices, or says nothing crossed');
test('closeLabel says the weekday close today and the age otherwise');
```
```tsx
it('Sparkline breaks the line at a missing day and draws nothing with fewer than two points');
it('Review Focus 1: a missing briefing says so and shows the last known close with its age');
it('Review Focus 1: a holding with no price shows — and 못 받음, and the total says 1개 못 받음');
it('Review Focus 2: one day of trend draws no line but still shows the numbers');
it('the total carries a leading ~ and the change pill says ~추정');
it('오늘 브리핑 opens the briefing screen');
```

- [ ] **Step 2–4:** FAIL → 구현 → `npm test && npm run build` 실패 0
- [ ] **Step 5: Commit** `feat(frontend): stocks at a glance`

---

### Task 7: 코드 탭

**Files:**
- Create: `frontend/src/screens/Code.tsx` + css + test
- Modify: `frontend/src/lib/api.ts`(`listAllSessions(): Promise<AgentSession[]>` — `GET /sessions`, 기기 필터 없음; `AgentSession`에 `lastResultOk`, `turnStartedAt`)

**Interfaces:**
- Consumes: Task 2 `lastResultOk`, 1단계 세션 필드.

배치는 시안 210–237행: 제목 `코드`, 오른쪽 검은 둥근 `+`(`aria-label="새 작업"`, `/machines`). `하는 중` 아래 세션마다 흰 카드(타일 아이콘, 제목, `기기 · ~N분`, 오른쪽 `IconChev`), `끝난 일` 아래 흰 카드 하나에 줄들(성공은 파란 체크, 실패는 회색 느낌표와 `실패했어요`, 결과 없음은 회색 점; 오른쪽에 시각 `08:05` 또는 `어제`). 누르면 `/machines/<기기>?session=<id>`. 아무것도 없으면 `맡긴 일이 아직 없어요.` 한 줄.

- [ ] **Step 1: 실패하는 테스트**

```tsx
it('groups running sessions as cards and the rest as rows');
it('a failed last result never shows the blue check');
it('tapping a session opens its chat on its device');
it('says when nothing has been handed over yet');
```
- [ ] **Step 2–4:** FAIL → 구현 → 통과
- [ ] **Step 5: Commit** `feat(frontend): code tab lists every task`

---

### Task 8: 나 탭

**Files:**
- Create: `frontend/src/screens/Me.tsx` + css + test
- Delete: `frontend/src/screens/Settings.tsx` + test(내용은 나 탭으로 옮긴다. 1단계 알림 줄의 테스트는 `Me.test.tsx`로 옮겨 그대로 통과해야 한다)

배치는 시안 293–317행. 머리: 캐릭터 104, 이름 24/700(누르면 같은 자리의 입력칸, Enter나 포커스 잃으면 `updateMe`, 실패하면 원래 이름과 `이름은 1–12자로 해주세요.`), 색 다섯 원(누르면 바로 `updateMe({ color })`, 모든 캐릭터가 같이 바뀐다 — 색과 이름은 앱 전체가 쓰는 작은 context `useMe()`에 둔다). `할 수 있는 일` 카드 고정 넷:
1. `IconMac` `내 기기에서 찾아오기` / `파일 · 상태 · 돌고 있는 것`
2. `IconTerm` `코드 고치고 올리기` / `뒤에서 돌고 끝나면 알려줘요`
3. `IconChart` `주식 브리핑` / `매일 06:30`
4. `IconPlus`(검은 타일) `새로 가르치기` / `말로 설명하면 직접 만들어 붙여요 · 준비 중`

`내 기기` 카드: `getDevices()`의 기기마다 이름과 한 줄(`연결됨`이면 파란 점, 아니면 `detail`), 누르면 `/machines/<id>`. `알림`(id `notifications`) 카드: 1단계의 `Task finished` 줄. 맨 아래 `허브 v0.12.0` 회색 줄과 `잠그기`.

- [ ] **Step 1: 실패하는 테스트**

```tsx
it('shows the character, its name and five colors with the current one ringed');
it('picking a color saves it and recolors every character');
it('Review Focus 4: a rejected name goes back to the old one and says why');
it('lists the four abilities; 새로 가르치기 says 준비 중 and does nothing');
it('lists devices with their state and opens one on tap');
it('keeps the notifications row from stage 1 (moved tests pass unchanged)');
```
- [ ] **Step 2–4:** FAIL → 구현 → 통과
- [ ] **Step 5: Commit** `feat(frontend): 나 — name, color, abilities, devices`

---

### Task 9: 시안과 대조, 배포 문서, 버전

**Files:**
- Modify: `deploy/README.md`(글꼴은 PWA에 포함, cron 지우기), `VERSION`, `hub/package.json`, `hub/package-lock.json`
- Create (커밋하지 않음): 비교 스크린샷은 작업 폴더 밖 임시 폴더에

- [ ] **Step 1: 실제 화면을 띄운다.** 1단계 종단 확인처럼 허브를 임시 포트 · 임시 DB로 띄우고, 지어낸 브리핑 셋(사흘치, 보유 넷, 그중 하루는 한 종목 `price: null`)을 `POST /api/market/briefing`으로 넣는다(`devices.json` 임시본에 `ingestToken`). `frontend`를 `npm run build` 뒤 허브가 서빙한다.
- [ ] **Step 2: 찍는다.** `/browse` 스킬로 390×844와 375×667, 밝은 테마와 밤 테마(`prefers-color-scheme` 에뮬레이션)에서 네 탭을 찍는다. 시안 HTML도 같은 크기로 연다.
- [ ] **Step 3: 대조하고 고친다.** 시안과 다른 간격 · 크기 · 굵기 · 색을 목록으로 만들고 고친다. 고친 것마다 다시 찍는다. 이 단계는 `/design-review` 스킬로 한다(CLAUDE.md). Review Focus 5를 여기서 본다.
- [ ] **Step 4:** 네 곳 테스트, `npm run build`.
- [ ] **Step 5: Commit, 푸시, PR**

```bash
printf '0.12.0\n' > VERSION && (cd hub && npm version 0.12.0 --no-git-tag-version)
git add deploy/README.md VERSION hub/package.json hub/package-lock.json <Step 3에서 고친 파일들>
git commit -m "chore: release 0.12.0 — companion shell and stocks"
git push -u origin feat/companion-shell
gh pr create --base main --title "feat: companion shell and stocks" --body "Closes #18 …(스크린샷 비교 표, 폰 확인 목록, cron 지우기)"
```

- [ ] **Step 6: 허브에 올린다.** `./deploy/deploy.sh`(#28). 손으로 파일을 복사하지 않는다.

- [ ] **Step 7: 실기기 확인 (사용자).** 스펙의 끝난 기준: 폰에서 네 탭이 시안과 같은 모습으로 뜨고, 주식이 스크롤 없이 읽힌다. 통과하면 squash 병합.
