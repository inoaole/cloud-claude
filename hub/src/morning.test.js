import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, insertBriefing } from './db.js';
import { createSessionStore } from './sessions.js';
import { createMorning, gatherMorning, morningText, changed } from './morning.js';
import { agyUsage } from './agent.js';

const KST = (iso) => Date.parse(`${iso}+09:00`);
const FACTS = { date: '2026-12-04', tasks: [{ title: 'fix login', ok: true }], stocks: { state: 'ready', triggered: [] }, yesterday: { commitCount: 0, sessions: 0 }, offline: [] };
const QUIET = { ...FACTS, tasks: [], stocks: { state: 'pending', triggered: [] } };

function setup({ facts = FACTS, left = 0.8, gemini = async () => '좋은 아침이에요. 밤사이 작업 하나가 끝났어요.', busy = false, map = new Map(), onIdle } = {}) {
  let now = KST('2026-12-04T09:10:00');
  const calls = { gemini: 0, posts: [], pushes: [] };
  const morning = createMorning({
    settings: { get: (k) => map.get(k) ?? null, set: (k, v) => map.set(k, String(v)) },
    gather: async () => facts,
    runGemini: async (...a) => { calls.gemini += 1; return gemini(...a); },
    usage: async () => left,
    post: (evt) => calls.posts.push(evt),
    push: (p) => calls.pushes.push(p),
    homeBusy: () => busy,
    name: () => '모모',
    tz: 'Asia/Seoul',
    now: () => now,
    onIdle,
  });
  return { morning, calls, map, at: (iso) => { now = KST(iso); } };
}

test('before 06:00 nothing happens', async () => {
  const h = setup();
  h.at('2026-12-04T05:50:00');
  await h.morning.maybeRun('briefing');
  assert.equal(h.calls.posts.length, 0);
  assert.equal(h.map.get('morningDate'), undefined);
});

test('tick before 09:00 waits; briefing at 07:10 runs', async () => {
  const h = setup();
  h.at('2026-12-04T07:10:00');
  await h.morning.maybeRun('tick');
  assert.equal(h.calls.posts.length, 0);
  await h.morning.maybeRun('briefing');
  assert.equal(h.calls.posts.length, 1);
  assert.equal(h.calls.posts[0].type, 'morning');
  assert.equal(h.calls.posts[0].text, '좋은 아침이에요. 밤사이 작업 하나가 끝났어요.');
  assert.deepEqual(h.calls.pushes, [{ title: '모모', body: '좋은 아침이에요. 밤사이 작업 하나가 끝났어요.', url: '/', sessionId: 'morning' }]);
});

test('runs once a day across instances', async () => {
  const map = new Map();
  const a = setup({ map });
  await a.morning.maybeRun('tick');
  const b = setup({ map });
  await b.morning.maybeRun('tick');
  await b.morning.maybeRun('briefing');
  assert.equal(a.calls.posts.length + b.calls.posts.length, 1);
  assert.equal(a.calls.pushes.length + b.calls.pushes.length, 1);
});

test('two calls at once still run once', async () => {
  const h = setup();
  await Promise.all([h.morning.maybeRun('tick'), h.morning.maybeRun('briefing')]);
  assert.equal(h.calls.posts.length, 1);
});

test('nothing changed: no agy, no post, no push', async () => {
  const h = setup({ facts: QUIET });
  await h.morning.maybeRun('tick');
  assert.equal(h.calls.gemini, 0);
  assert.equal(h.calls.posts.length, 0);
  assert.equal(h.calls.pushes.length, 0);
  assert.equal(h.map.get('morningDate'), '2026-12-04');
});

test('low quota uses the code text', async () => {
  const h = setup({ left: 0.05 });
  await h.morning.maybeRun('tick');
  assert.equal(h.calls.gemini, 0);
  assert.equal(h.calls.posts[0].text, morningText(FACTS));
});

test('agy failure uses the code text', async () => {
  const h = setup({ gemini: async () => { throw new Error('exit 1'); } });
  await h.morning.maybeRun('tick');
  assert.equal(h.calls.posts[0].text, morningText(FACTS));
});

test('busy home turn defers without marking the day', async () => {
  const h = setup({ busy: true });
  await h.morning.maybeRun('tick');
  assert.equal(h.calls.posts.length, 0);
  assert.equal(h.map.get('morningDate'), undefined);
});

test('morningText says unknown stocks as not received', () => {
  const t = morningText({ ...FACTS, tasks: [{ title: 'a', ok: true }, { title: 'b', ok: false }], stocks: { state: 'missing', triggered: [] }, offline: ['MacBook Pro'] });
  assert.equal(t, '좋은 아침이에요. 어제부터 작업 2개가 끝났어요 (실패 1개). 오늘 주식 브리핑은 아직 못 받았어요. MacBook Pro에 연결이 안 돼요.');
  assert.equal(morningText({ ...QUIET, stocks: { state: 'ready', triggered: ['AAA', 'BBB'] } }), '좋은 아침이에요. 손절 규칙에 닿은 종목이 있어요: AAA, BBB.');
});

test('changed: tasks, triggered stocks, yesterday commits or a fresh briefing; offline or missing alone do not', () => {
  assert.equal(changed(FACTS), true);
  assert.equal(changed({ ...QUIET, stocks: { state: 'ready', triggered: ['AAA'] } }), true);
  assert.equal(changed({ ...QUIET, yesterday: { commitCount: 3, sessions: 1 } }), true);
  assert.equal(changed({ ...QUIET, stocks: { state: 'missing', triggered: [] }, offline: ['MacBook Pro'] }), false);
});

