// Approvals (stage 4). A task's worker cannot push (worker-commands.js WORKER_ENV). After a task turn ends
// well, the hub reads the repo's state on the device once: its diff stat, and whether the branch has a
// commit the remote lacks. If it has, an approval row opens, pinned to that commit, and the phone is asked.
// Allow → the hub runs one fixed `git push origin <sha>:refs/heads/<branch>` on the device, as the
// device's user. Deny → nothing runs. Never a force push. The card shows in the task chat and in home.
import crypto from 'node:crypto';
import { assertCwd, deviceCommand, sq } from './agent.js';
import { mirrorPath } from './workspace.js';

const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;
const OUTPUT_CHARS = 2000;
const RESTARTED = '허브가 다시 시작돼서 결과를 몰라요.';
// A login shell may print before the command runs (motd, profile echoes): read after this line.
const MARK = '@@cc-after';

export const assertSha = (s) => { if (typeof s !== 'string' || !SHA.test(s)) throw new Error('bad sha'); return s; };
export const branchOk = (b) => typeof b === 'string' && BRANCH.test(b) && !b.endsWith('/');
const repoOf = (cwd) => cwd.split('/').filter(Boolean).pop() ?? cwd;

/** Prints the commit the folder is on: a new task's starting point. */
export function headCommand(device, cwd, opts = {}) {
  return deviceCommand(device, `cd ${sq(assertCwd(cwd))} && git rev-parse HEAD`, opts);
}

export const CHANGED_FILES_CAP = 200;

/** A task's changed files since its base, for the "바뀐 파일 보기" sheet. Prints the total count, then
    at most CHANGED_FILES_CAP lines of `ins<TAB>del<TAB>path` (numstat; new untracked files count their
    lines as added, binary ones print `-`). Read-only: nothing in the folder is staged or written. */
export function changedFilesCommand(device, cwd, baseSha, opts = {}) {
  return deviceCommand(device, [
    `cd ${sq(assertCwd(cwd))} || exit 3`,
    `t=$(git -c core.quotePath=false diff --numstat ${sq(assertSha(baseSha))}) || exit 4`,
    'u=$(git -c core.quotePath=false ls-files --others --exclude-standard) || exit 4',
    'echo $(( $(printf "%s" "$t" | grep -c .) + $(printf "%s" "$u" | grep -c .) ))',
    `{ printf '%s\n' "$t"; printf '%s\n' "$u" | head -${CHANGED_FILES_CAP} | while IFS= read -r f; do`
      + ` [ -n "$f" ] || continue;`
      + ` if [ ! -s "$f" ]; then printf '0\t0\t%s\n' "$f";`
      + ` elif grep -Iq . "$f"; then printf '%s\t0\t%s\n' "$(wc -l < "$f" | tr -d ' ')" "$f";`
      + ` else printf -- '-\t-\t%s\n' "$f"; fi; done; } | grep . | head -${CHANGED_FILES_CAP}`,
  ].join('\n'), opts);
}

/** `{total, files: [{path, ins, del}]}` from changedFilesCommand's output; `-` (binary) reads as null. */
export function parseChangedFiles(stdout) {
  const [first, ...rest] = String(stdout ?? '').split('\n');
  const files = [];
  for (const line of rest) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (m) files.push({ path: m[3], ins: m[1] === '-' ? null : Number(m[1]), del: m[2] === '-' ? null : Number(m[2]) });
  }
  const total = Number.parseInt(first, 10);
  return { total: Number.isInteger(total) ? Math.max(total, files.length) : files.length, files };
}

/** Five lines: HEAD, branch ('' when detached), origin's copy of the branch ('' when none),
    'origin' when that remote exists, and `git diff --shortstat <base>` ('' without a base). */
export function afterTurnCommand(device, cwd, baseSha, opts = {}) {
  const diff = baseSha == null ? 'echo' : `git diff --shortstat ${sq(assertSha(baseSha))} 2>/dev/null || echo`;
  return deviceCommand(device, [
    `echo ${MARK}`,
    `cd ${sq(assertCwd(cwd))} && git rev-parse HEAD || exit 1`,
    'b=$(git symbolic-ref -q --short HEAD); echo "$b"',
    'if [ -n "$b" ]; then git rev-parse -q --verify "refs/remotes/origin/$b" || echo; else echo; fi',
    'if git remote get-url origin >/dev/null 2>&1; then echo origin; else echo; fi',
    diff,
  ].join('\n'), opts);
}

