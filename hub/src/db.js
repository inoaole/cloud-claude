// SQLite timeline — the Hub-plane spine (Sprint 5, v1a). Append-only events table.
// better-sqlite3: synchronous (no callback churn), fast, and it compiles on the hub (node20).
// node:sqlite would be simpler but it's node22+ experimental and the hub is node20 — so it's out.
import Database from 'better-sqlite3';
import path from 'node:path';
import { mkdirSync } from 'node:fs';

/** Open (and create/migrate) the timeline db. Pass ':memory:' in tests. */
export function openDb(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL'); // readers (/timeline) don't block the writer (/ingest)
  db.pragma('synchronous = NORMAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      event_id       TEXT PRIMARY KEY,   -- deterministic → INSERT OR IGNORE = idempotent
      device_id      TEXT NOT NULL,
      kind           TEXT NOT NULL,
      ts_device      INTEGER NOT NULL,   -- epoch ms (device clock)
      ts_hub         INTEGER NOT NULL,   -- epoch ms (hub receive; the trusted tie-break)
      schema_version INTEGER NOT NULL,
      payload        TEXT NOT NULL       -- JSON, per-kind
    );
    CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts_device);
    CREATE INDEX IF NOT EXISTS idx_events_device_kind ON events(device_id, kind);
    CREATE INDEX IF NOT EXISTS idx_events_kind_ts ON events(kind, ts_device);

    -- One-line evening reflections (Sprint 6). MUTABLE (edited in place) — deliberately a
    -- separate table so the events log stays append-only observations. Kept forever.
    CREATE TABLE IF NOT EXISTS notes (
      date       TEXT PRIMARY KEY,   -- local date YYYY-MM-DD (one line per day of MY life)
      tz         TEXT NOT NULL,      -- tz the note was written in (metadata, not part of the key)
      text       TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- Morning market briefings. Keyed by run_id, NOT date: a degraded briefing gets re-run
    -- and corrected the same morning, and a date key would make that correction unstorable.
    -- "Current" for a date is the newest created_at.
    -- payload stays whole (undecomposed) in Phase 1 — the schema is still moving, and columns
    -- would force a migration every time it does.
    CREATE TABLE IF NOT EXISTS briefings (
      run_id     TEXT PRIMARY KEY,
      date       TEXT NOT NULL,      -- local (Asia/Seoul) date the briefing is FOR
      status     TEXT NOT NULL,      -- ok | degraded | failed
      payload    TEXT NOT NULL,      -- the whole briefing JSON
      audio_path TEXT,               -- filename only; NULL when generation failed
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_briefings_date ON briefings(date, created_at);

    -- Agent sessions (stage 1). Kept so a hub restart can find running turns and resume
    -- reading the device's log at log_offset. turn_offset = where the current turn began.
    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY, device_id TEXT NOT NULL, title TEXT NOT NULL, cwd TEXT,
      provider TEXT NOT NULL, model TEXT, status TEXT NOT NULL, conversation_id TEXT,
      log_offset INTEGER NOT NULL DEFAULT 0, turn_offset INTEGER NOT NULL DEFAULT 0,
      turn_started_at INTEGER, created_at INTEGER NOT NULL
    );
    -- The replayable chat, bounded per session in sessions.js.
    CREATE TABLE IF NOT EXISTS transcript_events (
      session_id TEXT NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL,
      PRIMARY KEY (session_id, seq)
    );

    -- Small app settings (stage 2): character name and color, home session id.
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    -- Web push subscriptions (one per phone/browser). keys = JSON {p256dh, auth}.
    CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY, keys TEXT NOT NULL, created_at INTEGER NOT NULL
    );

    -- Stage 4: a push the worker may not do itself waits here for the phone (approvals.js).
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, device_id TEXT NOT NULL, cwd TEXT NOT NULL,
      action TEXT NOT NULL,            -- 'push' (the only one in stage 4)
      branch TEXT NOT NULL, sha TEXT NOT NULL,
      status TEXT NOT NULL,            -- pending | running | done | failed | denied | expired
      output TEXT, created_at INTEGER NOT NULL, decided_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);
  `);
  // Stage 4 task fields: ask before pushing, the commit the task started from, its diff stat (JSON).
  addColumn(db, 'agent_sessions', 'ask_push', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(db, 'agent_sessions', 'base_sha', 'TEXT');
  addColumn(db, 'agent_sessions', 'diff', 'TEXT');
  addColumn(db, 'agent_sessions', 'repo', 'TEXT'); // 0.15.0: owner/name of a hub-workspace task
  addColumn(db, 'agent_sessions', 'kind', "TEXT NOT NULL DEFAULT 'agent'"); // 0.17.0: 'stock' = an ask about a stock
  // 0.18.0: what was sent while the slot was taken (started when it frees), and when the last turn ended.
  addColumn(db, 'agent_sessions', 'pending', 'TEXT');
  addColumn(db, 'agent_sessions', 'pending_at', 'INTEGER');
  addColumn(db, 'agent_sessions', 'turn_ended_at', 'INTEGER');
  return db;
}

function addColumn(db, table, name, decl) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${decl}`);
  }
}

