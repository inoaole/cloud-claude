import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  repoOk, mirrorPath, workPath, syncMirror, cloneCommand, pushFromMirror, listRepos, runLocal, workspaceBusy, canPush,
  prepareTask, PREP_TEXT,
} from './workspace.js';

const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();

test('repoOk refuses traversal, extra slashes, spaces and option-looking names', () => {
  for (const ok of ['inoaole/cloud-claude', 'a/b.c_d-1']) assert.equal(repoOk(ok), true, ok);
  for (const bad of ['../x', 'a/../b', 'a/..', 'o/a..b', 'o/..x', 'a/b/c', 'a b/c', '-x/y', 'a/-y', 'a/', '/b', '', null, 42]) {
    assert.equal(repoOk(bad), false, String(bad));
  }
});

test('mirror and work paths', () => {
  assert.equal(mirrorPath('/srv/m', 'o/r'), '/srv/m/o__r.git');
  assert.equal(workPath('/home/w/work', 'o/r', 'abcdefgh'), '/home/w/work/r-abcdefgh');
  assert.throws(() => mirrorPath('/srv/m', '../x'));
  assert.throws(() => workPath('/w', 'o/r', 'bad id'));
});

test('the token is never in argv: it travels in CC_GH_TOKEN', async () => {
  const calls = [];
  const run = async (cmd, opts) => { calls.push({ cmd, opts }); return { code: 0, stdout: '' }; };
  await syncMirror({ fullName: 'o/r', root: '/nonexistent-root', token: 'SECRET', run });
  assert.ok(calls.length > 0);
  for (const { cmd, opts } of calls) {
    assert.ok(!cmd.args.some((a) => a.includes('SECRET')), cmd.args.join(' '));
    assert.equal(opts.env.CC_GH_TOKEN, 'SECRET');
  }
  assert.ok(calls[0].cmd.args.includes('https://github.com/o/r.git'));
});

test('a failed sync reports git output', async () => {
  const r = await syncMirror({ fullName: 'o/r', root: '/nonexistent-root', token: 't', run: async () => ({ code: 128, stdout: 'fatal: Authentication failed' }) });
  assert.deepEqual(r, { ok: false, output: 'fatal: Authentication failed' });
});

test('end to end against local bare repos standing in for GitHub', async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ws-')));
  const gh = `${tmp}/gh`;
  fs.mkdirSync(`${gh}/o`, { recursive: true });
  git('init', '-q', '--bare', '-b', 'main', `${gh}/o/r.git`);
  git('clone', '-q', `${gh}/o/r.git`, `${tmp}/seed`);
  git('-C', `${tmp}/seed`, 'commit', '-q', '--allow-empty', '-m', 'one');
  git('-C', `${tmp}/seed`, 'push', '-q', 'origin', 'HEAD:main');
  const base = `file://${gh}`;
  const root = `${tmp}/mirrors`;
  fs.mkdirSync(root);

  assert.deepEqual(await syncMirror({ fullName: 'o/r', root, token: 't', run: runLocal, base }), { ok: true, output: '' });
  assert.equal((await syncMirror({ fullName: 'o/r', root, token: 't', run: runLocal, base })).ok, true); // second time: fetch
  const mirror = mirrorPath(root, 'o/r');
  const dir = `${tmp}/work/r-abcdefgh`;
  const c = await runLocal(cloneCommand({ id: 'w', role: 'hub' }, mirror, dir), {});
  assert.equal(c.code, 0, c.stdout);
  const base0 = c.stdout.trim().split('\n').at(-1);
  assert.match(base0, /^[0-9a-f]{40}$/);

  git('-C', dir, 'switch', '-q', '-c', 'fix/x');
  git('-C', dir, 'commit', '-q', '--allow-empty', '-m', 'two');
  const sha = git('-C', dir, 'rev-parse', 'HEAD');
  const p = await pushFromMirror({ mirror, dir, fullName: 'o/r', sha, branch: 'fix/x', token: 't', run: runLocal, base, uploadPack: 'git-upload-pack' });
  assert.equal(p.code, 0, p.output);
  assert.equal(git('-C', `${gh}/o/r.git`, 'rev-parse', 'refs/heads/fix/x'), sha);

  const gone = await pushFromMirror({ mirror, dir, fullName: 'o/r', sha: 'f'.repeat(40), branch: 'fix/x', token: 't', run: runLocal, base, uploadPack: 'git-upload-pack' });
  assert.deepEqual(gone, { code: 1, output: '그 커밋이 작업 폴더에 없어요.' });
});

