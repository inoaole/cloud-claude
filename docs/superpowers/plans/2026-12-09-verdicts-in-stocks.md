# Verdicts Inside the Stocks Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the QOS verdict screens under the stocks tab (`/stocks/verdicts`), drop the 판정 tab, show a "판정 대기 N건" row on the stocks screen, and make the cards say what to judge.

**Architecture:** Frontend routes and one row on `Stocks`; old `/verdicts*` URLs redirect; the hub push points at the new URL. Card copy changes in `VerdictCard.tsx` only. Ships as 0.19.2.

**Tech Stack:** React 18 + react-router-dom 6 + vitest (frontend), Node `node:test` (hub).

**Spec:** `docs/superpowers/specs/2026-12-09-verdicts-in-stocks-design.md`

## Global Constraints

- Tabs after the change: 대화 · 코드 · 주식 · 나 (four).
- New paths: list `/stocks/verdicts` (inside `AppShell`, 주식 tab active, no extra back button), detail `/stocks/verdicts/:id` (full screen, back → `/stocks/verdicts`).
- Old paths redirect with `replace`: `/verdicts` → `/stocks/verdicts`, `/verdicts/:id` → `/stocks/verdicts/:id`.
- Stocks row text: `판정 대기 ${N}건`, N = `pending.length + audit.length`; hidden when N is 0 or `qosInbox()` rejects.
- Push url: `'/stocks/verdicts'`.
- `HINT_KO` copy, verbatim: supported `문장이 이 주장을 그대로 말함`, wrong_direction `같은 얘기지만 방향이 반대(늘어남↔줄어듦, 공급↔고객)`, unsupported `문장에 이런 말이 없음`, not_claim `사실 주장이 아님(인사말·법적 고지 등)`.
- Entity card with context: the ask line ends with `이름이 있는 회사·기관·제품이면 추가, 일반적인 말이면 거절하세요.`
- Blind rule unchanged: before a verdict button is pressed, no verifier verdict is on screen.
- Versions: `VERSION`, `hub/package.json`, `hub/package-lock.json` → 0.19.2; `frontend/package.json`, `frontend/package-lock.json` → 0.7.2.
- No new dependencies.

## Review Focus

1. `/stocks/verdicts` and `/stocks/verdicts/:id` must not be captured by `/stocks/:symbol` or `/stocks/:symbol/ask` — Task 1 route tests.
2. An old push for `/verdicts/prop%3A01JABC` must land on the same proposal (id with `:` survives the redirect) — Task 1 route test.
3. The stocks screen with a failing or empty inbox shows no row and no error, and the rest renders — Task 1 Stocks tests.
4. 주식 tab is the active tab on `/stocks/verdicts` — Task 1 route test.
5. The new hint copy must not leak the verifier verdict before a press — Task 2 keeps the existing blind tests green.

---

### Task 1: Move the verdict screens under 주식

**Files:**
- Modify: `frontend/src/App.tsx` (routes), `frontend/src/lib/tabs.ts`, `frontend/src/screens/Stocks.tsx`, `frontend/src/screens/Stocks.module.css` (only if a new class is needed), `frontend/src/screens/Verdicts.tsx` (list → detail links, detail back link), `hub/src/qos.js:67`
- Test: `frontend/src/App.test.tsx`, `frontend/src/components/TabBar.test.tsx`, `frontend/src/screens/Stocks.test.tsx`, `frontend/src/screens/Verdicts.test.tsx`, `hub/src/qos.test.js:108`

**Interfaces:**
- Consumes: `qosInbox(): Promise<QosInbox>` from `lib/api` (has `pending: []`, `audit: []`).
- Produces: routes above; nothing new exported.

