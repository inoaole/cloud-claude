import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleBriefing, latestFor, kstParts, stopRulePush } from './market.js';
import { openDb, insertBriefing, latestBriefing } from './db.js';

const DEV = 'briefing-runner';
const TOKEN = 'tok-briefing-secret';
const devices = [
  { id: DEV, ingestToken: TOKEN },
  { id: 'notoken' },
  { id: 'disabled', ingestToken: TOKEN, enabled: false },
];
const auth = `Bearer ${TOKEN}`;

const briefing = (over = {}) => ({
  device_id: DEV,
  run_id: '2026-08-18T06:30:00Z',
  date: '2026-08-18',
  status: 'ok',
  candidates: [],
  audio: { path: '2026-08-18T06:30:00Z.mp3' },
  ...over,
});

function stubInsert() {
  const rows = [];
  return { fn: (row) => { rows.push(row); return true; }, rows };
}

// ── auth ──────────────────────────────────────────────────────────────────────

test('valid bearer stores the briefing', () => {
  const ins = stubInsert();
  const r = handleBriefing({ devices, body: briefing(), authHeader: auth, insertFn: ins.fn });
  assert.equal(r.status, 200);
  assert.equal(ins.rows.length, 1);
});

test('bad/absent bearer is 401 and stores nothing', () => {
  const ins = stubInsert();
  for (const header of [undefined, 'Bearer wrong', 'Basic x']) {
    const r = handleBriefing({ devices, body: briefing(), authHeader: header, insertFn: ins.fn });
    assert.equal(r.status, 401);
  }
  assert.equal(ins.rows.length, 0);
});

test('disabled device cannot post (kill switch covers briefings too)', () => {
  const ins = stubInsert();
  const r = handleBriefing({
    devices, body: briefing({ device_id: 'disabled' }), authHeader: auth, insertFn: ins.fn,
  });
  assert.equal(r.status, 401);
});

// ── validation ────────────────────────────────────────────────────────────────

test('rejects a missing or malformed run_id', () => {
  const ins = stubInsert();
  for (const run_id of [undefined, '', 'has space', 'x'.repeat(65)]) {
    const r = handleBriefing({ devices, body: briefing({ run_id }), authHeader: auth, insertFn: ins.fn });
    assert.equal(r.status, 400, String(run_id));
    assert.equal(r.body.error, 'bad_run_id');
  }
});

test('rejects a bad date', () => {
  const ins = stubInsert();
  const r = handleBriefing({ devices, body: briefing({ date: '18/08/2026' }), authHeader: auth, insertFn: ins.fn });
  assert.equal(r.body.error, 'bad_date');
});

test('rejects a status outside the three-value enum', () => {
  const ins = stubInsert();
  for (const status of ['fine', 'OK', undefined, 'error']) {
    const r = handleBriefing({ devices, body: briefing({ status }), authHeader: auth, insertFn: ins.fn });
    assert.equal(r.body.error, 'bad_status', String(status));
  }
});

test('accepts all three real statuses', () => {
  const ins = stubInsert();
  for (const status of ['ok', 'degraded', 'failed']) {
    const r = handleBriefing({ devices, body: briefing({ status }), authHeader: auth, insertFn: ins.fn });
    assert.equal(r.status, 200, status);
  }
});

test('a failed briefing may carry no audio', () => {
  const ins = stubInsert();
  const r = handleBriefing({
    devices, body: briefing({ status: 'failed', audio: undefined }), authHeader: auth, insertFn: ins.fn,
  });
  assert.equal(r.status, 200);
  assert.equal(ins.rows[0].audio_path, null);
});

test('audio path may not escape the served directory', () => {
  const ins = stubInsert();
  for (const p of ['../../.env', 'sub/dir.mp3', '/etc/passwd']) {
    const r = handleBriefing({
      devices, body: briefing({ audio: { path: p } }), authHeader: auth, insertFn: ins.fn,
    });
    assert.equal(r.body.error, 'bad_audio_path', p);
  }
});

// ── idempotency + correction ──────────────────────────────────────────────────

