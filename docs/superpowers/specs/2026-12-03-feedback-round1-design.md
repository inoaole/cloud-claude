# Feedback round 1 (after 0.15.2): design

2026-12-03. User feedback after the first real hub-workspace task (golf-ai README task, allowed → pushed, worked end to end).
Order agreed with the user: **A → B → C**, one plan each.

## A. Two bugs (small change, one sensible way — approved order)

**A1. "맡기기" is slow.**
- Cause (measured on the hub): `POST /sessions` for a workspace task answers only after `canPush` (~0.4 s), `syncMirror` (~1 s fetch; a first mirror clone of a big repo is much longer) and the clone as `ccworker` (golf-ai, 137 MB mirror / 93 MB tree: 5.1 s plain, 5.5 s shallow, 11.5 s under load). The phone waits the whole time.
- Also: the user's tap created **two** golf-ai tasks 0.9 s apart (double submit). One lost the busy race and was undone.
- Design:
  - Answer at once: validate (token, repo name, busy, push permission), create the session (status `starting`), return 201.
  - Sync, clone and the first turn run in the background.
  - Progress is posted into the task chat as a short status event: "저장소를 받는 중이에요" → "작업을 시작했어요". A failure ends the task with the reason, and nothing is left half-made.
  - The new-task screen navigates at once.
  - Double submit is guarded in the client (a ref, not only the disabled state).
  - A shallow or shared clone is not worth it (measured); not done.

**A2. Keyboard pushes the screen up.**
- Cause: the home shell (`AppShell fill`) follows `visualViewport.height` but is not `position: fixed` and ignores `offsetTop`, so iOS scrolls the whole document to show the input. `DeviceConsole` already does it right (fixed + `--vvh` + resize and scroll listeners).
- Design: one shared hook for "pin to the visual viewport" (fixed, height = vv.height, top = vv.offsetTop), used by the home shell and the task screen. When the keyboard opens, the chat stays scrolled to the bottom if it was at the bottom. Verified on the user's iPhone; jsdom cannot show it.

## B. Screens in the Companion language (brainstorm next)

- The task detail (`DeviceConsole` + `AgentChat` console variant: English, "You", tool chips) and the machines screen are still the old UI. Make them match home (bubbles, cards, Korean, mockup TASK DETAIL).
- Workers get their own profile (another character) so a task never looks like the home assistant.
- Open: worker name and look, what the machine detail shows now that tasks run only in the hub workspace, where the terminal lives.

## C. Stocks (brainstorm after B)

- User's words: the graph is partly broken, and "-$25 (0.3%) ~추정" is unreadable. Is it loss from principal or today's move? (It is today's change against the previous briefing.)
- Wants: clear labels (total P&L against cost vs today's change), KRW and USD both, a clearer chart, searching other tickers, asking the AI.
- Constraints found:
  - Prices come only from the daily briefing, with no FX in the payload (keys: `watchlist_checks[].{ticker, price, position{quantity, avg_cost, pnl_rate}}`, …).
  - The spec lists real-time quotes as a non-goal.
  - Yahoo Finance is the cheapest source; the briefing generator already uses yfinance.
  - An "ask the AI" chat with web access conflicts with the spec rule "no device lookups and web in one conversation", so it needs its own conversation or no web.