- [ ] **Step 1: Write the failing tests**
  - `App.test.tsx`: mock `./screens/Verdicts` as `{ Verdicts: () => <div>VERDICTS</div>, VerdictDetail: () => <div>DETAIL</div> }` and `./screens/StockScreen` as `{ StockScreen: () => <div>STOCK</div> }`; add to the `it.each` table `['/stocks/verdicts', 'VERDICTS']`, `['/verdicts', 'VERDICTS']`, `['/stocks/verdicts/p1', 'DETAIL']`, `['/stocks/NVDA', 'STOCK']`.
  - `it('an old push link keeps its id')`: render `/verdicts/prop%3A01JABC` with a probe route or `useLocation` probe and assert the final pathname is `/stocks/verdicts/prop%3A01JABC` (or that `DETAIL` renders and a `useParams` probe reads `prop:01JABC`).
  - `it('주식 is the active tab on the verdict list')`: at `/stocks/verdicts`, the nav link labelled `주식` has the active class / `aria-current="page"`.
  - `TabBar.test.tsx`: labels equal `['대화', '코드', '주식', '나']`.
  - `Stocks.test.tsx`: add `qosInbox: vi.fn()` to the mocked api; default `mockResolvedValue({ pending: [], audit: [] })`.
    - `it('shows 판정 대기 with pending plus audit and links to the list')`: pending 2 + audit 1 → link with text `판정 대기 3건` and `href="/stocks/verdicts"`.
    - `it('hides the verdict row when nothing waits')`: 0 + 0 → `queryByText(/판정 대기/)` is null.
    - `it('hides the verdict row when the inbox fails')`: `mockRejectedValue(new Error('x'))` → no row, holdings still render.
  - `Verdicts.test.tsx`: clicking a pending cell navigates to `/stocks/verdicts/p1` (probe route).
  - `hub/src/qos.test.js:108`: expected push `url: '/stocks/verdicts'`.

- [ ] **Step 2: Run them and see them fail**

Run: `cd frontend && npx vitest run src/App.test.tsx src/components/TabBar.test.tsx src/screens/Stocks.test.tsx src/screens/Verdicts.test.tsx`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement**
  - `App.tsx`: routes `/stocks/verdicts` (`<AppShell><Verdicts /></AppShell>`) and `/stocks/verdicts/:id` (`<VerdictDetail />`); `/verdicts` → `<Navigate to="/stocks/verdicts" replace />`; `/verdicts/:id` → a two-line component that reads `useParams().id` and returns `<Navigate to={`/stocks/verdicts/${encodeURIComponent(id)}`} replace />`.
  - `tabs.ts`: remove the 판정 entry and the now-unused `IconCheck` import; comment lists four tabs.
  - `Stocks.tsx`: one more effect calling `qosInbox()`; when N > 0, render a `<Link to="/stocks/verdicts">` row `판정 대기 {N}건` right under the search label, reusing the existing `styles.card`/`styles.row` look. Swallow rejection.
  - `Verdicts.tsx`: list navigates to `/stocks/verdicts/${encodeURIComponent(id)}`; detail back `Link` to `/stocks/verdicts`.
  - `hub/src/qos.js`: push `url: '/stocks/verdicts'`.

- [ ] **Step 4: Run frontend and hub tests**

Run: `cd frontend && npx vitest run && npx tsc --noEmit -p .` — Expected: all pass.
Run: `cd hub && ([ -d node_modules ] || npm ci --no-audit --no-fund) && node --test src/qos.test.js` — Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src hub/src/qos.js hub/src/qos.test.js
git commit -m "feat(frontend): Put the verdict screens under the stocks tab"
```

### Task 2: Say what to judge on the cards, and 0.19.2

**Files:**
- Modify: `frontend/src/components/VerdictCard.tsx` (`HINT_KO`, entity ask line), `VERSION`, `hub/package.json`, `hub/package-lock.json`, `frontend/package.json`, `frontend/package-lock.json`
- Test: `frontend/src/components/VerdictCard.test.tsx`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: nothing exported.

- [ ] **Step 1: Write the failing tests**
  - In the existing hints test, assert each Global Constraints `HINT_KO` string is on screen.
  - `it('tells how to judge a new entity')`: a `create_entity` card with context shows text containing `이름이 있는 회사·기관·제품이면 추가, 일반적인 말이면 거절하세요.`
- [ ] **Step 2: Run and see them fail** — `cd frontend && npx vitest run src/components/VerdictCard.test.tsx`
- [ ] **Step 3: Implement** — replace the four `HINT_KO` values; append the sentence to the context ask string (keep the existing first two sentences). Bump the five version fields (only the package's own `version` keys in the lockfiles).
- [ ] **Step 4: Run all frontend tests and typecheck** — `cd frontend && npx vitest run && npx tsc --noEmit -p .` — all pass.
- [ ] **Step 5: Commit**

```bash
git add frontend/src/components VERSION hub/package.json hub/package-lock.json frontend/package.json frontend/package-lock.json
git commit -m "feat(frontend): Tell what each verdict means and when to add an entity; 0.19.2"
```