test('same run_id twice stores one row; a new run_id corrects the day', () => {
  const db = openDb(':memory:');
  const row = (run_id, status) => ({
    run_id, date: '2026-08-18', status, payload: JSON.stringify({ run_id, status }),
    audio_path: null, created_at: run_id.length,
  });

  assert.equal(insertBriefing(db, row('run-a', 'degraded')), true);
  assert.equal(insertBriefing(db, row('run-a', 'degraded')), false); // retry is a no-op
  assert.equal(insertBriefing(db, row('run-bb', 'ok')), true);       // correction accepted

  // Newest wins — this is what makes a same-morning re-run actually fix the day.
  assert.equal(latestBriefing(db, '2026-08-18').run_id, 'run-bb');
});

test('a later failure record never masks a delivered briefing', () => {
  // Regression, 2026-08-19: the 06:30 run published `degraded` with full content,
  // then market-briefing-failed.service fired at 09:02 and its bare failure
  // record became "latest". The phone said the generator had failed on a morning
  // whose briefing was sitting in the table.
  const db = openDb(':memory:');
  const row = (run_id, status, created_at) => ({
    run_id, date: '2026-08-19', status, payload: JSON.stringify({ run_id, status }),
    audio_path: null, created_at,
  });

  insertBriefing(db, row('real-0630', 'degraded', 1000));
  insertBriefing(db, row('onfailure-0902', 'failed', 2000)); // newer, but empty

  assert.equal(latestBriefing(db, '2026-08-19').run_id, 'real-0630');
});

test('a failure still surfaces when it is all the day has', () => {
  // The reporter's whole purpose: a dead runner must not read as a quiet morning.
  const db = openDb(':memory:');
  insertBriefing(db, {
    run_id: 'onfailure-only', date: '2026-08-20', status: 'failed',
    payload: JSON.stringify({ status: 'failed' }), audio_path: null, created_at: 1000,
  });

  assert.equal(latestBriefing(db, '2026-08-20').status, 'failed');
});

test('a newer real briefing still overrides an older failure', () => {
  const db = openDb(':memory:');
  const row = (run_id, status, created_at) => ({
    run_id, date: '2026-08-21', status, payload: '{}', audio_path: null, created_at,
  });

  insertBriefing(db, row('early-failure', 'failed', 1000));
  insertBriefing(db, row('retry-ok', 'ok', 2000));

  assert.equal(latestBriefing(db, '2026-08-21').run_id, 'retry-ok');
});

// ── latest: ready / pending / missing ─────────────────────────────────────────

const AUG18_0500_KST = Date.UTC(2026, 7, 17, 20, 0); // 05:00 KST on 2026-08-18
const AUG18_0800_KST = Date.UTC(2026, 7, 17, 23, 0); // 08:00 KST on 2026-08-18

test('kstParts maps a UTC instant to the Seoul civil date', () => {
  const p = kstParts(AUG18_0500_KST);
  assert.equal(p.date, '2026-08-18');
  assert.equal(p.minutes, 5 * 60);
});

test('ready when a briefing exists for today', () => {
  const get = () => ({ run_id: 'r1', payload: JSON.stringify({ status: 'ok' }) });
  const out = latestFor(get, AUG18_0800_KST);
  assert.equal(out.state, 'ready');
  assert.equal(out.briefing.status, 'ok');
});

test('pending before the 06:30 deadline', () => {
  const out = latestFor(() => null, AUG18_0500_KST);
  assert.equal(out.state, 'pending');
  assert.match(out.expected_at, /^2026-08-18T06:30/);
});

test('missing after the deadline — the hub says so on its own authority', () => {
  // The runner cannot report a machine that was powered off, so absence has to be
  // judged here rather than inferred from silence.
  const out = latestFor(() => null, AUG18_0800_KST);
  assert.equal(out.state, 'missing');
});

// ── Price trend (stage 2) ────────────────────────────────────────────────────
import { trendFrom } from './market.js';
import { latestBriefingsByDate } from './db.js';

const payload = (date, checks) => JSON.stringify({ date, watchlist_checks: checks });
const chk = (ticker, price) => ({ ticker, price });

