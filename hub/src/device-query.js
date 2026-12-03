// Read-only looks at a device for the home assistant (stage 3): list a folder, read a file, git state,
// process names. Each verb is a fixed shell script; the only variable part is the path, always quoted.
//
// Before any verb runs, the script resolves the path on the device (folders with `cd -P`, a symlinked
// file one level with `readlink`; a longer chain is refused) and refuses credential locations by both
// the path as given and the RESOLVED path. A symlink in an allowed folder cannot reach ~/.ssh, and a
// symlinked ~/.ssh or ~/.config/gh cannot lead out of it. Matching ignores case (macOS disks do).
// Refused = exit 4, no output.
import { deviceCommand, sq } from './agent.js';

export const NOT_FOUND_EXIT = 3;
export const DENIED_EXIT = 4;
export const NOT_A_FILE_EXIT = 5;
export const READ_CAP = 65536;

const DENIED_DIRS = ['.ssh', '.gnupg', '.aws', '.gemini', '.claude', '.kube', '.docker', '.config/gh'];
// Matched against the last path component only, so `~/projects/token-bucket/src` stays readable.
const DENIED_NAMES = ['.netrc', '.npmrc', '.pypirc', '.env*', '*.pem', '*.key', 'id_*', '*credential*', '*secret*', '*token*',
  'devices.json', '*_history', '.git-credentials']; // the hub's registry holds ingest tokens; shell history holds pasted keys

const VERBS = {
  ls: `ls -la -- "$r" | head -200`,
  read: `[ -f "$r" ] || exit ${NOT_A_FILE_EXIT}; head -c ${READ_CAP} -- "$r"`,
  git: `git -C "$r" status -sb 2>&1 | head -60; git -C "$r" log -1 --format='%h %s (%cr)' 2>&1`,
  ps: 'ps -eo pid,etime,comm | head -80', // names only: arguments can carry secrets
};

function assertPath(p) {
  if (typeof p !== 'string' || p.length < 1 || p.length > 1024 || /[\0\n\r]/.test(p)) throw new Error('bad path');
  return p;
}

/** `~` and `~/x` expand on the device; everything else is one quoted word. */
function shellPath(p) {
  if (p === '~') return '"$HOME"';
  if (p.startsWith('~/')) return `"$HOME"/${sq(p.slice(2))}`;
  return sq(p);
}

const DENY = [
  'shopt -s nocasematch',
  `deny() { case "$1" in ${DENIED_DIRS.flatMap((d) => [d, `${d}/*`, `*/${d}`, `*/${d}/*`]).join('|')}) exit ${DENIED_EXIT} ;; esac`,
  `  case "\${1##*/}" in ${DENIED_NAMES.join('|')}) exit ${DENIED_EXIT} ;; esac; }`,
].join('\n');

const RESOLVE = [
  'deny "$p"',
  'if [ -L "$p" ]; then t=$(readlink -- "$p"); case "$t" in /*) ;; *) t="$(dirname -- "$p")/$t" ;; esac; p=$t;',
  `  [ -L "$p" ] && exit ${DENIED_EXIT}; fi`, // a chain of links: refuse rather than follow
  `[ -e "$p" ] || exit ${NOT_FOUND_EXIT}`,
  `if [ -d "$p" ]; then r=$(cd -P -- "$p" 2>/dev/null && pwd) || exit ${NOT_FOUND_EXIT}`,
  `else d=$(cd -P -- "$(dirname -- "$p")" 2>/dev/null && pwd) || exit ${NOT_FOUND_EXIT}; r="$d/$(basename -- "$p")"; fi`,
  'deny "$r"',
].join('\n');

/** The inner shell for one verb. Exported for the test that runs it. */
export function queryScript(verb, path) {
  if (!Object.hasOwn(VERBS, verb)) throw new Error('bad verb');
  if (verb === 'ps') return VERBS.ps;
  return `${DENY}\np=${shellPath(assertPath(path))}\n${RESOLVE}\n${VERBS[verb]}`;
}

/** verb: 'ls' | 'read' | 'git' | 'ps' (ps takes no path). */
export function queryCommand(device, verb, path, opts = {}) {
  return deviceCommand(device, queryScript(verb, path), opts);
}

/** Git project folders under ~ (depth 5). Dot-folders other than .git are pruned, which also keeps the
    search out of the credential folders above. Always exits 0: a folder it may not read is a gap. */
export function findScript() {
  return `find "$HOME" -maxdepth 5 \\( -name node_modules -o -name Library -o \\( -name '.*' ! -name .git \\) \\) -prune -o -name .git -print 2>/dev/null | head -500; true`;
}

export function findCommand(device, opts = {}) {
  return deviceCommand(device, findScript(), opts);
}

/** find output → repo folders, sorted and deduped. */
export function parseFind(stdout) {
  return [...new Set(String(stdout).split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => l.replace(/\/\.git$/, '')))].sort();
}
