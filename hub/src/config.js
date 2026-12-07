// Hub config, loaded from environment (.env). Never hardcode secrets.
import 'dotenv/config';
import path from 'node:path';
import os from 'node:os';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

// Single source of truth for the app version (avoid hardcoding it in multiple files).
const pkg = JSON.parse(readFileSync(path.join(__dirname, '../package.json'), 'utf8'));

// Parse a TTL like "7d", "12h", "30m", "45s" (or a bare number of ms) to milliseconds.
function parseTtl(v, fallbackMs) {
  if (v == null) return fallbackMs;
  const m = String(v).trim().match(/^(\d+)\s*(ms|s|m|h|d)?$/);
  if (!m) return fallbackMs;
  const n = Number(m[1]);
  const unit = { ms: 1, s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2] || 'ms'];
  return n * unit;
}

// QOS values become sudo/argv elements: fail startup on a bad one rather than run a wrong command.
function qosConfig(env) {
  const c = {
    user: env.QOS_USER || 'briefing',
    python: env.QOS_PYTHON || '/opt/briefing/venv/bin/python',
    home: env.QOS_HOME || '/var/lib/briefing/qos',
    configDir: env.QOS_CONFIG_DIR || '/etc/briefing/qos',
    timeoutMs: Number(env.QOS_TIMEOUT_MS || 20_000),
  };
  if (!/^[a-z_][a-z0-9_-]*$/.test(c.user)) throw new Error(`QOS_USER invalid: ${c.user}`);
  for (const [k, v] of [['QOS_PYTHON', c.python], ['QOS_HOME', c.home], ['QOS_CONFIG_DIR', c.configDir]])
    if (!path.isAbsolute(v)) throw new Error(`${k} must be an absolute path: ${v}`);
  if (!Number.isFinite(c.timeoutMs) || c.timeoutMs <= 0) throw new Error(`QOS_TIMEOUT_MS must be a positive number: ${env.QOS_TIMEOUT_MS}`);
  return c;
}

function absolutePath(name, v) {
  if (!path.isAbsolute(v)) throw new Error(`${name} must be an absolute path: ${v}`);
  return v;
}

