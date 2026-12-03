import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createSessionStore } from './sessions.js';
import { createApprovals, parseAfterTurn, pushCommand, afterTurnCommand, headCommand, changedFilesCommand, parseChangedFiles } from './approvals.js';

const H = 'a'.repeat(40);
const B = 'b'.repeat(40);
const R = 'c'.repeat(40);
const DEVICE = { id: 'mac', label: 'MacBook', role: 'hub', enabled: true };
// afterTurn stdout lines: head, branch, remoteHead ('' if none), 'origin' or '', shortstat
const AFTER = (head = H, branch = 'fix/login', remote = '', origin = 'origin') =>
  `${head}\n${branch}\n${remote}\n${origin}\n 2 files changed, 10 insertions(+), 3 deletions(-)\n`;

function setup({ after = AFTER(), push = { code: 0, stdout: 'ok' }, session = {}, devices = [DEVICE], workspace } = {}) {
  const db = openDb(':memory:');
  const store = createSessionStore(db);
  const home = store.create({ deviceId: 'mac', provider: 'gemini' });
  const s = store.create({ deviceId: 'mac', cwd: '/r/api-server', provider: 'gemini', baseSha: B, ...session });
  const posted = [];
  const pushes = [];
  let pushRuns = 0;
  const run = async (cmd) => {
    const inner = cmd.args.at(-1);
    if (inner.includes('git push')) { pushRuns += 1; return typeof push === 'function' ? push(inner) : push; }
    return typeof after === 'string' ? { code: 0, stdout: after } : after;
  };
  const a = createApprovals({
    db, store, run,
    loadDevices: async () => devices,
    post: (sessionId, evt) => posted.push({ sessionId, evt }),
    notify: (p) => pushes.push(p),
    homeId: () => home.id,
    workspace,
    commandOpts: {},
    now: () => 1000,
  });
  return { db, store, a, s: store.get(s.id), home, posted, pushes, runs: () => pushRuns };
}

test('parseAfterTurn reads the five lines', () => {
  assert.deepEqual(parseAfterTurn(AFTER()), { head: H, branch: 'fix/login', remoteHead: '', hasOrigin: true, diff: { files: 2, ins: 10, del: 3 } });
  assert.deepEqual(parseAfterTurn(`${H}\nb\n\norigin\n\n`).diff, { files: 0, ins: 0, del: 0 });
  assert.deepEqual(parseAfterTurn(`${H}\nb\n\norigin\n 1 file changed, 1 insertion(+)\n`).diff, { files: 1, ins: 1, del: 0 });
});

test('afterTurn stores the diff and opens one approval with a push', async () => {
  const { a, s, store, posted, pushes, home } = setup();
  assert.equal(await a.afterTurn(s, { ok: true }), true);
  assert.deepEqual(store.get(s.id).diff, { files: 2, ins: 10, del: 3 });
  const [p] = a.list('pending');
  assert.equal(p.command, 'git push origin fix/login');
  assert.equal(p.repo, 'api-server');
  assert.equal(p.sessionId, s.id);
  const evts = posted.filter((e) => e.evt.type === 'approval');
  assert.deepEqual(evts.map((e) => e.sessionId).sort(), [home.id, s.id].sort());
  assert.deepEqual(evts[0].evt, { type: 'approval', id: p.id, repo: 'api-server', branch: 'fix/login', device: 'MacBook', command: 'git push origin fix/login', at: 1000 });
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].title, 'api-server에 올려도 될까요');
  assert.equal(pushes[0].body, 'fix/login · MacBook');
  assert.equal(pushes[0].url, `/machines/mac?session=${s.id}`);
});

