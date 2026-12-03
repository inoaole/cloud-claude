import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  startTurnCommand, tailCommand, aliveCommand, stopCommand, removeCommand, turnScript, WORKER_EXIT_KEY, READ_ONLY_COMMANDS,
  WORKER_SETTINGS, homeSettings,
} from './worker-commands.js';

const hub = { id: 'hub', role: 'hub' };
const mac = { id: 'mac', sshUser: 'dev', sshHost: 'mac.example', connect: 'ssh' };
const session = { id: 'Ab3_-xYz', cwd: '/tmp/work', model: 'gemini-4-neon-high', conversationId: null };
const cid = '09b81b83-45af-40de-b4fc-7de66a735b57';

test('the prompt never appears in the command: it travels on stdin', () => {
  const { file, args } = startTurnCommand(hub, session, {});
  assert.equal(file, 'bash');
  assert.match(args.at(-1), /cat > "\$d\/turn\.in"/);
  assert.match(args.at(-1), /tmux new-session -d -s cc-Ab3_-xYz /);
});

test('a continued turn passes --conversation, a first turn does not', () => {
  assert.doesNotMatch(startTurnCommand(hub, session, {}).args.at(-1), /--conversation/);
  assert.match(startTurnCommand(hub, { ...session, conversationId: cid }, {}).args.at(-1), new RegExp(`--conversation ${cid}`));
});

test("the turn script records agy's exit code after it ends", () => {
  assert.equal(WORKER_EXIT_KEY, 'cc_exit');
  assert.match(startTurnCommand(hub, session, {}).args.at(-1), /cc_exit/);
});

test('unsafe ids, models, cwds and offsets are refused before anything runs', () => {
  assert.throws(() => startTurnCommand(hub, { ...session, id: 'a;rm -rf' }, {}));
  assert.throws(() => startTurnCommand(hub, { ...session, model: 'm $(x)' }, {}));
  assert.throws(() => startTurnCommand(hub, { ...session, cwd: '/tmp/$(x)' }, {}));
  assert.throws(() => startTurnCommand(hub, { ...session, conversationId: '../x' }, {}));
  assert.throws(() => tailCommand(hub, session.id, -1, {}));
  assert.throws(() => tailCommand(hub, session.id, 1.5, {}));
  assert.throws(() => aliveCommand(hub, 'bad id!', {}));
});

test('tail resumes one byte after the stored offset', () => {
  assert.match(tailCommand(hub, session.id, 0, {}).args.at(-1), /tail -c \+1 -F /);
  assert.match(tailCommand(hub, session.id, 512, {}).args.at(-1), /tail -c \+513 -F /);
});

test('liveness, stop and remove name the tmux session exactly', () => {
  assert.match(aliveCommand(hub, session.id, {}).args.at(-1), /has-session -t =cc-Ab3_-xYz/);
  assert.match(stopCommand(hub, session.id, {}).args.at(-1), /kill-session -t =cc-Ab3_-xYz/);
  assert.match(removeCommand(hub, session.id, {}).args.at(-1), /rm -rf "\$HOME\/\.cloud-claude\/agent\/Ab3_-xYz"/);
});

test('a Mac device goes over ssh with one quoted remote string', () => {
  const { file, args } = aliveCommand(mac, session.id, { hubKeyPath: '/k' });
  assert.equal(file, 'ssh');
  assert.match(args.at(-1), /^bash -lc '/);
});

test('the turn script really runs: input from turn.in, output and exit code land in the log', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cc-home-'));
  const bin = path.join(home, '.local', 'bin');
  const dir = path.join(home, '.cloud-claude', 'agent', session.id);
  mkdirSync(bin, { recursive: true });
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(home, 'work'));
  // Stub agy: write its args to $HOME/args.txt, echo stdin and cwd as one NDJSON line, exit 3.
  writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\nprintf \'%s\' "$*" > "$HOME/args.txt"\nprintf \'{"in":"%s","pwd":"%s"}\\n\' "$(cat)" "$(pwd)"\nexit 3\n');
  chmodSync(path.join(bin, 'agy'), 0o755);
  writeFileSync(path.join(dir, 'turn.in'), 'PROMPT');
  const script = turnScript({ ...session, cwd: path.join(home, 'work'), conversationId: cid });
  const r = spawnSync('sh', ['-c', script], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lines = readFileSync(path.join(dir, 'log.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].in, 'PROMPT');
  const args = readFileSync(path.join(home, 'args.txt'), 'utf8');
  assert.match(args, new RegExp(`--model gemini-4-neon-high --mode accept-edits --settings .* --conversation ${cid}$`));
  assert.deepEqual(JSON.parse(args.match(/--settings (\{.*\}) --conversation/)[1]), { permissions: { allow: READ_ONLY_COMMANDS.map((c) => `command(${c})`), deny: ['mcp(*)'] } });
  assert.match(lines[0].pwd, /work$/);
  assert.deepEqual(lines[1], { cc_exit: 3 });
});

test('the start command reports the log size before it starts the turn', () => {
  const inner = startTurnCommand(hub, session, {}).args.at(-1);
  assert.match(inner, /wc -c < "\$d\/log\.ndjson"/);
  assert.ok(inner.indexOf('wc -c') < inner.indexOf('tmux new-session'));
});

test('the worker may run read-only commands only: nothing that writes, deletes, installs, runs code or pushes', () => {
  assert.deepEqual(READ_ONLY_COMMANDS, [
    'ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'grep', 'rg',
    'git status', 'git log', 'git diff', 'git show', 'git branch --show-current',
  ]);
});


test('homeSettings allows only hub MCP and its schema files', () => {
  const p = JSON.parse(homeSettings('/home/u')).permissions;
  assert.deepEqual(p.allow, ['mcp(hub/*)', 'read_file(/home/u/.gemini/antigravity-cli/mcp/hub/*)']);
  assert.deepEqual(p.deny, ['command(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)']);
});

test('worker settings deny mcp', () => {
  const p = JSON.parse(WORKER_SETTINGS).permissions;
  assert.deepEqual(p.deny, ['mcp(*)']);
  assert.ok(p.allow.includes('command(git status)'));
});

test('turnScript uses the settings it is given', () => {
  const s = homeSettings('/home/u');
  assert.ok(turnScript(session, s).includes(`--settings '${s}'`));
  assert.ok(turnScript(session).includes(`--settings '${WORKER_SETTINGS}'`));
  assert.ok(startTurnCommand(hub, session, { settings: s }).args.at(-1).includes('mcp(hub/*)'));
});