test('gatherMorning counts only tasks finished after since and leaves home out', () => {
  const db = openDb(':memory:');
  const store = createSessionStore(db);
  const since = KST('2026-12-03T09:00:00');
  const home = store.create({ deviceId: 'hub', title: '홈', provider: 'gemini' });
  const old = store.create({ deviceId: 'mac', title: 'old', provider: 'gemini' });
  const night = store.create({ deviceId: 'mac', title: 'night', provider: 'gemini' });
  const running = store.create({ deviceId: 'mac', title: 'still', provider: 'gemini' });
  for (const [s, at, ok, status] of [[home, since + 1, true, 'idle'], [old, since - 1, true, 'idle'], [night, since + 5, false, 'idle'], [running, since + 5, null, 'running']]) {
    store.update(s.id, { turnStartedAt: at, status });
    if (ok !== null) store.append(s.id, { type: 'result', ok });
  }
  insertBriefing(db, { run_id: 'r1', date: '2026-12-04', status: 'ok', payload: JSON.stringify({ date: '2026-12-04', watchlist_checks: [{ ticker: 'AAA', triggered: true }, { ticker: 'BBB', triggered: false }] }), audio_path: null, created_at: since });
  const f = gatherMorning({
    db, store, homeSessionId: home.id, tz: 'Asia/Seoul', now: KST('2026-12-04T09:10:00'), since,
    devices: [{ id: 'mac', label: 'MacBook Pro', status: 'offline' }, { id: 'hub', label: 'Hub', status: 'online' }],
  });
  assert.equal(f.date, '2026-12-04');
  assert.deepEqual(f.tasks, [{ title: 'night', ok: false }]);
  assert.deepEqual(f.stocks, { state: 'ready', triggered: ['AAA'] });
  assert.deepEqual(f.offline, ['MacBook Pro']);
  assert.deepEqual(f.yesterday, { commitCount: 0, sessions: 0 });
});

test('agyUsage reads the weekly fraction and is null on garbage', async () => {
  const out = JSON.stringify({ command: { data: { groups: [
    { buckets: [{ id: 'gemini-weekly', remaining_fraction: 0.42 }, { id: 'gemini-5h', remaining_fraction: 0.01 }] },
    { buckets: [{ id: 'other-weekly', remaining_fraction: 1 }] },
  ] } } });
  const exec = (stdout, fail = false) => (_f, _a, _o, cb) => cb(fail ? new Error('x') : null, stdout);
  assert.equal(await agyUsage(exec(out)), 0.42);
  assert.equal(await agyUsage(exec('not json')), null);
  assert.equal(await agyUsage(exec(out, true)), null);
  assert.equal(await agyUsage(exec('{}')), null);
});

test('the code text names every reason changed() counts', () => {
  const only = (over) => ({ ...QUIET, ...over });
  for (const [facts, needle] of [
    [only({ tasks: [{ title: 'a', ok: true }] }), '작업 1개'],
    [only({ stocks: { state: 'ready', triggered: ['AAA'] } }), 'AAA'],
    [only({ yesterday: { commitCount: 3, sessions: 1 } }), '어제 커밋 3개'],
    [only({ stocks: { state: 'ready', triggered: [] } }), '오늘 주식 브리핑이 왔어요'],
  ]) {
    assert.equal(changed(facts), true);
    assert.ok(morningText(facts).includes(needle), `${morningText(facts)} lacks ${needle}`);
  }
});

test("a failed briefing for today is not news that looks calm", () => {
  const db = openDb(':memory:');
  const store = createSessionStore(db);
  const now = KST('2026-12-04T09:10:00');
  insertBriefing(db, { run_id: 'r1', date: '2026-12-04', status: 'failed', payload: JSON.stringify({ date: '2026-12-04', status: 'failed', watchlist_checks: [] }), audio_path: null, created_at: now });
  const f = gatherMorning({ db, store, homeSessionId: null, tz: 'Asia/Seoul', now, since: now - 864e5, devices: [] });
  assert.equal(f.stocks.state, 'failed');
  assert.equal(changed(f), false);
  assert.ok(morningText({ ...f, tasks: [{ title: 'a', ok: true }] }).includes('오늘 주식 브리핑이 실패했어요'));
});

test('running() is true while the morning call runs, false after', async () => {
  let release;
  const h = setup({ gemini: () => new Promise((r) => { release = () => r('좋은 아침이에요.'); }) });
  assert.equal(h.morning.running(), false);
  const p = h.morning.maybeRun('tick');
  await new Promise((r) => setImmediate(r));
  assert.equal(h.morning.running(), true);
  release();
  await p;
  assert.equal(h.morning.running(), false);
});

test('running() is false again after a failure', async () => {
  const h = setup({ gemini: async () => { throw new Error('x'); } });
  await h.morning.maybeRun('tick');
  assert.equal(h.morning.running(), false);
});

test('Final: when the run is over (not running any more) onIdle is told, also when nothing changed or it failed', async () => {
  for (const opts of [{}, { facts: QUIET, map: new Map([['morningAt', '1']]) }, { gemini: async () => { throw new Error('x'); } }]) {
    const seen = [];
    let h;
    h = setup({ ...opts, onIdle: () => seen.push(h.morning.running()) });
    await h.morning.maybeRun('briefing');
    assert.deepEqual(seen, [false]);
  }
});
