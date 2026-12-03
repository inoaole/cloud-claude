// Shell commands for a background Gemini turn on a device (stage 1). Pure builders: worker.js runs them.
//
// One turn = one tmux session `cc-<sessionId>` running `agy` once with the turn's input on stdin
// (`turn.in`) and its output appended to `log.ndjson`; `--conversation` carries the chat across
// turns. When agy ends, a `{"cc_exit":N}` line marks the turn as over. The hub follows the log with
// `tail -F`, so neither the app nor the hub has to stay up while the turn runs.
//
// The prompt only ever travels on ssh's stdin into `turn.in`; it is never part of a command string.
// ponytail: one log per session, never rotated; deleting the session deletes the folder.
import { assertCwd, deviceCommand, sq } from './agent.js';

export const WORKER_EXIT_KEY = 'cc_exit';

// Headless agy cannot ask before running a shell command, so without allow rules it refuses every
// one. These read-only commands are allowed. agy matches a rule by prefix but checks each part of a
// compound command separately: `ls && touch x`, `ls; git push`, `ls $(…)`, `ls > f` and `cat | tee f`
// are all refused (tested 2026-12-03, agy 1.5.22). Deliberately absent: anything that writes, deletes,
// installs, runs project code (tests, npm, node) or pushes; `find` (-exec) and `git branch` (-D).
// Those wait for stage 4's approvals.
export const READ_ONLY_COMMANDS = [
  'ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'grep', 'rg',
  'git status', 'git log', 'git diff', 'git show', 'git branch --show-current',
];
// Workers never get the hub's MCP tools (spec §7): only the home assistant may call them.
export const WORKER_SETTINGS = JSON.stringify({
  permissions: { allow: READ_ONLY_COMMANDS.map((c) => `command(${c})`), deny: ['mcp(*)'] },
});

/** The home assistant: hub MCP tools only. agy reads a tool's schema file before calling it, so that
    folder is readable. Other reads have no rule, and are refused without asking. There is no
    `read_file(*)` deny, because deny beats allow (tested 2026-12-03, agy 1.5.22). Commands, writes
    and URLs are denied by rule, so agy can say it could not, instead of ending the turn empty. */
export function homeSettings(homeDir) {
  return JSON.stringify({
    permissions: {
      allow: ['mcp(hub/*)', `read_file(${homeDir}/.gemini/antigravity-cli/mcp/hub/*)`],
      deny: ['command(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)'],
    },
  });
}

const PATH_EXPORT = 'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"';

function id(sessionId) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{8}$/.test(sessionId)) throw new Error('unsafe session id');
  return sessionId;
}
const dir = (sessionId) => `"$HOME/.cloud-claude/agent/${id(sessionId)}"`;
const tmuxName = (sessionId) => `cc-${id(sessionId)}`;

/** The command tmux runs for one turn. Exported for the test that executes it. */
export function turnScript(session, settings = WORKER_SETTINGS) {
  const model = session.model || 'gemini-4-neon-high';
  if (!/^[a-zA-Z0-9_.-]+$/.test(model)) throw new Error('unsafe agent model');
  const cid = session.conversationId;
  if (cid != null && !/^[0-9a-f-]{36}$/.test(cid)) throw new Error('unsafe conversation id');
  const cd = session.cwd != null ? `cd ${sq(assertCwd(session.cwd))} && ` : '';
  const agy = ['agy', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--model', model, '--mode', 'accept-edits', '--settings', sq(settings),
    ...(cid ? ['--conversation', cid] : [])].join(' ');
  return `${PATH_EXPORT}; d=${dir(session.id)}; ${cd}${agy} < "$d/turn.in" >> "$d/log.ndjson" 2>> "$d/err.log"; `
    + `echo "{\\"${WORKER_EXIT_KEY}\\":$?}" >> "$d/log.ndjson"`;
}

/** Write stdin to turn.in, print the log's current size in bytes (where this turn's output will
    begin), then start the turn detached in tmux. */
export function startTurnCommand(device, session, opts = {}) {
  const script = turnScript(session, opts.settings);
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
    `${PATH_EXPORT}; tmux kill-session -t =${tmuxName(sessionId)} 2>/dev/null; rm -rf ${dir(sessionId)}`, opts);
}