test('trendFrom lines up prices by date and leaves gaps as null', () => {
  const rows = [
    { date: '2026-11-28', payload: payload('2026-11-28', [chk('AAA', 120), chk('BBB', 38), chk('CCC', 161)]) },
    { date: '2026-12-01', payload: payload('2026-12-01', [chk('AAA', 118.2), chk('BBB', null)]) },
  ];
  assert.deepEqual(trendFrom(rows), {
    dates: ['2026-11-28', '2026-12-01'],
    prices: { AAA: [120, 118.2], BBB: [38, null], CCC: [161, null] },
  });
});

test('trendFrom with no rows is empty, not an error', () => {
  assert.deepEqual(trendFrom([]), { dates: [], prices: {} });
});

test("latestBriefingsByDate: a failed record never hides that day's real briefing, oldest first, last N days", () => {
  const db = openDb(':memory:');
  const put = (run_id, date, status, created_at, checks = []) => insertBriefing(db, { run_id, date, status, payload: payload(date, checks), audio_path: null, created_at });
  put('a', '2026-11-27', 'ok', 1, [chk('X', 1)]);
  put('b', '2026-11-28', 'ok', 2, [chk('X', 2)]);
  put('c', '2026-11-28', 'failed', 3);
  put('d', '2026-12-01', 'degraded', 4, [chk('X', 3)]);
  const rows = latestBriefingsByDate(db, 2);
  assert.deepEqual(rows.map((r) => r.date), ['2026-11-28', '2026-12-01']);
  assert.deepEqual(JSON.parse(rows[0].payload).watchlist_checks, [chk('X', 2)]);
});

test('latestFor: with nothing for today, also hands back the last briefing it has, with its date', () => {
  const now = Date.parse('2026-12-03T09:00:00+09:00');
  const last = { run_id: 'r1', date: '2026-12-01', payload: JSON.stringify({ date: '2026-12-01', watchlist_checks: [] }) };
  const r = latestFor(() => null, now, () => last);
  assert.equal(r.state, 'missing');
  assert.deepEqual(r.last, { date: '2026-12-01', watchlist_checks: [] });
  assert.equal(latestFor(() => null, now, () => null).last, undefined);
});

// ── Final review fixes (stage 2) ─────────────────────────────────────────────
import { lastBriefing } from './db.js';

test('C2: lastBriefing never hands back a failed record', () => {
  const db = openDb(':memory:');
  const put = (run_id, date, status, created_at) => insertBriefing(db, { run_id, date, status, payload: JSON.stringify({ date, status }), audio_path: null, created_at });
  put('a', '2026-12-01', 'ok', 1);
  put('b', '2026-12-02', 'failed', 2);
  assert.equal(lastBriefing(db).date, '2026-12-01');
});

test('C2: a failed briefing today also carries the last good one', () => {
  const now = Date.parse('2026-12-03T09:00:00+09:00');
  const today = { run_id: 't', date: '2026-12-03', status: 'failed', payload: JSON.stringify({ date: '2026-12-03', status: 'failed' }) };
  const last = { run_id: 'l', date: '2026-12-01', payload: JSON.stringify({ date: '2026-12-01', status: 'ok', watchlist_checks: [] }) };
  const r = latestFor(() => today, now, () => last);
  assert.equal(r.state, 'ready');
  assert.equal(r.briefing.status, 'failed');
  assert.equal(r.last.date, '2026-12-01');
});

test('stopRulePush lists triggered tickers', () => {
  assert.deepEqual(stopRulePush({ status: 'ok', watchlist_checks: [{ ticker: 'AAA', triggered: true }, { ticker: 'BBB', triggered: false }, { ticker: 'CCC', triggered: true }] }),
    { title: '손절 규칙에 닿았어요', body: 'AAA, CCC', url: '/stocks' });
});

test('stopRulePush is null with nothing triggered, a failed briefing, or no checks', () => {
  assert.equal(stopRulePush({ status: 'ok', watchlist_checks: [{ ticker: 'AAA', triggered: false }] }), null);
  assert.equal(stopRulePush({ status: 'failed', watchlist_checks: [{ ticker: 'AAA', triggered: true }] }), null);
  assert.equal(stopRulePush({ status: 'ok' }), null);
  assert.equal(stopRulePush(null), null);
});
