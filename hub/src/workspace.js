// The hub workspace (0.15.0). Coding tasks run on the hub, not on a Mac: the hub process (`ubuntu`)
// keeps bare mirrors of GitHub repos, using the token in .env; each task gets its own clone, owned by a
// user with no token (`ccworker`), where agy works. A push the phone allows is fetched from that clone
// with upload-pack running as its owner, and pushed from the hub's own mirror. The hub never runs git
// as itself inside a worker's repo, whose config and hooks the worker controls.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { assertCwd, deviceCommand, sq } from './agent.js';
import { assertSha, branchOk } from './approvals.js';

const NAME = /^(?!-)(?!.*\.\.)(?!\.$)[A-Za-z0-9_.-]{1,100}$/;
const ID = /^[A-Za-z0-9_-]{8}$/;
const GONE = '그 커밋이 작업 폴더에 없어요.';
// The token is read by the credential helper from the environment: never in argv, a URL or a config file.
export const GIT_CRED = ['-c', 'credential.helper=',
  '-c', 'credential.helper=!f() { echo username=x-access-token; echo "password=$CC_GH_TOKEN"; }; f'];

/** owner/repo, each part a plain name (no traversal, no option-looking start). */
export function repoOk(fullName) {
  if (typeof fullName !== 'string') return false;
  const parts = fullName.split('/');
  return parts.length === 2 && parts.every((p) => NAME.test(p));
}
const assertRepo = (fullName) => { if (!repoOk(fullName)) throw new Error('bad repo'); return fullName.split('/'); };

export const mirrorPath = (root, fullName) => { const [o, r] = assertRepo(fullName); return `${root}/${o}__${r}.git`; };
export function workPath(root, fullName, sessionId) {
  const [, r] = assertRepo(fullName);
  if (typeof sessionId !== 'string' || !ID.test(sessionId)) throw new Error('bad session id');
  return `${root}/${r}-${sessionId}`;
}

/** Run a local command; never rejects. stdout and stderr together (git reports on stderr). */
export function runLocal({ file, args }, { env, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { env: env ?? process.env, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => resolve({
        code: err ? (Number.isInteger(err.code) ? err.code : -1) : 0,
        stdout: `${stdout ?? ''}${stderr ?? ''}`,
      }));
  });
}

const tokenEnv = (token) => ({ ...process.env, CC_GH_TOKEN: token, GIT_TERMINAL_PROMPT: '0' });

/** Bring the hub's mirror of a repo up to date (clone it the first time). */
export async function syncMirror({ fullName, root, token, run, base = 'https://github.com' }) {
  const mirror = mirrorPath(root, fullName);
  const args = existsSync(mirror)
    ? ['-C', mirror, ...GIT_CRED, 'fetch', '-q', '--prune', 'origin']
    : [...GIT_CRED, 'clone', '-q', '--mirror', `${base}/${fullName}.git`, mirror];
  const r = await run({ file: 'git', args }, { env: tokenEnv(token) });
  return { ok: r.code === 0, output: String(r.stdout ?? '').trim() };
}

/** As the workspace user: clone the mirror into the task's folder; prints the commit it starts from. */
export function cloneCommand(device, mirror, dir, opts = {}) {
  return deviceCommand(device, `git clone -q ${sq(mirror)} ${sq(assertCwd(dir))} && cd ${sq(dir)} && git rev-parse HEAD`, opts);
}

/** The approved commit: fetched from the task's clone (upload-pack as its owner), pushed from the mirror. */
export async function pushFromMirror({
  mirror, dir, runAs, fullName, sha, branch, token, run, base = 'https://github.com',
  uploadPack = `sudo -n -u ${runAs} -H git-upload-pack`,
}) {
  assertSha(sha);
  if (!branchOk(branch)) throw new Error('bad branch');
  assertRepo(fullName);
  assertCwd(dir);
  const env = tokenEnv(token);
  const f = await run({ file: 'git', args: ['-C', mirror, 'fetch', '-q', `--upload-pack=${uploadPack}`, dir, `+refs/heads/${branch}:refs/cc/${branch}`] }, { env });
  if (f.code !== 0) return { code: f.code, output: String(f.stdout ?? '').trim() };
  const has = await run({ file: 'git', args: ['-C', mirror, 'cat-file', '-e', `${sha}^{commit}`] }, { env });
  if (has.code !== 0) return { code: 1, output: GONE };
  const p = await run({ file: 'git', args: ['-C', mirror, ...GIT_CRED, 'push', '-q', `${base}/${fullName}.git`, `${sha}:refs/heads/${branch}`] }, { env, timeoutMs: 60_000 });
  return { code: p.code, output: String(p.stdout ?? '').trim() };
}

/** Repos the token may push to, most recently pushed first (read-only ones cannot take a task's work). */
export async function listRepos({ token, fetch = globalThis.fetch }) {
  const res = await fetch('https://api.github.com/user/repos?per_page=100&sort=pushed', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'cloud-claude-hub' },
  });
  if (!res.ok) throw new Error(`github ${res.status}`);
  return (await res.json()).filter((r) => repoOk(r?.full_name) && r.permissions?.push === true)
    .map((r) => ({ fullName: r.full_name, name: r.name }));
}

/** The hub has room for one task agy at a time (1 GB): a second workspace turn waits. A workspace task
    is one with a repo; `session.id` null = a task about to be created. A task still being prepared
    (`starting`) holds the workspace too, and refuses its own turns until its clone exists (`baseSha`). */
export function workspaceBusy(sessions, session) {
  // Workspace work: a coding task (repo) or a stock ask (0.17.0), both agy on the same small hub.
  const ws = (s) => Boolean(s?.repo) || s?.kind === 'stock';
  if (!ws(session)) return false;
  if (session.repo && session.id && !session.baseSha) return true;
  return sessions.some((s) => ws(s) && s.id !== session.id && (s.status === 'running' || s.status === 'starting'));
}

export const PREP_TEXT = {
  fetching: '저장소를 받는 중이에요.',
  started: '작업을 시작했어요.',
  syncFailed: (line) => `저장소를 받지 못했어요: ${line}`,
  cloneFailed: '작업 폴더를 만들지 못했어요.',
  startFailed: '작업을 시작하지 못했어요.',
};

/** A workspace task's preparation, after the hub has already answered: mirror, clone, first turn.
    Progress goes to the task's chat (`note`); the first failure ends it (`fail`). */
export async function prepareTask({ sync, clone, start, note, fail }) {
  try {
    note(PREP_TEXT.fetching);
    const s = await sync();
    if (!s.ok) return fail(PREP_TEXT.syncFailed(String(s.output ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? ''));
    const sha = await clone();
    if (!sha) return fail(PREP_TEXT.cloneFailed);
    note(PREP_TEXT.started);
    if (!(await start(sha))) return fail(PREP_TEXT.startFailed);
  } catch {
    return fail(PREP_TEXT.cloneFailed);
  }
  return undefined;
}

/** Asked before mirroring: the token may also read repos it cannot push to (an organization's), and a
    mirror is readable by the worker. Only a repo a task could push to is ever mirrored. */
export async function canPush({ token, fullName, fetch = globalThis.fetch }) {
  if (!repoOk(fullName)) return false;
  const res = await fetch(`https://api.github.com/repos/${fullName}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'cloud-claude-hub' },
  });
  if (!res.ok) return false;
  return (await res.json())?.permissions?.push === true;
}