export const config = {
  version: pkg.version,
  port: Number(process.env.HUB_PORT || 8080),
  tz: process.env.TZ || 'Asia/Seoul',
  logLevel: process.env.LOG_LEVEL || 'info',
  agentProvider: process.env.AGENT_PROVIDER || 'claude',
  agentModel: process.env.AGENT_MODEL || 'gemini-4-neon-high',
  // The home assistant's model: a fast one, since it answers while you wait (stage 3, ~13 s a lookup).
  homeModel: process.env.HOME_AGENT_MODEL || 'gemini-4-hydrogen-low',
  // Bearer for POST /mcp, the home assistant's hub tools. Empty = the endpoint refuses everything.
  mcpToken: process.env.HUB_MCP_TOKEN || '',
  // The hub workspace (0.15.0): GitHub token for mirrors and approved pushes (never given to the worker),
  // where the mirrors live (readable by the worker user), and the worker user's task clones.
  githubToken: process.env.HUB_GH_TOKEN || process.env.GITHUB_TOKEN || '',
  // 0.17.0: Toss Securities Open API, read-only (same key as the briefing runner).
  toss: {
    clientId: process.env.TOSSINVEST_CLIENT_ID || '',
    clientSecret: process.env.TOSSINVEST_CLIENT_SECRET || '',
    account: process.env.TOSSINVEST_ACCOUNT || '',
  },
  mirrorRoot: process.env.CC_MIRROR_ROOT || '/srv/cc-mirrors',
  workRoot: process.env.CC_WORK_ROOT || '/home/ccworker/work',
  askRoot: process.env.CC_ASK_ROOT || '/home/ccworker/ask', // 0.17.0: scratch folders of stock asks
  // Web push (stage 1). Generate once with `npx web-push generate-vapid-keys`; keep the private
  // key in the hub's .env only. Without both keys, task notifications are off.
  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || 'https://github.com/inoaole/cloud-claude',
  },
  // Session signing secret — required in production; dev fallback is intentionally obvious.
  sessionSecret: process.env.SESSION_SECRET || 'dev-insecure-change-me',
  // PIN to unlock the app from the phone.
  pin: process.env.HUB_PIN || '',
  // Session lifetime (SESSION_TTL like "7d"); default 7 days.
  sessionTtlMs: parseTtl(process.env.SESSION_TTL, 7 * 864e5),
  // Device registry (gitignored). Copy devices.example.json -> devices.json.
  devicesFile: process.env.DEVICES_FILE || path.join(repoRoot, 'devices.json'),
  // Hub-plane SQLite timeline (Sprint 5). Runtime data, gitignored; overridable for tests/deploy.
  dbFile: process.env.DB_FILE || path.join(repoRoot, 'data', 'timeline.db'),
  // Terminal relay (Sprint 3). The hub-only SSH key for classic-SSH (Mac) targets, and
  // the tmux path on macOS targets (non-login ssh lacks Homebrew's PATH). Fixed session
  // name = no injection surface. WS token TTL is short + single-use.
  hubKeyPath: process.env.HUB_SSH_KEY || path.join(os.homedir(), '.ssh', 'id_cloud_claude'),
  macTmuxPath: process.env.MAC_TMUX_PATH || '/opt/homebrew/bin/tmux',
  ptySession: process.env.PTY_SESSION || 'phone',
  relayLimits: {
    total: Number(process.env.DEVICE_MAX_LIVE_RELAYS || 4),
    pty: Number(process.env.PTY_MAX_SESSIONS || 2),
    shell: Number(process.env.SHELL_MAX_SESSIONS || 2),
    agent: Number(process.env.AGENT_MAX_SESSIONS || 2),
  },
  ptyLimits: {
    graceMs: parseTtl(process.env.PTY_GRACE, 45_000),
    connectMs: parseTtl(process.env.PTY_CONNECT_TIMEOUT, 15_000),
    idleMs: parseTtl(process.env.PTY_IDLE_TIMEOUT, 30 * 60_000),
    blockedMs: parseTtl(process.env.PTY_BLOCKED_TIMEOUT, 10_000),
    inputBytes: Number(process.env.PTY_INPUT_BYTES || 65_536),
    outputBytes: Number(process.env.PTY_OUTPUT_BYTES || 64 * 1024 * 1024),
    highWaterBytes: Number(process.env.PTY_HIGH_WATER_BYTES || 256 * 1024),
    lowWaterBytes: Number(process.env.PTY_LOW_WATER_BYTES || 64 * 1024),
    scrollbackLines: Number(process.env.PTY_SCROLLBACK_LINES || 300),
  },
  // QOS cockpit (quant-bot kernel), run as `user` through argv-only sudo. See qos.js.
  qos: qosConfig(process.env),
  // The server's one-agy-at-a-time lock, shared with the market briefing (1 GB RAM). See agent.js lockedArgv.
  llmLock: absolutePath('LLM_LOCK', process.env.LLM_LOCK || '/var/lib/briefing/llm.lock'),
  // The built React SPA (frontend/dist). Overridable so an atomic deploy can point at
  // a swapped-in directory. Falls back to the in-repo build path.
  paths: {
    repoRoot,
    pwaDir: process.env.PWA_DIR || path.join(repoRoot, 'frontend', 'dist'),
    // Briefing mp3s. NOT frontend/dist — a PWA rebuild wipes dist, and dist is served
    // publicly while these narrate real positions and stop levels.
    // In production set BRIEFING_DIR=/var/lib/briefing/audio: the generator runs under a
    // systemd sandbox with ProtectHome=yes, so anything under /home is unwritable to it.
    // The hub reads that directory via the briefingshare group. The repo-local default
    // below is for dev only.
    briefingDir: process.env.BRIEFING_DIR || path.join(repoRoot, 'data', 'briefings'),
  },
};

if (config.sessionSecret === 'dev-insecure-change-me') {
  console.warn('[config] SESSION_SECRET is the dev fallback — set a real value in .env before deploy.');
}
if (!config.pin) {
  console.warn('[config] HUB_PIN is not set — /auth will reject every PIN until you set one in .env.');
}
