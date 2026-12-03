# Home assistant starts fresh on its own — short design

Status: approved by the owner, 2026-12-04 ("ㄱㄱ 좋다").

## Why
- The home assistant runs one agy conversation for the whole day (`home.js` already starts a new one each day).
- Within a day the context keeps growing, and every turn re-reads all of it.
- The owner cannot reset it, and wants the assistant to be able to compact or restart itself.

## What
The next home turn starts a fresh agy conversation when any of these holds:
1. **New day:** as today.
2. **The assistant asked:**
   - A new hub tool, `fresh_start({summary})`, which the assistant calls when a topic is done or the conversation got long.
   - The summary (at most 1,000 characters) opens the next conversation as `[지난 대화 요약]`.
   - This is the compact.
3. **40 turns** since the conversation began (safety net, no summary).
4. **6 hours idle** since the last turn started.
5. **The owner asked:** "새 대화" on home.

When it starts fresh:
- The phone's chat gets one line, `새 대화를 시작했어요.` (a `note` event).
- The visible history stays.
- Long-lived things stay in the hub note, as today.

## Not
- Workspace and device conversations.
- An extra model call to summarize: the summary is the assistant's own, written when it calls the tool.

## Approaches
- **Rejected:** a hub-side compaction pass (one extra model call per reset). It costs quota, and the assistant already has the context to write the summary itself.

## Calls made by the author
- **Where "새 대화" lives:** tapping the character or name chip opens a sheet with "새 대화". The header has no third button in the mockup.
- **Settings:** `homeFresh` (pending summary; empty means fresh without a summary) and `homeTurns` (turn count since fresh), both in the `settings` table.
- **Version:** 0.16.1.