test('no approval when: failed turn, home, no cwd, detached HEAD, no origin, head == remote, head == base', async () => {
  const cases = [
    { final: { ok: false } },
    { home: true },
    { session: { cwd: null } },
    { after: AFTER(H, '') },
    { after: AFTER(H, 'fix/login', '', '') },
    { after: AFTER(H, 'fix/login', H) },
    { after: AFTER(B) },
    { after: { code: 1, stdout: 'fatal: not a git repository' } },
  ];
  for (const c of cases) {
    const { a, s, home, pushes } = setup(c);
    const target = c.home ? home : s;
    assert.equal(await a.afterTurn(target, c.final ?? { ok: true }), false, JSON.stringify(c));
    assert.deepEqual(a.list('pending'), [], JSON.stringify(c));
    assert.equal(pushes.length, 0);
  }
});

test('the diff is stored even when there is nothing to push', async () => {
  const { a, s, store } = setup({ after: AFTER(H, 'fix/login', H) });
  await a.afterTurn(s, { ok: true });
  assert.deepEqual(store.get(s.id).diff, { files: 2, ins: 10, del: 3 });
});

test('unsafe branch is refused (no approval)', async () => {
  for (const branch of ['x;rm -rf ~', '-f', 'a..b', 'x.lock', 'a b', 'x/']) {
    const { a, s } = setup({ after: AFTER(H, branch) });
    assert.equal(await a.afterTurn(s, { ok: true }), false, branch);
    assert.deepEqual(a.list(), [], branch);
  }
});

test('askPush false pushes without asking and lets the normal end push go', async () => {
  const { a, s, pushes, runs } = setup({ session: { askPush: false } });
  assert.equal(await a.afterTurn(s, { ok: true }), false);
  assert.equal(runs(), 1);
  assert.equal(a.list()[0].status, 'done');
  assert.equal(pushes.length, 0);
});