export function parseAfterTurn(stdout) {
  const lines = String(stdout).split('\n').map((l) => l.trim());
  const [head = '', branch = '', remoteHead = '', origin = '', stat = ''] = lines.slice(lines.lastIndexOf(MARK) + 1);
  const n = (re) => Number(re.exec(stat)?.[1] ?? 0);
  return {
    head, branch, remoteHead, hasOrigin: origin === 'origin',
    diff: { files: n(/(\d+) files? changed/), ins: n(/(\d+) insertions?/), del: n(/(\d+) deletions?/) },
  };
}

/** The only push the hub runs: the approved commit to the branch, never forced. */
export function pushCommand(device, cwd, sha, branch, opts = {}) {
  if (!branchOk(branch)) throw new Error('bad branch');
  return deviceCommand(device,
    `cd ${sq(assertCwd(cwd))} && git push origin ${sq(`${assertSha(sha)}:refs/heads/${branch}`)} 2>&1`, opts);
}

/**
 * @param run      ({file,args}) → Promise<{code, stdout}>, never rejects
 * @param post     (sessionId, event) → stores it in that chat and shows it live
 * @param notify   ({title, body, url, sessionId}) → push
 * @param homeId   () → the home session id, or null
 */
/**
 * @param workspace  {mirrorRoot, pushFromMirror(args) → {code, output}} for devices that run as another
 *                   user (the hub workspace, 0.15.0): their pushes go through the hub's mirror.
 */
