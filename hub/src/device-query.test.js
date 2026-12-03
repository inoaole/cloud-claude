import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { queryScript, queryCommand, findScript, parseFind, DENIED_EXIT, NOT_FOUND_EXIT, NOT_A_FILE_EXIT } from './device-query.js';

const KEY = 'PRIVATE-KEY-MATERIAL';

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dq-'));
  fs.mkdirSync(path.join(h, '.ssh'));
  fs.writeFileSync(path.join(h, '.ssh', 'id_ed25519'), KEY);
  fs.mkdirSync(path.join(h, 'proj'));
  fs.writeFileSync(path.join(h, 'proj', 'README.md'), 'hello readme\n');
  return h;
}

const runIn = (h, verb, p) => new Promise((resolve) => {
  execFile('bash', ['-c', queryScript(verb, p)], { env: { HOME: h, PATH: process.env.PATH }, cwd: h },
    (err, stdout) => resolve({ code: err ? err.code : 0, stdout: String(stdout) }));
});

test('reads a file under ~', async () => {
  const r = await runIn(home(), 'read', '~/proj/README.md');
  assert.equal(r.code, 0);
  assert.match(r.stdout, /hello readme/);
});

test('ls of a folder lists it', async () => {
  const r = await runIn(home(), 'ls', '~/proj');
  assert.equal(r.code, 0);
  assert.match(r.stdout, /README\.md/);
});

test('.ssh/id_ed25519 is refused', async () => {
  const h = home();
  for (const p of ['~/.ssh/id_ed25519', '~/.ssh', path.join(h, '.ssh', 'id_ed25519')]) {
    const r = await runIn(h, p.endsWith('.ssh') ? 'ls' : 'read', p);
    assert.equal(r.code, DENIED_EXIT, p);
    assert.doesNotMatch(r.stdout, new RegExp(KEY));
  }
});

test('a symlink into .ssh is refused', async () => {
  const h = home();
  fs.symlinkSync(path.join(h, '.ssh', 'id_ed25519'), path.join(h, 'proj', 'k'));
  fs.symlinkSync('../.ssh/id_ed25519', path.join(h, 'proj', 'rel'));
  for (const p of ['~/proj/k', '~/proj/rel']) {
    const r = await runIn(h, 'read', p);
    assert.equal(r.code, DENIED_EXIT, p);
    assert.doesNotMatch(r.stdout, new RegExp(KEY));
  }
});

test('a symlink chain is refused', async () => {
  const h = home();
  fs.symlinkSync(path.join(h, '.ssh', 'id_ed25519'), path.join(h, 'proj', 'a'));
  fs.symlinkSync(path.join(h, 'proj', 'a'), path.join(h, 'proj', 'b'));
  const r = await runIn(h, 'read', '~/proj/b');
  assert.equal(r.code, DENIED_EXIT);
  assert.doesNotMatch(r.stdout, new RegExp(KEY));
});

test('a symlinked folder into .ssh is refused', async () => {
  const h = home();
  fs.symlinkSync(path.join(h, '.ssh'), path.join(h, 's'));
  for (const [verb, p] of [['read', '~/s/id_ed25519'], ['ls', '~/s']]) {
    const r = await runIn(h, verb, p);
    assert.equal(r.code, DENIED_EXIT, p);
    assert.doesNotMatch(r.stdout, new RegExp(KEY));
  }
});