test('decide is once', async () => {
  const { a, s, runs } = setup();
  await a.afterTurn(s, { ok: true });
  const { id } = a.list('pending')[0];
  const [r1, r2] = await Promise.all([a.decide(id, true), a.decide(id, true)]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  assert.equal(runs(), 1);
  assert.equal(a.list()[0].status, 'done');
  assert.equal((await a.decide('nope', true)).status, 404);
});

test('push pins the sha', async () => {
  let seen = '';
  const { a, s } = setup({ push: (inner) => { seen = inner; return { code: 0, stdout: '' }; } });
  await a.afterTurn(s, { ok: true });
  await a.decide(a.list('pending')[0].id, true);
  assert.match(seen, new RegExp(`git push origin '${H}:refs/heads/fix/login'`));
  assert.doesNotMatch(seen, / -f| --force| -u/);
  const inner = pushCommand(DEVICE, '/r/x', H, 'main').args.at(-1);
  assert.match(inner, /^cd '\/r\/x' && git push origin/);
  assert.throws(() => pushCommand(DEVICE, '/r/x', 'HEAD', 'main'));
  assert.throws(() => pushCommand(DEVICE, '/r/x y', H, 'main'));
});

test('allow posts running then done to the task and home chats', async () => {
  const { a, s, posted } = setup();
  await a.afterTurn(s, { ok: true });
  const { id } = a.list('pending')[0];
  const r = await a.decide(id, true);
  assert.equal(r.approval.status, 'done');
  const ups = posted.filter((e) => e.evt.type === 'approval_update' && e.sessionId === s.id).map((e) => e.evt.status);
  assert.deepEqual(ups, ['running', 'done']);
  assert.equal(posted.filter((e) => e.evt.type === 'approval_update').length, 4);
});

test('deny closes the row without running anything', async () => {
  const { a, s, posted, runs } = setup();
  await a.afterTurn(s, { ok: true });
  const r = await a.decide(a.list('pending')[0].id, false);
  assert.equal(r.approval.status, 'denied');
  assert.equal(runs(), 0);
  assert.ok(posted.some((e) => e.evt.type === 'approval_update' && e.evt.status === 'denied'));
});

test('unreachable push fails with output', async () => {
  const { a, s } = setup({ push: { code: 255, stdout: '' } });
  await a.afterTurn(s, { ok: true });
  const r = await a.decide(a.list('pending')[0].id, true);
  assert.equal(r.approval.status, 'failed');
  assert.equal(r.approval.output, 'Could not reach MacBook over ssh.');
});

test('a rejected push fails with git output; a gone device fails without running', async () => {
  const { a, s } = setup({ push: { code: 1, stdout: ' ! [rejected] (non-fast-forward)\n' } });
  await a.afterTurn(s, { ok: true });
  const r = await a.decide(a.list('pending')[0].id, true);
  assert.equal(r.approval.status, 'failed');
  assert.match(r.approval.output, /non-fast-forward/);

  const g = setup();
  await g.a.afterTurn(g.s, { ok: true });
  const id = g.a.list('pending')[0].id;
  g.db.prepare("UPDATE approvals SET device_id = 'gone' WHERE id = ?").run(id);
  const r2 = await g.a.decide(id, true);
  assert.equal(r2.approval.status, 'failed');
  assert.equal(g.runs(), 0);
});

test('a newer approval expires the older one; same sha does not open a second', async () => {
  let after = AFTER(H);
  const { a, s, pushes } = setup({ after: { get code() { return 0; }, get stdout() { return after; } } });
  await a.afterTurn(s, { ok: true });
  assert.equal(await a.afterTurn(s, { ok: true }), true);
  assert.equal(a.list().length, 1);
  assert.equal(pushes.length, 1);
  after = AFTER('d'.repeat(40));
  await a.afterTurn(s, { ok: true });
  const byStatus = Object.fromEntries(a.list().map((x) => [x.status, x]));
  assert.ok(byStatus.expired);
  assert.equal(a.list('pending').length, 1);
});

test('recover fails running rows', () => {
  const { a, db } = setup();
  db.prepare(`INSERT INTO approvals (id, session_id, device_id, cwd, action, branch, sha, status, created_at)
    VALUES ('x', 's', 'mac', '/r', 'push', 'b', ?, 'running', 1)`).run(H);
  a.recover();
  const [row] = a.list();
  assert.equal(row.status, 'failed');
  assert.equal(row.output, '허브가 다시 시작돼서 결과를 몰라요.');
});

test('headCommand and afterTurnCommand quote cwd and base', () => {
  assert.match(headCommand(DEVICE, '/r/x').args.at(-1), /^cd '\/r\/x' && git rev-parse HEAD$/);
  assert.match(afterTurnCommand(DEVICE, '/r/x', B).args.at(-1), new RegExp(`git diff --shortstat '${B}'`));
  assert.throws(() => afterTurnCommand(DEVICE, '/r/x', 'HEAD;rm'));
});

test('afterTurnCommand really prints the five lines parseAfterTurn reads', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ap-')));
  const remote = `${dir}/remote.git`;
  const repo = `${dir}/repo`;
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', remote);
  git('init', '-q', '-b', 'main', repo);
  fs.writeFileSync(`${repo}/a.txt`, 'one\n');
  git('-C', repo, 'add', '.'); git('-C', repo, 'commit', '-qm', 'one');
  git('-C', repo, 'remote', 'add', 'origin', remote);
  git('-C', repo, 'push', '-q', 'origin', 'main');
  const base = git('-C', repo, 'rev-parse', 'HEAD');
  git('-C', repo, 'switch', '-q', '-c', 'fix/x');
  fs.writeFileSync(`${repo}/a.txt`, 'two\nthree\n');
  git('-C', repo, 'commit', '-qam', 'two');
  const head = git('-C', repo, 'rev-parse', 'HEAD');
  const { args } = afterTurnCommand({ id: 'h', role: 'hub' }, repo, base);
  const r = spawnSync('bash', ['-c', args.at(-1)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(parseAfterTurn(r.stdout), { head, branch: 'fix/x', remoteHead: '', hasOrigin: true, diff: { files: 1, ins: 2, del: 1 } });
  // Not a repo: non-zero, so afterTurn skips it.
  assert.notEqual(spawnSync('bash', ['-c', afterTurnCommand({ id: 'h', role: 'hub' }, dir, null).args.at(-1)]).status, 0);
});

test('Final I1: expiring an older approval tells its cards', async () => {
  let after = AFTER(H);
  const { a, s, posted } = setup({ after: { get code() { return 0; }, get stdout() { return after; } } });
  await a.afterTurn(s, { ok: true });
  const old = a.list('pending')[0].id;
  after = AFTER('d'.repeat(40));
  await a.afterTurn(s, { ok: true });
  const ups = posted.filter((e) => e.evt.type === 'approval_update' && e.evt.id === old);
  assert.equal(ups.length, 2); // task chat and home
  assert.equal(ups[0].evt.status, 'expired');
});

test('Final I1: recover tells the cards of a push the restart cut off', () => {
  const { a, db, posted, s } = setup();
  db.prepare(`INSERT INTO approvals (id, session_id, device_id, cwd, action, branch, sha, status, created_at)
    VALUES ('x', ?, 'mac', '/r', 'push', 'b', ?, 'running', 1)`).run(s.id, H);
  a.recover();
  const ups = posted.filter((e) => e.evt.type === 'approval_update' && e.evt.id === 'x');
  assert.ok(ups.length >= 1);
  assert.deepEqual(ups[0].evt, { type: 'approval_update', id: 'x', status: 'failed', output: '허브가 다시 시작돼서 결과를 몰라요.' });
});

test('Final I3: a denied or pushed commit is not asked about again; a failed one is', async () => {
  for (const [allow, push, again] of [[false, { code: 0, stdout: '' }, false], [true, { code: 0, stdout: '' }, false], [true, { code: 1, stdout: 'rejected' }, true]]) {
    const { a, s, pushes } = setup({ push });
    await a.afterTurn(s, { ok: true });
    await a.decide(a.list('pending')[0].id, allow);
    const before = pushes.length;
    assert.equal(await a.afterTurn(s, { ok: true }), again, `${allow}/${push.code}`);
    assert.equal(a.list('pending').length, again ? 1 : 0);
    assert.equal(pushes.length, before + (again ? 1 : 0));
  }
});

test('Final: parseAfterTurn skips anything a login shell printed before the marker', () => {
  assert.equal(parseAfterTurn(`Welcome!\nmotd line\n@@cc-after\n${AFTER()}`).head, H);
  assert.match(afterTurnCommand(DEVICE, '/r/x', B).args.at(-1), /echo @@cc-after/);
});

const WS = { id: 'mac', label: '작업 공간', role: 'hub', runAs: 'ccworker', enabled: true };

test('a workspace approval pushes through the mirror with the session repo', async () => {
  const seen = [];
  const workspace = { mirrorRoot: '/srv/m', pushFromMirror: async (a) => { seen.push(a); return { code: 0, output: '' }; } };
  const { a, s, runs } = setup({ devices: [WS], workspace, session: { repo: 'o/api-server', cwd: '/home/ccworker/work/api-server-abcdefgh' } });
  await a.afterTurn(s, { ok: true });
  const r = await a.decide(a.list('pending')[0].id, true);
  assert.equal(r.approval.status, 'done');
  assert.equal(runs(), 0); // not the ssh push
  assert.deepEqual(seen, [{ mirror: '/srv/m/o__api-server.git', dir: '/home/ccworker/work/api-server-abcdefgh', runAs: 'ccworker', fullName: 'o/api-server', sha: H, branch: 'fix/login' }]);
});

test('a pinned sha gone from the clone fails with the reason', async () => {
  const workspace = { mirrorRoot: '/srv/m', pushFromMirror: async () => ({ code: 1, output: '그 커밋이 작업 폴더에 없어요.' }) };
  const { a, s } = setup({ devices: [WS], workspace, session: { repo: 'o/r' } });
  await a.afterTurn(s, { ok: true });
  const r = await a.decide(a.list('pending')[0].id, true);
  assert.equal(r.approval.status, 'failed');
  assert.equal(r.approval.output, '그 커밋이 작업 폴더에 없어요.');
});

test('allowing after the task was deleted fails without pushing', async () => {
  let pushed = 0;
  const workspace = { mirrorRoot: '/srv/m', pushFromMirror: async () => { pushed += 1; return { code: 0, output: '' }; } };
  const { a, s, store } = setup({ devices: [WS], workspace, session: { repo: 'o/r' } });
  await a.afterTurn(s, { ok: true });
  store.remove(s.id);
  const r = await a.decide(a.list('pending')[0].id, true);
  assert.equal(r.approval.status, 'failed');
  assert.equal(r.approval.output, '작업이 지워져서 올릴 수 없어요.');
  assert.equal(pushed, 0);
});

test('Final: a workspace task is named by its repo, not its clone folder', async () => {
  const workspace = { mirrorRoot: '/srv/m', pushFromMirror: async () => ({ code: 0, output: '' }) };
  const { a, s, pushes, posted } = setup({ devices: [WS], workspace, session: { repo: 'o/cloud-claude', cwd: '/home/ccworker/work/cloud-claude-Ab3_x9Qz' } });
  await a.afterTurn(s, { ok: true });
  assert.equal(pushes[0].title, 'cloud-claude에 올려도 될까요');
  assert.equal(a.list()[0].repo, 'cloud-claude');
  assert.equal(posted.find((e) => e.evt.type === 'approval').evt.repo, 'cloud-claude');
});

test('parseChangedFiles reads the count, then ins/del/path lines (spaces, Korean, binary); skips junk', () => {
  assert.deepEqual(parseChangedFiles('3\n2\t1\tsrc/a b.ts\n-\t-\timg.png\n5\t0\t새 파일.md\nnot a line\n'), {
    total: 3,
    files: [{ path: 'src/a b.ts', ins: 2, del: 1 }, { path: 'img.png', ins: null, del: null }, { path: '새 파일.md', ins: 5, del: 0 }],
  });
  assert.deepEqual(parseChangedFiles(''), { total: 0, files: [] });
});

test('changedFilesCommand refuses a bad base or folder, and runs as the workspace user', () => {
  const B = 'a'.repeat(40);
  assert.throws(() => changedFilesCommand({ id: 'h', role: 'hub' }, '/r/x', 'HEAD;rm'));
  assert.throws(() => changedFilesCommand({ id: 'h', role: 'hub' }, 'relative', B));
  const ws = changedFilesCommand({ id: 'w', role: 'hub', runAs: 'ccworker' }, '/home/ccworker/work/r-abcdefgh', B);
  assert.equal(ws.file, 'sudo');
  assert.deepEqual(ws.args.slice(0, 4), ['-n', '-u', 'ccworker', '-H']);
});

test('changedFilesCommand against a real repo: edited, new (Korean name, spaces) and binary files', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-files-')));
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main', dir);
  fs.writeFileSync(`${dir}/a.txt`, 'one\n');
  git('-C', dir, 'add', '.'); git('-C', dir, 'commit', '-qm', 'one');
  const base = git('-C', dir, 'rev-parse', 'HEAD');
  fs.writeFileSync(`${dir}/a.txt`, 'two\nthree\n');
  fs.writeFileSync(`${dir}/새 파일.md`, 'x\ny\nz\n');
  fs.writeFileSync(`${dir}/img.bin`, Buffer.from([0, 1, 2, 0, 255]));
  const { args } = changedFilesCommand({ id: 'h', role: 'hub' }, dir, base);
  const r = spawnSync('bash', ['-c', args.at(-1)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const got = parseChangedFiles(r.stdout);
  assert.equal(got.total, 3);
  assert.deepEqual(got.files.sort((x, y) => x.path.localeCompare(y.path)), [
    { path: 'a.txt', ins: 2, del: 1 }, { path: 'img.bin', ins: null, del: null }, { path: '새 파일.md', ins: 3, del: 0 },
  ]);
  // The folder is gone: a non-zero exit, which the route answers with 410.
  assert.notEqual(spawnSync('bash', ['-c', changedFilesCommand({ id: 'h', role: 'hub' }, `${dir}/nope`, base).args.at(-1)]).status, 0);
});