test('pushFromMirror refuses an unsafe branch or sha before running anything', async () => {
  let ran = 0;
  const run = async () => { ran += 1; return { code: 0, stdout: '' }; };
  const args = { mirror: '/m/o__r.git', dir: '/w/r-abcdefgh', runAs: 'ccworker', fullName: 'o/r', token: 't', run };
  await assert.rejects(pushFromMirror({ ...args, sha: 'a'.repeat(40), branch: 'x;rm' }));
  await assert.rejects(pushFromMirror({ ...args, sha: 'HEAD', branch: 'main' }));
  assert.equal(ran, 0);
});

test('pushFromMirror runs upload-pack as the workspace user by default', async () => {
  const calls = [];
  const run = async (cmd) => { calls.push(cmd); return { code: 0, stdout: '' }; };
  await pushFromMirror({ mirror: '/m/o__r.git', dir: '/w/r-abcdefgh', runAs: 'ccworker', fullName: 'o/r', sha: 'a'.repeat(40), branch: 'main', token: 't', run });
  assert.ok(calls[0].args.includes('--upload-pack=sudo -n -u ccworker -H git-upload-pack'));
  assert.ok(calls.at(-1).args.includes('https://github.com/o/r.git'));
  assert.ok(!calls.flatMap((c) => c.args).some((a) => /--force|^-f$/.test(a)));
});

test('listRepos maps full_name and name, and throws on a non-200', async () => {
  let seen;
  const fetch = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => [{ full_name: 'o/a', name: 'a', permissions: { push: true } }, { full_name: '../x', name: 'x', permissions: { push: true } }] }; };
  assert.deepEqual(await listRepos({ token: 'T', fetch }), [{ fullName: 'o/a', name: 'a' }]);
  assert.match(seen.url, /^https:\/\/api\.github\.com\/user\/repos\?/);
  assert.equal(seen.init.headers.Authorization, 'Bearer T');
  await assert.rejects(listRepos({ token: 'T', fetch: async () => ({ ok: false, status: 401 }) }), /401/);
});

test('Final: workspaceBusy — a second workspace turn waits; the same task and non-workspace sessions do not', () => {
  const sha = 'a'.repeat(40);
  const running = [{ id: 'a', repo: 'o/r', status: 'running', baseSha: sha }, { id: 'h', repo: null, status: 'running' }];
  assert.equal(workspaceBusy(running, { id: 'b', repo: 'o/x', baseSha: sha }), true);
  assert.equal(workspaceBusy(running, { id: null, repo: 'o/x' }), true); // a task about to be created
  assert.equal(workspaceBusy(running, { id: 'a', repo: 'o/r', baseSha: sha }), false);
  assert.equal(workspaceBusy(running, { id: 'c', repo: null }), false);
  assert.equal(workspaceBusy([{ id: 'h', repo: null, status: 'running' }], { id: 'b', repo: 'o/x', baseSha: sha }), false);
});

test('listRepos lists only repos the token may push to', async () => {
  const fetch = async () => ({ ok: true, json: async () => [
    { full_name: 'o/a', name: 'a', permissions: { push: true } },
    { full_name: 'org/b', name: 'b', permissions: { push: false, pull: true } },
    { full_name: 'o/c', name: 'c' },
  ] });
  assert.deepEqual(await listRepos({ token: 'T', fetch }), [{ fullName: 'o/a', name: 'a' }]);
});

test('canPush asks GitHub about this repo and is true only with push permission', async () => {
  let seen;
  const reply = (body, ok = true) => async (url, init) => { seen = { url, init }; return { ok, status: ok ? 200 : 404, json: async () => body }; };
  assert.equal(await canPush({ token: 'T', fullName: 'o/r', fetch: reply({ permissions: { push: true } }) }), true);
  assert.equal(seen.url, 'https://api.github.com/repos/o/r');
  assert.equal(seen.init.headers.Authorization, 'Bearer T');
  assert.equal(await canPush({ token: 'T', fullName: 'org/x', fetch: reply({ permissions: { push: false, pull: true } }) }), false);
  assert.equal(await canPush({ token: 'T', fullName: 'o/gone', fetch: reply({}, false) }), false);
  assert.equal(await canPush({ token: 'T', fullName: '../x', fetch: reply({ permissions: { push: true } }) }), false);
});

