# 0.16.1: The home assistant starts fresh on its own — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** The home assistant's agy conversation starts fresh when the assistant asks (with its summary), after 40 turns, after 6 hours idle, on a new day, or when the owner taps "새 대화".

**Architecture:** `homePrepare` decides fresh-or-not before each home turn from settings (`homeDay`, `homeFresh`, `homeTurns`) and the session's last `turnStartedAt`. When fresh, it clears `conversationId`, adds the preamble (plus the summary when there is one), and posts a `note`. A hub tool and an API route set `homeFresh`.

**Tech Stack:** Node 20 hub (`node --test`); React 18 + vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-home-fresh-start-design.md`

## Global Constraints
- **Copy:** Korean, 해요체, no emoji.
  - The note: `새 대화를 시작했어요.`
  - The summary header: `[지난 대화 요약]`
  - The button: `새 대화`
- **Limits:** `FRESH_TURNS = 40`, `FRESH_IDLE_MS = 6 * 3600 * 1000`. The summary is cut to 1,000 characters.
- **Scope:** only the home session changes. Workspace and device sessions are untouched.
- **Version and gate:**
  - Version `0.16.1` (`VERSION`, `hub/package.json`, `hub/package-lock.json`).
  - Gate: `cd hub && npm test`; `cd frontend && npm test && npm run build`.

## Review Focus
1. **A tool call mid-turn.** The tool must not clear `conversationId` itself: the turn's `result` would write it back. It only sets `homeFresh`, which the *next* turn reads. Tested in Task 1.
2. **A morning message pending when fresh.** It must still be passed on after the preamble. The existing test stays green.
3. **First turn ever (no `turnStartedAt`).** It is not "idle". Tested in Task 1.

---

### Task 1: Hub — when to start fresh, the tool, the route

**Files:**
- `hub/src/home.js`
- `hub/src/hub-tools.js` (`fresh_start`)
- `hub/src/server.js` (pass `post` to `homePrepare`; `POST /api/me/fresh`)
- Tests: `hub/src/home.test.js`, `hub/src/hub-tools.test.js`

**Interfaces:**
- `homePrepare({ me, store, tz, now, post? })` → `(session, text) => string`. `post(id, evt)` is optional and is called once per fresh start with `{type:'note', text:'새 대화를 시작했어요.', at}`. It is not called on the very first conversation (no `conversationId` and no earlier turn).
- `requestFresh(me, summary = '')`: sets `homeFresh` to the trimmed summary, cut to 1,000 characters. It is exported from `home.js`.
- Tool `fresh_start`:
  - input `{ summary: string }`;
  - calls `requestFresh`;
  - returns `{text: '다음 메시지부터 새 대화로 시작해요.'}`.
- `POST /api/me/fresh` → `requestFresh(me, '')` → `204`.

- [ ] **Step 1: Failing tests** (`home.test.js`):
  - **`homeFresh` with a summary:**
    - the conversation is cleared;
    - the input starts with the preamble, then `[지난 대화 요약]\n<summary>\n\n`, then the text;
    - `homeFresh` is removed;
    - `post` gets the note.
  - **Empty `homeFresh`:** fresh, with no summary block.
  - **40 turns:** after 40 prepared turns in one conversation, the 41st is fresh. A fresh start resets the count.
  - **Idle:** with `turnStartedAt` 6 hours + 1 ms ago, the turn is fresh. At 5 hours it is not. With no `turnStartedAt`, it is not fresh.
  - **The tool:** in `hub-tools.test.js`, `fresh_start({summary:'x'})` sets `homeFresh` to `'x'` and does not touch `conversationId`.
- [ ] **Step 2: Watch them fail.**
- [ ] **Step 3: Implement.**
  - Settings keys: `homeFresh`, where null means none pending (use a delete or a sentinel; the builder picks), and `homeTurns`.
  - The preamble gains one line: `한 주제가 끝났거나 대화가 길어졌다고 느끼면 fresh_start 도구에 지금까지를 몇 줄로 요약해 넘긴다.`
- [ ] **Step 4:** `cd hub && npm test` passes.
- [ ] **Step 5: Commit.** Message: `feat(hub): the home assistant starts fresh when it asks, after 40 turns, or after 6 idle hours`

### Task 2: App — "새 대화" on home

**Files:**
- `frontend/src/lib/api.ts` (`freshHome()` → `POST /api/me/fresh`)
- `frontend/src/screens/Home.tsx` (+ css)
- Test: `frontend/src/screens/Home.test.tsx`

- [ ] **Step 1: Failing test.**
  - Tapping the character opens a sheet with `새 대화`.
  - Tapping that calls `freshHome` once and closes the sheet.
- [ ] **Step 2: Watch it fail.** **Step 3: Implement.** The character and name chip become one button: `aria-label="<name> 메뉴"`. Use the existing `Sheet`.
- [ ] **Step 4:** `cd frontend && npm test && npm run build` passes.
- [ ] **Step 5: Commit.** Message: `feat(app): 새 대화 on home`

### Task 3: Version, review, PR
- [ ] Bump the version to `0.16.1` and run the gate.
- [ ] Final review (fresh reviewer, with the Review Focus above).
- [ ] Open the PR as inoaole. The user merges.
- [ ] Deploy.
- [ ] The user checks: tap 새 대화 and ask something; the assistant greets afresh.
