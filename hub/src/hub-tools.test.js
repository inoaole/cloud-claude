import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createSessionStore } from './sessions.js';
import { createMe } from './me.js';
import { handleSaveNote } from './notes.js';
import { createHubTools } from './hub-tools.js';

const NOW = Date.parse('2026-12-03T03:00:00Z'); // 12:00 KST
const DEVICES = [
  { id: 'hub', label: 'Hub', role: 'hub', enabled: true },
  { id: 'mini', label: 'Mac mini', sshUser: 'u', sshHost: 'mini', enabled: true },
];

function setup({ probe = 'online', run = async () => ({ code: 0, stdout: 'ok' }) } = {}) {
  const db = openDb(':memory:');
  const store = createSessionStore(db);
  const me = createMe(db);
  const calls = [];
  const tools = createHubTools({
    db, store, me,
    loadDevices: async () => DEVICES,
    readStatus: async () => ({}),
    probe: async (devs) => devs.map((d) => ({ id: d.id, label: d.label, os: null, status: probe, reason: probe === 'online' ? null : 'asleep', detail: probe === 'online' ? '' : 'Offline or asleep' })),
    run: async (cmd) => { calls.push(cmd); return run(cmd); },
    commandOpts: { hubKeyPath: '/k' },
    tz: 'Asia/Seoul',
    now: () => NOW,
  });
  const call = (name, args = {}) => tools.find((t) => t.name === name).call(args);
  return { db, store, me, tools, call, calls };
}

test('tools are the ten named ones', () => {
  assert.deepEqual(setup().tools.map((t) => t.name),
    ['timeline', 'stocks', 'devices', 'tasks', 'device_ls', 'device_read', 'device_git', 'device_processes', 'device_find', 'fresh_start']);
});

test('fresh_start leaves the summary for the next turn and does not touch the running conversation', async () => {
  const { store, me, call } = setup();
  const s = store.create({ deviceId: 'hub', title: '홈', provider: 'gemini', model: 'm' });
  store.update(s.id, { conversationId: 'c1' });
  const r = await call('fresh_start', { summary: '  주식 얘기 끝. 내일 NVDA 다시 보기로 함.  ' });
  assert.equal(r.text, '다음 메시지부터 새 대화로 시작해요.');
  assert.equal(me.getSetting('homeFresh'), '주식 얘기 끝. 내일 NVDA 다시 보기로 함.');
  assert.equal(store.get(s.id).conversationId, 'c1');
});

test("timeline returns today's note", async () => {
  const { db, call } = setup();
  handleSaveNote(db, { date: '2026-12-03', tz: 'Asia/Seoul', text: '배포한 날' }, NOW);
  const r = await call('timeline');
  const body = JSON.parse(r.text);
  assert.equal(body.date, '2026-12-03');
  assert.equal(body.note, '배포한 날');
  assert.equal('pulse' in body, false);
});

test('timeline with a bad date is an error, not a throw', async () => {
  const r = await setup().call('timeline', { date: 'yesterday' });
  assert.equal(r.isError, true);
});

test('tasks leaves the home session out', async () => {
  const { store, me, call } = setup();
  const home = store.create({ deviceId: 'hub', title: '홈', provider: 'gemini' });
  me.setHomeSessionId(home.id);
  store.create({ deviceId: 'mini', title: 'fix login', provider: 'gemini' });
  const rows = JSON.parse((await call('tasks')).text);
  assert.deepEqual(rows.map((r) => r.title), ['fix login']);
});

test('device tool on an offline device answers without running a command', async () => {
  const { call, calls } = setup({ probe: 'offline' });
  const r = await call('device_git', { device: 'mini', path: '~/api-server' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Could not reach Mac mini \(mini\)/);
  assert.equal(calls.length, 0);
});

test('unknown device names the devices tool', async () => {
  const r = await setup().call('device_ls', { device: 'nas', path: '~' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Unknown device: nas\. Call devices/);
});

test('exit 4 is a refusal', async () => {
  const r = await setup({ run: async () => ({ code: 4, stdout: '' }) }).call('device_read', { device: 'mini', path: '~/.ssh/id' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Refused/);
});

test('exit 255 is not reachable', async () => {
  const r = await setup({ run: async () => ({ code: 255, stdout: '' }) }).call('device_git', { device: 'mini', path: '~/x' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Could not reach Mac mini \(mini\) over ssh/);
});

test('binary read is not shown', async () => {
  const r = await setup({ run: async () => ({ code: 0, stdout: 'ab\0cd' }) }).call('device_read', { device: 'mini', path: '~/a.bin' });
  assert.equal(r.text, 'Binary file, not shown.');
});

test('a device verb runs the fixed command on that device', async () => {
  const { call, calls } = setup({ run: async () => ({ code: 0, stdout: '## main' }) });
  const r = await call('device_git', { device: 'mini', path: '~/api-server' });
  assert.equal(r.text, '## main');
  assert.equal(calls[0].file, 'ssh');
  assert.match(calls[0].args.at(-1), /git -C "\$r" status/);
});

test('stocks with no briefing says missing, not zero', async () => {
  const body = JSON.parse((await setup().call('stocks')).text);
  assert.equal(body.state, 'missing');
  assert.equal('checks' in body, false);
});

test('long output is cut', async () => {
  const r = await setup({ run: async () => ({ code: 0, stdout: 'x'.repeat(20000) }) }).call('device_processes', { device: 'mini' });
  assert.ok(r.text.length <= 16000 + 10);
  assert.match(r.text, /… \(cut\)$/);
});

test('stocks says a failed briefing failed', async () => {
  const { db, call } = setup();
  const { insertBriefing } = await import('./db.js');
  insertBriefing(db, { run_id: 'r1', date: '2026-12-03', status: 'failed', payload: JSON.stringify({ date: '2026-12-03', status: 'failed', watchlist_checks: [] }), audio_path: null, created_at: NOW });
  const body = JSON.parse((await call('stocks')).text);
  assert.equal(body.status, 'failed');
});

test('device_find filters by name, case-insensitive, on the folder name', async () => {
  const { call } = setup({ run: async () => ({ code: 0, stdout: '/h/x/cloud_claude/.git\n/h/y/Other/.git\n' }) });
  const r = await call('device_find', { device: 'mini', name: 'CLOUD' });
  assert.equal(r.text, '/h/x/cloud_claude');
});

test('device_find with no match says so', async () => {
  const { call } = setup({ run: async () => ({ code: 0, stdout: '/h/x/cloud_claude/.git\n' }) });
  const r = await call('device_find', { device: 'mini', name: 'zzz' });
  assert.match(r.text, /No git project named "zzz"/);
});

test('device_find on an offline device runs nothing', async () => {
  const { call, calls } = setup({ probe: 'offline' });
  const r = await call('device_find', { device: 'mini', name: 'x' });
  assert.equal(r.isError, true);
  assert.equal(calls.length, 0);
});
