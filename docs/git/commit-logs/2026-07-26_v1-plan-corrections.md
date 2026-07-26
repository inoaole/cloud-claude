# Commit Log — 2026-07-26 · v1 plan corrections

- `docs: resolve v1 terminal preflight conflicts`
  Keep oversized OSC payloads suppressed until their terminator, and restrict automatic Terminal
  reconnection to abnormal network loss or service restart so multiple tabs cannot replace each
  other in a reconnect loop.
