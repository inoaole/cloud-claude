# Commit Log — 2026-07-26 · terminal resilience

- `feat(pty): sanitize streaming terminal output`
  Add a stateful terminal-output sanitizer that removes BEL- and ST-terminated OSC sequences
  across chunk boundaries, preserves non-OSC escape sequences, bounds oversized OSC payloads,
  and safely rejoins split Unicode surrogate pairs. The focused sanitizer suite passes all 3
  tests, and the full Hub suite passes all 91 tests.