test('workspaceBusy: only running work holds the workspace; a not-ready task refuses its own turns (0.18.0)', () => {
  const all = [
    { id: 'a', repo: 'o/r', status: 'starting', baseSha: null },
    { id: 'h', repo: null, status: 'running' },
    { id: 'e', repo: 'o/x', status: 'error', baseSha: null },
    { id: 'i', repo: 'o/y', status: 'idle', baseSha: 'f'.repeat(40) },
  ];
  assert.equal(workspaceBusy(all, { id: null, repo: 'o/x' }), false); // a preparing task no longer holds it
  assert.equal(workspaceBusy(all, { id: 'a', repo: 'o/r', baseSha: null }), true); // 'a' itself is not ready
  assert.equal(workspaceBusy([], { id: 'x', repo: 'o/r', baseSha: null }), true);
  assert.equal(workspaceBusy([{ id: 'k', kind: 'stock', status: 'starting' }], { id: null, kind: 'stock' }), false);
  assert.equal(workspaceBusy([{ id: 'k', kind: 'stock', status: 'running' }], { id: null, kind: 'stock' }), true);
  assert.equal(workspaceBusy([{ id: 'k', repo: 'o/r', status: 'running' }], { id: 'b', repo: 'o/y', baseSha: 'f'.repeat(40) }), true);
});

function prepHarness({ sync = async () => ({ ok: true, output: '' }), clone = async () => 'c'.repeat(40), start = async () => true } = {}) {
  const calls = [];
  const deps = {
    sync: async () => { calls.push('sync'); return sync(); },
    clone: async () => { calls.push('clone'); return clone(); },
    start: async (sha) => { calls.push(`start:${sha}`); return start(sha); },
    note: (t) => calls.push(`note:${t}`),
    fail: (t) => calls.push(`fail:${t}`),
  };
  return { calls, deps };
}

test('prepareTask: notes, then start with the cloned sha', async () => {
  const { calls, deps } = prepHarness();
  await prepareTask(deps);
  assert.deepEqual(calls, ['note:저장소를 받는 중이에요.', 'sync', 'clone', 'note:작업을 시작했어요.', `start:${'c'.repeat(40)}`]);
});

test('prepareTask: a failed sync ends with the first git line and never clones', async () => {
  const { calls, deps } = prepHarness({ sync: async () => ({ ok: false, output: '\nfatal: Authentication failed\nmore' }) });
  await prepareTask(deps);
  assert.deepEqual(calls, ['note:저장소를 받는 중이에요.', 'sync', 'fail:저장소를 받지 못했어요: fatal: Authentication failed']);
});

test('prepareTask: no sha, a refused start and a throw each end with their text, once', async () => {
  const fails = (calls) => calls.filter((c) => c.startsWith('fail:'));
  let h = prepHarness({ clone: async () => null });
  await prepareTask(h.deps);
  assert.deepEqual(fails(h.calls), [`fail:${PREP_TEXT.cloneFailed}`]);
  assert.ok(!h.calls.some((c) => c.startsWith('start:')));
  h = prepHarness({ start: async () => false });
  await prepareTask(h.deps);
  assert.deepEqual(fails(h.calls), [`fail:${PREP_TEXT.startFailed}`]);
  h = prepHarness({ sync: async () => { throw new Error('boom'); } });
  await prepareTask(h.deps);
  assert.deepEqual(fails(h.calls), [`fail:${PREP_TEXT.cloneFailed}`]);
  assert.equal(PREP_TEXT.cloneFailed, '작업 폴더를 만들지 못했어요.');
  assert.equal(PREP_TEXT.startFailed, '작업을 시작하지 못했어요.');
});

test('workspaceBusy: a stock ask is workspace work too, both ways', () => {
  const sha = 'a'.repeat(40);
  const ask = { id: 'k', repo: null, kind: 'stock', status: 'running' };
  const task = { id: 't', repo: 'o/r', status: 'running', baseSha: sha };
  assert.equal(workspaceBusy([ask], { id: null, repo: 'o/x' }), true); // a task waits for the ask
  assert.equal(workspaceBusy([task], { id: null, kind: 'stock' }), true); // an ask waits for the task
  assert.equal(workspaceBusy([ask], { id: 'k', kind: 'stock' }), false); // its own next turn
  assert.equal(workspaceBusy([{ ...ask, status: 'idle' }], { id: null, kind: 'stock' }), false);
});