export function createApprovals({ db, store, run, loadDevices, post, notify, homeId, workspace, commandOpts = {}, now = Date.now }) {
  const q = {
    insert: db.prepare(`INSERT INTO approvals (id, session_id, device_id, cwd, action, branch, sha, status, created_at)
      VALUES (@id, @sessionId, @deviceId, @cwd, 'push', @branch, @sha, 'pending', @createdAt)`),
    get: db.prepare('SELECT * FROM approvals WHERE id = ?'),
    // A commit already asked about stays answered: only a failed push may be asked again.
    sameSha: db.prepare("SELECT * FROM approvals WHERE session_id = ? AND sha = ? AND status IN ('pending', 'running', 'done', 'denied') LIMIT 1"),
    pendingOf: db.prepare("SELECT * FROM approvals WHERE session_id = ? AND status = 'pending'"),
    expire: db.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE session_id = ? AND status = 'pending'"),
    running: db.prepare("SELECT * FROM approvals WHERE status = 'running'"),
    claim: db.prepare("UPDATE approvals SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'"),
    finish: db.prepare('UPDATE approvals SET status = ?, output = ? WHERE id = ?'),
    all: db.prepare('SELECT * FROM approvals ORDER BY created_at DESC, rowid DESC LIMIT 100'),
    byStatus: db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC, rowid DESC LIMIT 100'),
    recover: db.prepare("UPDATE approvals SET status = 'failed', output = ? WHERE status = 'running'"),
  };
  // A workspace task's folder is <repo>-<random>: name it by its repo (0.15.0).
  const nameOf = (sessionId, cwd) => store.get(sessionId)?.repo?.split('/')[1] ?? repoOf(cwd);
  const view = (r) => r && ({
    id: r.id, sessionId: r.session_id, deviceId: r.device_id, repo: nameOf(r.session_id, r.cwd), branch: r.branch,
    command: `git push origin ${r.branch}`, status: r.status, output: r.output ?? null, createdAt: r.created_at,
  });

  const findDevice = async (id) => (await loadDevices().catch(() => [])).find((d) => d.id === id && d.enabled !== false);
  const label = (device, id) => device?.label || id;

  function tell(row, evt) {
    for (const id of new Set([row.session_id, homeId?.()].filter(Boolean))) {
      try { post(id, evt); } catch { /* a gone chat does not stop the approval */ }
    }
  }
  const update = (row, status, output = null) => tell(row, { type: 'approval_update', id: row.id, status, output });

  /** Open the session's approval for `sha`. {row, fresh, expired}; row null = already answered. */
  const open = db.transaction((session, branch, sha) => {
    const same = q.sameSha.get(session.id, sha);
    if (same) return { row: same.status === 'pending' ? same : null, fresh: false, expired: [] };
    const expired = q.pendingOf.all(session.id);
    q.expire.run(now(), session.id);
    const id = crypto.randomBytes(6).toString('base64url');
    q.insert.run({ id, sessionId: session.id, deviceId: session.deviceId, cwd: session.cwd, branch, sha, createdAt: now() });
    return { row: q.get.get(id), fresh: true, expired };
  });

  async function decide(id, allow) {
    const row = q.get.get(id);
    if (!row) return { status: 404 };
    if (q.claim.run(allow ? 'running' : 'denied', now(), id).changes !== 1) return { status: 409, approval: view(q.get.get(id)) };
    if (!allow) {
      update(row, 'denied');
      return { status: 200, approval: view(q.get.get(id)) };
    }
    update(row, 'running');
    const device = await findDevice(row.device_id);
    let status = 'failed';
    let output;
    const session = store.get(row.session_id);
    if (!device) output = `The device ${row.device_id} is not in the hub's list.`;
    else if (device.runAs) {
      if (!session?.repo || !workspace) output = '작업이 지워져서 올릴 수 없어요.';
      else {
        let r;
        try {
          r = await workspace.pushFromMirror({
            mirror: mirrorPath(workspace.mirrorRoot, session.repo), dir: row.cwd, runAs: device.runAs,
            fullName: session.repo, sha: row.sha, branch: row.branch,
          });
        } catch (e) { r = { code: -1, output: String(e?.message || e) }; }
        if (r.code === 0) status = 'done';
        output = String(r.output ?? '').slice(-OUTPUT_CHARS) || (r.code === 0 ? null : `git push exited with ${r.code}.`);
      }
    } else {
      let r;
      try { r = await run(pushCommand(device, row.cwd, row.sha, row.branch, commandOpts)); } catch (e) { r = { code: -1, stdout: String(e?.message || e) }; }
      if (r.code === 0) { status = 'done'; output = String(r.stdout ?? '').slice(-OUTPUT_CHARS) || null; }
      else if (r.code === 255) output = `Could not reach ${label(device, row.device_id)} over ssh.`;
      else output = String(r.stdout ?? '').slice(-OUTPUT_CHARS) || `git push exited with ${r.code}.`;
    }
    q.finish.run(status, output ?? null, id);
    update(row, status, output ?? null);
    return { status: 200, approval: view(q.get.get(id)) };
  }

  /** After a task turn: store the diff stat; open an approval if there is something to push.
      True when it sent the approval push (the caller then skips its "작업이 끝났어요" push). */
  async function afterTurn(session, final) {
    // A stock ask (0.17.0) has no repo to diff or push.
    if (!final?.ok || !session?.cwd || session.id === homeId?.() || session.kind === 'stock') return false;
    const device = await findDevice(session.deviceId);
    if (!device) return false;
    let r;
    try { r = await run(afterTurnCommand(device, session.cwd, session.baseSha ?? null, commandOpts)); } catch { return false; }
    if (r.code !== 0) return false;
    const info = parseAfterTurn(r.stdout);
    if (session.baseSha) store.update(session.id, { diff: info.diff });
    const { head, branch } = info;
    if (!SHA.test(head) || !branchOk(branch) || !info.hasOrigin || head === info.remoteHead || head === session.baseSha) return false;
    const { row, fresh, expired } = open(session, branch, head);
    for (const old of expired) update(old, 'expired');
    if (!row) return false; // denied or pushed already: do not ask again
    if (!fresh) return true; // still waiting on the phone
    tell(row, {
      type: 'approval', id: row.id, repo: nameOf(session.id, row.cwd), branch, device: label(device, session.deviceId),
      command: `git push origin ${branch}`, at: now(),
    });
    if (!session.askPush) { await decide(row.id, true); return false; }
    try {
      await notify({
        title: `${nameOf(session.id, row.cwd)}에 올려도 될까요`,
        body: `${branch} · ${label(device, session.deviceId)}`,
        url: `/machines/${encodeURIComponent(session.deviceId)}?session=${session.id}`,
        sessionId: session.id,
      });
    } catch { /* push is best-effort */ }
    return true;
  }

  return {
    afterTurn,
    decide,
    list: (status) => (status ? q.byStatus.all(status) : q.all.all()).map(view),
    /** A push in flight when the hub stopped has an unknown result: say so instead of "running" forever. */
    recover: () => {
      const cut = q.running.all();
      q.recover.run(RESTARTED);
      for (const row of cut) update(row, 'failed', RESTARTED);
    },
  };
}