test('.env and *.pem are refused', async () => {
  const h = home();
  fs.writeFileSync(path.join(h, 'proj', '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(h, 'proj', 'server.pem'), 'PEM');
  for (const p of ['~/proj/.env', '~/proj/server.pem']) {
    const r = await runIn(h, 'read', p);
    assert.equal(r.code, DENIED_EXIT, p);
    assert.equal(r.stdout, '');
  }
});

test('missing path exits 3', async () => {
  assert.equal((await runIn(home(), 'read', '~/nope.txt')).code, NOT_FOUND_EXIT);
});

test('read of a folder exits 5', async () => {
  assert.equal((await runIn(home(), 'read', '~/proj')).code, NOT_A_FILE_EXIT);
});

test('a quote in the path is data, not shell', async () => {
  const h = home();
  fs.writeFileSync(path.join(h, "a'b"), 'quoted\n');
  assert.match((await runIn(h, 'read', "~/a'b")).stdout, /quoted/);
  const r = await runIn(h, 'read', '~/x;touch pwned');
  assert.equal(r.code, NOT_FOUND_EXIT);
  assert.equal(fs.existsSync(path.join(h, 'pwned')), false);
});

test('ps lists processes without arguments', async () => {
  const r = await runIn(home(), 'ps');
  assert.equal(r.code, 0);
  assert.match(r.stdout, /PID/);
});

test('queryCommand rejects a bad verb and a newline path', () => {
  const dev = { id: 'h', role: 'hub' };
  assert.throws(() => queryCommand(dev, 'rm', '~/x'), /bad verb/);
  assert.throws(() => queryCommand(dev, 'read', '~/x\ntouch y'), /bad path/);
  assert.throws(() => queryCommand(dev, 'read', ''), /bad path/);
  assert.deepEqual(queryCommand(dev, 'ps').file, 'bash');
});

test('case does not get around the guard (macOS paths ignore case)', async () => {
  const h = home();
  fs.writeFileSync(path.join(h, 'proj', '.ENV'), 'SECRET=1');
  const ssh = fs.existsSync(path.join(h, '.SSH')) ? '~/.SSH/id_ed25519' : null; // case-insensitive disk only
  for (const p of ['~/proj/.ENV', ...(ssh ? [ssh, '~/proj/../.Ssh/./id_ed25519'] : [])]) {
    const r = await runIn(h, 'read', p);
    assert.equal(r.code, DENIED_EXIT, p);
    assert.equal(r.stdout, '');
  }
});

test('a denied folder that is itself a symlink is still refused', async () => {
  const h = home();
  fs.mkdirSync(path.join(h, 'dotfiles', 'gh'), { recursive: true });
  fs.writeFileSync(path.join(h, 'dotfiles', 'gh', 'hosts.yml'), 'oauth: abc');
  fs.mkdirSync(path.join(h, '.config'));
  fs.symlinkSync(path.join(h, 'dotfiles', 'gh'), path.join(h, '.config', 'gh'));
  fs.writeFileSync(path.join(h, 'dotfiles', 'sshconf'), 'Host x');
  fs.symlinkSync(path.join(h, 'dotfiles', 'sshconf'), path.join(h, '.ssh', 'config'));
  for (const p of ['~/.config/gh/hosts.yml', '~/.ssh/config']) {
    const r = await runIn(h, 'read', p);
    assert.equal(r.code, DENIED_EXIT, p);
    assert.equal(r.stdout, '');
  }
});

test('the hub device registry and shell history are refused', async () => {
  const h = home();
  for (const f of ['devices.json', '.zsh_history', '.bash_history', '.git-credentials']) {
    fs.writeFileSync(path.join(h, f), 'ingestToken: x');
    const r = await runIn(h, 'read', `~/${f}`);
    assert.equal(r.code, DENIED_EXIT, f);
  }
});

test('findScript lists git repos, skipping dot-folders, node_modules and depth > 5', async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-find-')));
  for (const d of ['p/one/.git', 'a/b/c/two/.git', '.ssh/x/.git', 'p/one/node_modules/dep/.git', 'a/b/c/d/e/deep/.git']) {
    fs.mkdirSync(path.join(tmp, d), { recursive: true });
  }
  const r = await new Promise((resolve) => {
    execFile('bash', ['-c', findScript()], { env: { HOME: tmp, PATH: process.env.PATH } },
      (err, stdout) => resolve({ code: err ? err.code : 0, stdout: String(stdout) }));
  });
  assert.equal(r.code, 0);
  assert.deepEqual(parseFind(r.stdout), [`${tmp}/a/b/c/two`, `${tmp}/p/one`]);
});

test('parseFind strips /.git, dedupes, sorts, drops blanks', () => {
  assert.deepEqual(parseFind('/h/b/.git\n\n/h/a/.git\n/h/a/.git\n'), ['/h/a', '/h/b']);
});
