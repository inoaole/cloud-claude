// Shell commands for a background Gemini turn on a device (stage 1). Pure builders: worker.js runs them.
//
// One turn = one tmux session `cc-<sessionId>` running `agy` once with the turn's input on stdin
// (`turn.in`) and its output appended to `log.ndjson`; `--conversation` carries the chat across
// turns. When agy ends, a `{"cc_exit":N}` line marks the turn as over. The hub follows the log with
// `tail -F`, so neither the app nor the hub has to stay up while the turn runs.
//
// The prompt only ever travels on ssh's stdin into `turn.in`; it is never part of a command string.
// ponytail: one log per session, never rotated; deleting the session deletes the folder.
import { assertCwd, deviceCommand, sq, hubLock } from './agent.js';

export const WORKER_EXIT_KEY = 'cc_exit';

// Headless agy cannot ask, so an action that matches NO rule is refused and ends the turn empty
// (2026-12-03). Every session (home, stock, task, worker) gets every known action kind (issue #48,
// 2026-12-06: the narrow lists blocked `pwd`, `ps | grep`, `gh auth status`, `curl` from the phone).
// Only deleting, pushing, installing and sudo (which reaches the QOS ledger) stay denied; deny beats allow, and agy checks each part of a
// compound command, so `ls && rm x` is still refused. A push happens only through the hub's approval
// (approvals.js), never from the worker.
// ponytail: sessions that run as the hub's own user can read its .env, and stock asks read web pages;
// accepted by the user in #48. Narrow per-kind lists again if a token ever leaks.
const BLOCKED_COMMANDS = ['git push', 'rm', 'npm install', 'npm i', 'pip install', 'brew install', 'sudo'];
export const AGENT_SETTINGS = JSON.stringify({
  permissions: {
    allow: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'search_web(*)', 'mcp(*)'],
    deny: BLOCKED_COMMANDS.map((c) => `command(${c})`),
  },
});

// Every turn runs without git credentials: the credential helpers (keychain, gh) are reset, ssh remotes
// get `false` for ssh, and nothing may prompt. A rephrased `git push`, or a test script that pushes,
// cannot authenticate.
// ponytail: code the worker writes and then runs can still push on purpose (`env -u …`, or `gh` with
// its keychain token). Full fix: run workers as a separate OS user with its own agy login.
export const WORKER_ENV = 'export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/usr/bin/false SSH_ASKPASS=/usr/bin/false '
  + 'GIT_SSH_COMMAND=false GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=; '
  + 'unset SSH_AUTH_SOCK GH_TOKEN GITHUB_TOKEN';

export const TASK_PREAMBLE = '너는 이 폴더에서 코드를 고치는 작업자다. main이나 master에 바로 커밋하지 말고 새 브랜치를 만들어 '
  + '커밋까지 한다. git push, 파일 지우기, 패키지 설치는 하지 않는다. push는 일이 끝난 뒤 허브가 폰에서 허락을 받아 '
  + '대신 한다. 막힌 동작이 있으면 마지막 답에 못 한 것으로 적는다. 한국어 해요체로 짧게 답한다.\n\n';

/** A task's turn input: who the worker is, once per agy conversation. */
export function taskPrepare(session, text) {
  return session.conversationId == null ? TASK_PREAMBLE + text : text;
}

const PATH_EXPORT = 'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"';

function id(sessionId) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{8}$/.test(sessionId)) throw new Error('unsafe session id');
  return sessionId;
}
const dir = (sessionId) => `"$HOME/.cloud-claude/agent/${id(sessionId)}"`;
const tmuxName = (sessionId) => `cc-${id(sessionId)}`;
/** The tmux session of a task's terminal (pty.js), next to its turn's `cc-<id>`. */
export const taskTerminalName = (sessionId) => `cct-${id(sessionId)}`;

/** The command tmux runs for one turn. Exported for the test that executes it. */
export function turnScript(session, settings = AGENT_SETTINGS, lock = (c) => c) {
  const model = session.model || 'gemini-4-neon-high';
  if (!/^[a-zA-Z0-9_.-]+$/.test(model)) throw new Error('unsafe agent model');
  const cid = session.conversationId;
  if (cid != null && !/^[0-9a-f-]{36}$/.test(cid)) throw new Error('unsafe conversation id');
  const cd = session.cwd != null ? `cd ${sq(assertCwd(session.cwd))} && ` : '';
  const agy = lock(['agy', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--model', model, '--mode', 'accept-edits', '--settings', sq(settings),
    ...(cid ? ['--conversation', cid] : [])].join(' '));
  return `${PATH_EXPORT}; ${WORKER_ENV}; d=${dir(session.id)}; ${cd}${agy} < "$d/turn.in" >> "$d/log.ndjson" 2>> "$d/err.log"; `
    + `echo "{\\"${WORKER_EXIT_KEY}\\":$?}" >> "$d/log.ndjson"`;
}

/** Write stdin to turn.in, print the log's current size in bytes (where this turn's output will
    begin), then start the turn detached in tmux. */
export function startTurnCommand(device, session, opts = {}) {
  const script = turnScript(session, opts.settings, opts.lock ?? hubLock(device));
  return deviceCommand(device,
    `${PATH_EXPORT}; d=${dir(session.id)}; mkdir -p "$d" && cat > "$d/turn.in" && { wc -c < "$d/log.ndjson" 2>/dev/null || echo 0; } && tmux new-session -d -s ${tmuxName(session.id)} ${sq(script)}`,
    opts);
}

/** Follow the session's log from the byte after `offset` (tail counts from 1). */
export function tailCommand(device, sessionId, offset, opts = {}) {
  if (!Number.isInteger(offset) || offset < 0) throw new Error('bad offset');
  return deviceCommand(device, `tail -c +${offset + 1} -F ${dir(sessionId)}/log.ndjson`, opts);
}

/** Prints `alive` while the turn's tmux session exists, else `gone`. */
export function aliveCommand(device, sessionId, opts = {}) {
  return deviceCommand(device,
    `${PATH_EXPORT}; tmux has-session -t =${tmuxName(sessionId)} 2>/dev/null && echo alive || echo gone`, opts);
}

export function stopCommand(device, sessionId, opts = {}) {
  return deviceCommand(device, `${PATH_EXPORT}; tmux kill-session -t =${tmuxName(sessionId)} 2>/dev/null; true`, opts);
}

export function removeCommand(device, sessionId, opts = {}) {
  return deviceCommand(device,
    `${PATH_EXPORT}; tmux kill-session -t =${tmuxName(sessionId)} 2>/dev/null; tmux kill-session -t =${taskTerminalName(sessionId)} 2>/dev/null; rm -rf ${dir(sessionId)}`, opts);
}