/** Store one briefing. Idempotent on run_id: a retried POST is a no-op, not a duplicate. */
export function insertBriefing(db, row) {
  const res = db.prepare(`
    INSERT OR IGNORE INTO briefings (run_id, date, status, payload, audio_path, created_at)
    VALUES (@run_id, @date, @status, @payload, @audio_path, @created_at)
  `).run(row);
  return res.changes === 1;
}

/**
 * Newest briefing for a local date, or null — but a `failed` record never masks
 * a delivered one.
 *
 * Plain `created_at DESC` lost a real briefing: the 06:30 run published
 * `degraded` with full content, then `market-briefing-failed.service` fired at
 * 09:02 and its bare failure record became "latest". The phone showed "the
 * generator failed" on a morning whose briefing was sitting in the table.
 *
 * The reporter exists so that a runner dying before its `finally` is not
 * mistaken for a quiet morning. That is about the ABSENCE of a briefing. Once
 * one has been delivered, a later failure report is news about a process, not
 * about the day, and it must not replace what the user came to read.
 *
 * Failures are still stored and still surface when they are all the day has —
 * every row is kept for forensics, it just cannot outrank real content.
 */
export function latestBriefing(db, date) {
  return db.prepare(`
    SELECT run_id, date, status, payload, audio_path, created_at
    FROM briefings WHERE date = ?
    ORDER BY (status = 'failed') ASC, created_at DESC, run_id DESC
    LIMIT 1
  `).get(date) ?? null;
}

/**
 * Insert a batch idempotently in ONE transaction (one fsync for the whole batch, not per-row).
 * `INSERT OR IGNORE` drops rows whose event_id already exists (restart/retry dedup).
 * Returns { accepted, ignored }.
 */
export function insertEvents(db, events, tsHub) {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO events
      (event_id, device_id, kind, ts_device, ts_hub, schema_version, payload)
    VALUES (@event_id, @device_id, @kind, @ts_device, @ts_hub, @schema_version, @payload)
  `);
  const rows = events.map((e) => ({
    event_id: e.event_id,
    device_id: e.device_id,
    kind: e.kind,
    ts_device: e.ts_device,
    ts_hub: tsHub,
    schema_version: e.schema_version,
    payload: JSON.stringify(e.payload),
  }));
  const run = db.transaction((batch) => {
    let accepted = 0;
    for (const r of batch) accepted += stmt.run(r).changes; // changes = 1 inserted / 0 ignored
    return accepted;
  });
  const accepted = run(rows);
  return { accepted, ignored: rows.length - accepted };
}

/**
 * Read the timeline. Filters on REAL COLUMNS only (device/kind/ts range) — no JSON-field
 * querying into payload until the read model settles (Sprint 6). Tie-break the ordering with
 * ts_hub + event_id so a bad laptop clock (ts_device jump) can't scramble the sequence.
 */
export function queryTimeline(db, opts = {}) {
  const clauses = [];
  const params = {};
  if (opts.device) { clauses.push('device_id = @device'); params.device = opts.device; }
  if (opts.kind) { clauses.push('kind = @kind'); params.kind = opts.kind; }
  if (opts.since != null && Number.isFinite(opts.since)) { clauses.push('ts_device >= @since'); params.since = opts.since; }
  if (opts.until != null && Number.isFinite(opts.until)) { clauses.push('ts_device <= @until'); params.until = opts.until; }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 1000);
  const rows = db.prepare(`
    SELECT event_id, device_id, kind, ts_device, ts_hub, schema_version, payload
    FROM events ${where}
    ORDER BY ts_device DESC, ts_hub DESC, event_id
    LIMIT ${limit}
  `).all(params);
  return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
}

/** For the price trend: per date, the same row latestBriefing would pick, for the newest
    `limit` dates, returned oldest first. */
export function latestBriefingsByDate(db, limit) {
  const dates = db.prepare('SELECT DISTINCT date FROM briefings ORDER BY date DESC LIMIT ?').all(limit).map((r) => r.date);
  return dates.reverse().map((date) => latestBriefing(db, date)).filter(Boolean)
    .map(({ date, payload }) => ({ date, payload }));
}

/** The newest non-failed briefing of any date, or null. */
export function lastBriefing(db) {
  // A failed record is news about a run, not data to show: the last GOOD one.
  return db.prepare(`
    SELECT run_id, date, status, payload, audio_path, created_at FROM briefings
    WHERE status != 'failed' ORDER BY date DESC, created_at DESC, run_id DESC LIMIT 1
  `).get() ?? null;
}

