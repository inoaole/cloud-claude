// cloud-claude hub — single Node process.
// Sprint 0: serve the PWA shell + /healthz.
// Sprint 1: PIN auth (POST /auth, POST /logout, GET /auth/me) + requireAuth middleware.
// Later: GET /devices, POST /ingest, GET /rollup, POST /note, WS /pty (all behind requireAuth).
import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';
import pty from 'node-pty';
import { config } from './config.js';
import {
  COOKIE, pinMatches, lockoutSeconds, recordFailure, resetFailures,
  createSession, sessionValid, revokeSession, signSid, unsignSid,
} from './auth.js';
import { loadDevices, readTailnetStatus, probeAll } from './devices.js';
import { issueWsToken, consumeWsToken, sweepTokens, buildPtyCommands, originAllowed, terminalTaskFor } from './pty.js';
import { createRelayLimiter } from './relay-limits.js';
import { createPtySessionManager } from './pty-session.js';
import { createPtyBridge, createShutdownHandler, jsonErrorHandler } from './server-lifecycle.js';
import { createSessionStore, listedSessions } from './sessions.js';
import { nowJobs } from './now.js';
import { createAgentWorker } from './worker.js';
import { createPusher, vapidSender } from './push.js';
import { createMe, ensureHomeSession } from './me.js';
import webpush from 'web-push';
import crypto from 'node:crypto';
import { assertCwd, assertAgentProvider, buildAgentCommand, createAgentBridge, runGemini, agyUsage, agentPromptFits, deviceCommand, sq } from './agent.js';
import { createApprovals, headCommand, changedFilesCommand, parseChangedFiles } from './approvals.js';
import { repoOk, mirrorPath, workPath, syncMirror, cloneCommand, pushFromMirror, listRepos, runLocal, workspaceBusy, canPush, prepareTask } from './workspace.js';
import { openDb, insertEvents, insertBriefing, latestBriefing, latestBriefingsByDate, lastBriefing } from './db.js';
import { createToss } from './toss.js';
import { stockPrompt, beginAsk } from './stock-ask.js';
import { overview as stocksOverview, chart as stocksChart, search as stocksSearch, symbol as stocksSymbol } from './stocks.js';
import { handleIngest } from './ingest.js';
import { mountResearch } from './research.js';
import { handleBriefing, latestFor, trendFrom, stopRulePush } from './market.js';
import { buildRollup } from './rollup.js';
import { handleSaveNote, getNote } from './notes.js';
import { createQos, pollOnce } from './qos.js';
import { mcpHandler } from './mcp.js';
import { createHubTools } from './hub-tools.js';
import os from 'node:os';
import { homePrepare, requestFresh } from './home.js';
import { createMorning, gatherMorning } from './morning.js';
import { todayInTz } from './rollup.js';
import { taskPrepare } from './worker-commands.js';

// Hub-plane timeline (Sprint 5). Opened once; WAL lets /timeline read while /ingest writes.
const db = openDb(config.dbFile);
const store = createSessionStore(db);
const me = createMe(db);
// A Claude child dies with the hub; only Gemini turns (in device tmux) outlive a restart.
for (const s of store.list()) {
  if (s.provider !== 'gemini' && ['starting', 'running', 'idle'].includes(s.status)) store.setStatus(s.id, 'exited');
  // A workspace task whose preparation the restart cut off would hold the workspace forever.
  // A stock ask cut off before its turn started: an error, unless its question is waiting (0.18.0:
  // drain starts it below).
  if (s.kind === 'stock' && s.status === 'starting' && s.pending == null) store.setStatus(s.id, 'error');
  if (s.repo && !s.baseSha && s.status === 'starting') {
    store.update(s.id, { status: 'error', pending: null, pendingAt: null });
    store.append(s.id, { type: 'note', text: '허브가 다시 시작돼서 준비가 멈췄어요. 이 작업을 지우고 다시 맡겨 주세요.', at: Date.now() });
  }
}

const app = express();
app.disable('x-powered-by');
app.use(cookieParser());

const pusher = createPusher({ db, send: vapidSender(webpush, config.vapid), audit });
// Research checks a digest over the raw report. Its bearer and 256kb parser run before express.json.
mountResearch(app, { db, requireAuth, token: process.env.RESEARCH_INGEST_TOKEN, notify: pusher.notify, audit });

// /ingest carries event batches → a larger cap (device-authed, tailnet-only). Scoped parser runs
// BEFORE the global one; express.json is idempotent, so the global 4kb parser then skips /ingest.
app.use('/ingest', express.json({ limit: '64kb' }));
// A briefing carries ~6 minutes of Korean narration plus evidence — 10-30kb, well past the
// global 4kb cap. This scoped parser MUST stay above the global one or every briefing 413s.
app.use('/api/market/briefing', express.json({ limit: '256kb' }));
app.use('/mcp', express.json({ limit: '64kb' }));
app.use(express.json({ limit: '4kb' }));

// Structured audit log — auth events only, never content (eng-review).
function audit(event, extra = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...extra }));
}

const relayLimiter = createRelayLimiter(config.relayLimits);
const ptySessions = createPtySessionManager({
  limiter: relayLimiter,
  limits: config.ptyLimits,
  audit,
  spawnPty: ({ file, args }) => pty.spawn(file, args, {
    name: 'xterm-color', cols: 80, rows: 24, cwd: process.env.HOME, env: process.env,
  }),
  capture: ({ file, args }) => new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: config.ptyLimits.connectMs, maxBuffer: 1024 * 1024 },
      (err, stdout) => err ? reject(err) : resolve(stdout),
    );
  }),
});
const bridgePty = createPtyBridge({
  config,
  buildCommands: buildPtyCommands,
  ptySessions,
  audit,
});
const bridgeAgent = createAgentBridge({
  limiter: relayLimiter,
  audit,
  setStatus: store.setStatus,
  // The chat lives on the session, so it survives both the socket and the child.
  transcript: { append: store.append, read: store.read },
  spawnAgent: (device, session) => {
    const { file, args } = buildAgentCommand(device, session.cwd, {
      hubKeyPath: config.hubKeyPath,
      permissionMode: 'acceptEdits',
      provider: session.provider,
      model: session.model,
    });
    return spawn(file, args, { env: process.env, detached: true });
  },
});

// Short device commands for the background worker. Never rejects: a device we cannot reach is
// an answer (non-zero code), not an exception.
function runOnDevice({ file, args }, stdin, timeoutMs = config.ptyLimits.connectMs) {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout) => resolve({
        code: err ? (Number.isInteger(err.code) ? err.code : -1) : 0,
        stdout: String(stdout ?? ''),
      }),
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(stdin ?? '');
  });
}

// Gemini sessions: turns run in tmux on the device and outlive the app and the hub.
// The home session is the assistant: hub MCP tools only, a fresh agy conversation each day.
const isHome = (s) => Boolean(s?.id) && s.id === me.get().homeSessionId;
// `worker` is made below; the note is posted at turn time, by then it exists.
const prepareHome = homePrepare({ me, store, tz: config.tz, now: Date.now, post: (id, evt) => worker.post(id, evt) });
const worker = createAgentWorker({
  prepare: (s, text) => (isHome(s) ? prepareHome(s, text) : s.kind === 'stock' ? prepareStock(s, text) : taskPrepare(s, text)),
  // Stage 4: after a task turn, record its diff and ask before pushing (approvals.js).
  afterTurn: (s, final) => approvals.afterTurn(s, final),
  // The morning call is the hub's other agy: the home chat waits while it runs.
  // One agy for the home chat (not during the morning call), one for a workspace task (1 GB hub).
  busy: (s) => (isHome(s) ? morning.running() : workspaceBusy(store.list(), s)),
  store,
  run: runOnDevice,
  spawn: ({ file, args }) => spawn(file, args, { env: process.env, detached: true }),
  // The home chat answers while you look at it: no push for it (only background tasks).
  notify: (p) => (p.sessionId && p.sessionId === me.get().homeSessionId ? undefined : pusher.notify(p)),
  commandOpts: { hubKeyPath: config.hubKeyPath },
});

// Pushes wait for the phone. A push gets a minute: it talks to the git host, not just the device.
const approvals = createApprovals({
  db, store,
  // Hub-workspace tasks push from the hub's mirror with the token; the worker never sees it.
  workspace: {
    mirrorRoot: config.mirrorRoot,
    pushFromMirror: (a) => pushFromMirror({ ...a, token: config.githubToken, run: runLocal }),
  },
  run: (cmd) => runOnDevice(cmd, '', 60_000),
  loadDevices: () => loadDevices(config.devicesFile),
  post: (id, evt) => { if (store.get(id)) worker.post(id, evt); },
  notify: (p) => pusher.notify(p),
  homeId: () => me.get().homeSessionId ?? null,
  commandOpts: { hubKeyPath: config.hubKeyPath },
  now: Date.now,
});
approvals.recover();

// The morning message: once a day, only when something changed (morning.js).
const morning = createMorning({
  settings: { get: me.getSetting, set: me.setSetting },
  gather: async () => {
    const devices = await loadDevices(config.devicesFile).catch(() => []);
    ensureHomeSession({ me, store, devices, config }); // the message needs a home chat to land in
    const now = Date.now();
    return gatherMorning({
      db, store, homeSessionId: me.get().homeSessionId, tz: config.tz, now,
      since: Number(me.getSetting('morningAt')) || now - 864e5,
      devices: await probeAll(devices, await readTailnetStatus()),
    });
  },
  // The fast home model: the morning call is short, so it barely overlaps a home turn (one agy at a time).
  runGemini: (prompt, input) => runGemini(prompt, input, undefined, null, config.homeModel),
  // When the run is over, a home message sent meanwhile starts (0.18.0).
  onIdle: () => worker.drain(),
  usage: () => agyUsage(),
  post: (evt) => { const id = me.get().homeSessionId; if (id && store.get(id)) worker.post(id, evt); },
  push: (p) => pusher.notify(p),
  homeBusy: () => store.get(me.get().homeSessionId)?.status === 'running',
  name: () => me.get().name,
  tz: config.tz,
  now: Date.now,
});
setInterval(() => {
  morning.maybeRun('tick').catch((err) => audit('morning_error', { msg: String(err?.message || err) }));
}, 10 * 60_000).unref();

// ── QOS verdicts: cockpit bridge + 10-minute push when new items wait ───────
const qos = createQos({ run: (cmd, t) => runOnDevice(cmd, '', t), cfg: config.qos });
setInterval(() => {
  pollOnce({
    qos,
    getIds: () => { try { return JSON.parse(me.getSetting('qos_notified_ids') ?? '[]'); } catch { return []; } },
    setIds: (ids) => me.setSetting('qos_notified_ids', JSON.stringify(ids)),
    notify: (p) => pusher.notify(p),
    audit,
  }).catch((err) => audit('qos_poll_failed', { status: 0, error: String(err?.message || err) }));
}, 10 * 60_000).unref();

function setSessionCookie(res, sid) {
  res.cookie(COOKIE, signSid(sid, config.sessionSecret), {
    httpOnly: true,
    secure: true, // page is HTTPS (tailscale serve); browser honours Secure
    sameSite: 'strict',
    maxAge: config.sessionTtlMs,
    path: '/',
  });
}

export function requireAuth(req, res, next) {
  const sid = unsignSid(req.cookies?.[COOKIE], config.sessionSecret);
  if (sid && sessionValid(sid)) {
    req.sid = sid;
    return next();
  }
  return res.status(401).json({ error: 'unauthorized' });
}

// Health check (public).
app.get('/healthz', (_req, res) => {
  res.json({ ok: true, service: 'cloud-claude-hub', version: config.version });
});

// ── Auth ────────────────────────────────────────────────────────────────────
app.post('/auth', (req, res) => {
  const locked = lockoutSeconds();
  if (locked) {
    audit('auth_locked', { retryAfter: locked });
    return res.status(429).json({ error: 'locked', retryAfter: locked });
  }
  if (!config.pin) {
    audit('auth_no_pin_configured');
    return res.status(503).json({ error: 'pin_not_configured' });
  }
  if (pinMatches(req.body?.pin, config.pin)) {
    resetFailures();
    const sid = createSession(config.sessionTtlMs);
    setSessionCookie(res, sid);
    audit('auth_ok');
    return res.json({ ok: true });
  }
  recordFailure();
  audit('auth_fail', { lockout: lockoutSeconds() });
  return res.status(401).json({ error: 'bad_pin', lockout: lockoutSeconds() });
});

app.post('/logout', (req, res) => {
  const sid = unsignSid(req.cookies?.[COOKIE], config.sessionSecret);
  if (sid) revokeSession(sid);
  res.clearCookie(COOKIE, { path: '/' });
  audit('logout');
  res.json({ ok: true });
});

app.get('/auth/me', requireAuth, (_req, res) => res.json({ ok: true }));

// ── Devices (Machines tab) — probe the 4-device allowlist from the hub ─────────
app.get('/devices', requireAuth, async (_req, res) => {
  try {
    const devices = await loadDevices(config.devicesFile);
    const status = await readTailnetStatus();
    const rows = await probeAll(devices, status);
    res.json({ devices: rows, tailnet: Boolean(status) });
  } catch (err) {
    audit('devices_error', { msg: String(err?.message || err) });
    res.status(500).json({ error: 'devices_failed' });
  }
});

// ── Hub plane: collector ingest → SQLite timeline (Sprint 5) ──────────────────
// POST /ingest — a device's collector pushes an event batch. Auth = per-device ingest token
// (Bearer), NOT the phone PIN. Idempotent (INSERT OR IGNORE on deterministic event_id).
app.post('/ingest', async (req, res) => {
  let devices;
  try {
    devices = await loadDevices(config.devicesFile);
  } catch (err) {
    audit('ingest_error', { msg: String(err?.message || err) });
    return res.status(500).json({ error: 'ingest_failed' });
  }
  const r = handleIngest({
    devices,
    body: req.body,
    authHeader: req.headers.authorization,
    insertFn: (events, now) => insertEvents(db, events, now),
  });
  audit(r.status === 200 ? 'ingest_ok' : 'ingest_reject', {
    deviceId: req.body?.device_id, status: r.status,
    ...(r.status === 200 ? r.body : { reason: r.body?.error }),
  });
  res.status(r.status).json(r.body);
});

// ── Hub plane: Today rollup + reflection note (Sprint 6) ──────────────────────
// GET /rollup?date=YYYY-MM-DD&tz=<IANA> — the day's summary, derived on read. The note is
// embedded so Today renders from ONE fetch. tz falls back to the hub config only.
app.get('/rollup', requireAuth, (req, res) => {
  try {
    const date = String(req.query.date || '');
    const tz = String(req.query.tz || config.tz);
    const rollup = buildRollup(db, { date, tz, now: Date.now() });
    rollup.note = getNote(db, date);
    res.json(rollup);
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg === 'bad date' || msg === 'bad tz') return res.status(400).json({ error: msg.replace(' ', '_') });
    audit('rollup_error', { msg });
    res.status(500).json({ error: 'rollup_failed' });
  }
});

// POST /note {date, tz, text} — upsert today's one line (PIN path; /ingest still rejects notes).
app.post('/note', requireAuth, (req, res) => {
  const r = handleSaveNote(db, req.body);
  if (r.status !== 200) audit('note_reject', { reason: r.body?.error });
  res.status(r.status).json(r.body);
});

// ── Agent sessions (Device plane, v0.6) ───────────────────────────────────────
// 지금 하는 일 (0.18.0): running, waiting and just-finished work, for the bar above the tabs.
app.get('/api/now', requireAuth, async (_req, res) => {
  const devices = await loadDevices(config.devicesFile).catch(() => []);
  res.json({ jobs: nowJobs({ sessions: store.list(), devices, homeId: me.get().homeSessionId ?? null, now: Date.now() }) });
});

app.get('/sessions', requireAuth, (req, res) => {
  res.json({ sessions: listedSessions(store.list(req.query.device), req.query.kind) });
});

// "바뀐 파일 보기": a task's changed files since its base, read on the device as its user.
app.get('/sessions/:id/files', requireAuth, async (req, res) => {
  const s = store.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'unknown_session' });
  if (!s.cwd || !s.baseSha) return res.status(409).json({ error: 'no_folder' });
  const devices = await loadDevices(config.devicesFile).catch(() => []);
  const device = devices.find((d) => d.id === s.deviceId);
  if (!device) return res.status(404).json({ error: 'unknown_device' });
  let r;
  try {
    r = await runOnDevice(changedFilesCommand(device, s.cwd, s.baseSha, { hubKeyPath: config.hubKeyPath }), '', 15_000);
  } catch { r = { code: -1, stdout: '' }; }
  if (r.code !== 0) return res.status(410).json({ error: 'gone' });
  return res.json(parseChangedFiles(r.stdout));
});

// A task from the code tab: {device, cwd, text, askPush}. With `text` its first turn starts here, so
// the phone can close at once. With `cwd`, the commit it starts from is kept for the diff stat.
app.post('/sessions', requireAuth, async (req, res) => {
  const { device: deviceId, cwd, title, text, askPush } = req.body || {};
  const devices = await loadDevices(config.devicesFile);
  const device = devices.find((d) => d.id === deviceId && d.enabled !== false);
  if (!device) return res.status(404).json({ error: 'unknown_device' });
  if (cwd != null) {
    try { assertCwd(cwd); } catch { return res.status(400).json({ error: 'bad_cwd' }); }
  }
  if (text != null && (typeof text !== 'string' || !text.trim())) return res.status(400).json({ error: 'bad_text' });
  if (text != null && !agentPromptFits(text)) return res.status(413).json({ error: 'too_large' });
  if (askPush != null && typeof askPush !== 'boolean') return res.status(400).json({ error: 'bad_ask_push' });
  const provider = device.agentProvider || config.agentProvider;
  try { assertAgentProvider(provider); } catch { return res.status(503).json({ error: 'bad_agent_provider' }); }
  if (text != null && provider !== 'gemini') return res.status(400).json({ error: 'bad_agent_provider' });
  if (device.runAs) return createWorkspaceTask(req, res, device, { text, askPush, title });
  let baseSha = null;
  if (cwd != null && provider === 'gemini') {
    const r = await runOnDevice(headCommand(device, cwd, { hubKeyPath: config.hubKeyPath }));
    const sha = r.stdout.trim().split('\n').at(-1);
    if (r.code === 0 && /^[0-9a-f]{40}$/.test(sha)) baseSha = sha;
  }
  const session = store.create({
    deviceId, cwd, provider, baseSha, askPush: askPush ?? true,
    title: title || (text ? text.trim().split('\n')[0].slice(0, 40) : undefined),
    model: provider === 'gemini' ? (device.agentModel || config.agentModel) : null,
  });
  audit(text != null ? 'task_create' : 'session_create', { id: session.id, device: deviceId });
  if (text != null) worker.send(device, session.id, text);
  res.status(201).json({ session: store.get(session.id) });
});

// A task in the hub workspace. The hub answers after the checks; the mirror, the clone and the first
// turn follow in the background, with progress in the task's chat. A failure ends the task with the
// reason and removes its clone.
async function createWorkspaceTask(req, res, device, { text, askPush, title }) {
  const { repo } = req.body || {};
  if (!config.githubToken) return res.status(503).json({ error: 'no_github_token' });
  if (!repoOk(repo)) return res.status(400).json({ error: 'bad_repo' });
  if (typeof text !== 'string') return res.status(400).json({ error: 'bad_text' });
  // The list shows only pushable repos; the server checks too, so nothing else is ever mirrored.
  if (!(await canPush({ token: config.githubToken, fullName: repo }).catch(() => false))) {
    return res.status(403).json({ error: 'not_pushable' });
  }
  // 0.18.0: never refused for being busy. Its first turn waits for the workspace like any other.
  const dir = workPath(config.workRoot, repo, crypto.randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9_-]/g, '_'));
  const session = store.create({
    deviceId: device.id, cwd: dir, provider: 'gemini', baseSha: null, repo, askPush: askPush ?? true,
    title: title || text.trim().split('\n')[0].slice(0, 40),
    model: device.agentModel || config.agentModel,
  });
  const { id } = session;
  audit('task_create', { id, device: device.id, repo });
  res.status(201).json({ session: store.get(id) });

  const removeDir = () => runOnDevice(deviceCommand(device, `rm -rf ${sq(dir)}`)).catch(() => {});
  const note = (t) => { if (store.get(id)) worker.post(id, { type: 'note', text: t, at: Date.now() }); };
  prepareTask({
    sync: async () => {
      const r = await syncMirror({ fullName: repo, root: config.mirrorRoot, token: config.githubToken, run: runLocal });
      if (!r.ok) audit('workspace_sync_failed', { repo });
      return r;
    },
    clone: async () => {
      const c = await runOnDevice(cloneCommand(device, mirrorPath(config.mirrorRoot, repo), dir), '', 120_000);
      const sha = c.stdout.trim().split('\n').at(-1);
      return c.code === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
    },
    start: async (sha) => {
      // Deleted while it was being prepared (DELETE marks it first, before its own awaits):
      // its clone goes, and no turn starts.
      if (store.get(id)?.status !== 'starting') { await removeDir(); return true; }
      store.update(id, { baseSha: sha });
      // Its own instruction goes first, before anything typed while it was prepared.
      return worker.send(device, id, text, { first: true });
    },
    note,
    fail: async (t) => {
      await removeDir();
      if (store.get(id)?.status !== 'starting') return;
      note(t);
      // No clone any more: no baseSha, so the task never takes another turn.
      store.update(id, { status: 'error', baseSha: null, pending: null, pendingAt: null });
    },
  }).catch(() => {});
  return undefined;
}

// QOS cockpit routes (blind verdict inbox).
const sendQos = (res, p) => Promise.resolve(p).then(({ status, body }) => res.status(status).json(body));
app.get('/api/qos/inbox', requireAuth, (_req, res) => sendQos(res, qos.inbox()));
app.get('/api/qos/proposals/:id', requireAuth, (req, res) => sendQos(res, qos.show(req.params.id)));
app.post('/api/qos/proposals/:id/decide', requireAuth, async (req, res) => {
  const r = await qos.decide(req.params.id, req.body);
  if (r.status === 200) { // ponytail: only applied decisions are audited; never the verdict value or reason
    const b = req.body ?? {};
    audit('qos_decide', { id: req.params.id, kind: b.verdict !== undefined ? 'verdict' : b.approve === true ? 'approve' : 'reject' });
  }
  res.status(r.status).json(r.body);
});

// Repos in the hub workspace, for the new-task screen (0.15.0: coding tasks run on the hub only).
app.get('/api/projects', requireAuth, async (_req, res) => {
  const devices = await loadDevices(config.devicesFile).catch(() => []);
  const ws = devices.find((d) => d.role === 'hub' && d.runAs && d.enabled !== false);
  if (!ws) return res.status(503).json({ error: 'no_workspace' });
  if (!config.githubToken) return res.status(503).json({ error: 'no_github_token' });
  try {
    const repos = await listRepos({ token: config.githubToken });
    res.json({ projects: repos.map((r) => ({ device: ws.id, deviceLabel: ws.label || ws.id, repo: r.fullName, name: r.name })) });
  } catch (err) {
    audit('projects_error', { msg: String(err?.message || err) });
    res.status(502).json({ error: 'github_failed' });
  }
});

// ── Approvals (stage 4) ──────────────────────────────────────────────────────
app.get('/api/approvals', requireAuth, (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  res.json({ approvals: approvals.list(status) });
});
app.post('/api/approvals/:id', requireAuth, async (req, res) => {
  const allow = req.body?.allow;
  if (typeof allow !== 'boolean') return res.status(400).json({ error: 'bad_allow' });
  const r = await approvals.decide(req.params.id, allow);
  audit('approval_decide', { id: req.params.id, allow, status: r.status });
  if (r.status === 404) return res.status(404).json({ error: 'unknown_approval' });
  if (r.status === 409) return res.status(409).json({ error: 'already_decided', approval: r.approval });
  res.json({ approval: r.approval });
});

app.delete('/sessions/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const session = store.get(id);
  if (!session) return res.status(404).json({ error: 'unknown_session' });
  // A workspace task still being prepared must not start its turn while this delete awaits.
  if (session.status === 'starting') store.setStatus(id, 'exited');
  if (session.provider === 'gemini') {
    // A device gone from the registry cannot be cleaned, but reading still stops and the session goes.
    // The device is looked up inside remove: it stops waiting and frees its slot before any await.
    const found = loadDevices(config.devicesFile).catch(() => []).then((ds) => ds.find((d) => d.id === session.deviceId) ?? null);
    await worker.remove(found, id);
    const device = await found;
    // A workspace task's clone goes too (only ever under the work root).
    // A workspace task's clone, or a stock ask's scratch folder (only ever under those roots).
    if (device?.runAs && (session.cwd?.startsWith(`${config.workRoot}/`) || session.cwd?.startsWith(`${config.askRoot}/`))) {
      await runOnDevice(deviceCommand(device, `rm -rf ${sq(assertCwd(session.cwd))}`, { hubKeyPath: config.hubKeyPath }));
    }
  } else {
    bridgeAgent.deleteSession(id);
  }
  store.remove(id);
  audit('session_kill', { id });
  res.status(204).end();
});

// ── Terminal relay (Device plane) ─────────────────────────────────────────────
// A short-lived, single-use WS token is minted here (authenticated, same-origin cookie)
// and then presented on the WS query string. WS cookies are CSRF-hijackable, so the token
// — not the cookie — authorizes the socket, alongside an Origin check (codex hardening).
// ── 나: the assistant's name and color, and the home conversation ─────────────
app.get('/api/me', requireAuth, (_req, res) => {
  const { name, color, homeSessionId } = me.get();
  res.json({ name, color, homeSessionId }); // the code tab leaves the home conversation out
});
// "새 대화" on home: the next home turn starts a fresh agy conversation.
app.post('/api/me/fresh', requireAuth, (_req, res) => {
  requestFresh(me);
  audit('home_fresh', {});
  res.status(204).end();
});
app.put('/api/me', requireAuth, (req, res) => {
  try {
    me.update({ name: req.body?.name, color: req.body?.color });
  } catch (err) {
    return res.status(400).json({ error: err.message === 'bad_color' ? 'bad_color' : 'bad_name' });
  }
  const { name, color } = me.get();
  res.json({ name, color });
});
app.post('/api/home', requireAuth, async (_req, res) => {
  const devices = await loadDevices(config.devicesFile).catch(() => []);
  const r = ensureHomeSession({ me, store, devices, config });
  if (r.error) return res.status(503).json({ error: r.error });
  res.json({ session: r.session });
});

// ── Push ─────────────────────────────────────────────────────────────────────
app.get('/api/push/key', requireAuth, (_req, res) => res.json({ key: config.vapid.publicKey || null }));
app.post('/api/push/subscribe', requireAuth, (req, res) => {
  try { pusher.subscribe(req.body); } catch { return res.status(400).json({ error: 'bad_subscription' }); }
  audit('push_subscribe', {});
  res.status(204).end();
});

app.post('/pty/token', requireAuth, (req, res) => {
  const { token, ttl } = issueWsToken(req.sid);
  audit('pty_token_issued');
  res.json({ token, ttl });
});

// ── Market briefing ──────────────────────────────────────────────────────────
// POST is device-authed (bearer), like /ingest. Reads are behind the phone PIN.
app.post('/api/market/briefing', async (req, res) => {
  let devices;
  try {
    devices = await loadDevices(config.devicesFile);
  } catch (err) {
    audit('briefing_error', { msg: String(err?.message || err) });
    return res.status(500).json({ error: 'briefing_failed' });
  }
  const r = handleBriefing({
    devices,
    body: req.body,
    authHeader: req.headers.authorization,
    insertFn: (row) => insertBriefing(db, row),
  });
  if (r.status === 200 && req.body?.date === todayInTz(Date.now(), config.tz)) {
    morning.maybeRun('briefing').catch((err) => audit('morning_error', { msg: String(err?.message || err) }));
    // Once per run: a retried POST (stored: false) does not push again.
    const stop = r.body.stored === true ? stopRulePush(req.body) : null;
    if (stop) pusher.notify(stop).catch(() => {});
  }
  audit(r.status === 200 ? 'briefing_ok' : 'briefing_reject', {
    runId: req.body?.run_id, status: r.status,
    ...(r.status === 200 ? { briefingStatus: req.body?.status } : { reason: r.body?.error }),
  });
  res.status(r.status).json(r.body);
});

// Always 200 with an explicit state (ready | pending | missing) — never 404. "Nothing yet"
// and "the generator never reported" must not render the same, and a 404 is also
// indistinguishable from a routing mistake on the client.
// Prices by date for the stock trend lines. days: 2–90, default 30.
app.get('/api/market/trend', requireAuth, (req, res) => {
  const days = Math.min(90, Math.max(2, Number.parseInt(req.query.days, 10) || 30));
  try {
    res.json(trendFrom(latestBriefingsByDate(db, days)));
  } catch (err) {
    audit('trend_read_error', { msg: String(err?.message || err) });
    res.status(500).json({ error: 'read_failed' });
  }
});

// ── Stocks on Toss (0.17.0, issue #42) ─────────────────────────────────────
const toss = createToss(config.toss);
const briefingPayload = () => { try { return JSON.parse(lastBriefing(db)?.payload ?? 'null'); } catch { return null; } };
const SYMBOL_RE = /^[A-Za-z.]{1,10}$/;
// Errors carry only status and Toss's code (toss.js); the app gets a fixed word.
const stocksRoute = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (err) {
    audit('stocks_error', { msg: String(err?.message || err).slice(0, 80) });
    res.status(err?.message === 'bad_period' ? 400 : 502).json({ error: err?.message === 'bad_period' ? 'bad_period' : 'toss_failed' });
  }
};
app.get('/api/stocks/overview', requireAuth, stocksRoute(() => stocksOverview(toss, briefingPayload())));
app.get('/api/stocks/chart', requireAuth, (req, res, next) => {
  const sym = String(req.query.symbol ?? '');
  if (sym !== 'portfolio' && !SYMBOL_RE.test(sym)) return res.status(400).json({ error: 'bad_symbol' });
  return stocksRoute(() => stocksChart(toss, { symbol: sym === 'portfolio' ? sym : sym.toUpperCase(), period: String(req.query.period ?? '') }))(req, res, next);
});
app.get('/api/stocks/search', requireAuth, stocksRoute((req) => stocksSearch(toss, briefingPayload(), String(req.query.q ?? '').slice(0, 40))));
app.get('/api/stocks/:symbol', requireAuth, (req, res, next) => {
  if (!SYMBOL_RE.test(req.params.symbol)) return res.status(400).json({ error: 'bad_symbol' });
  return stocksRoute(() => stocksSymbol(toss, briefingPayload(), req.params.symbol))(req, res, next);
});

// "AI에게 묻기" (spec §5.3): a `stock` session on the workspace device, web-only, with the hub's Toss
// numbers in each prompt. `find` asks the AI to find a ticker from a company name.
const stockFacts = new Map(); // session id → { facts, asOf }, read by prepareStock (prepare is sync)
function prepareStock(s, text) {
  const f = stockFacts.get(s.id);
  return stockPrompt({ name: me.get().name, facts: f?.facts ?? null, asOf: f?.asOf ?? '', text, first: s.conversationId == null });
}
app.post('/api/stocks/:symbol/ask', requireAuth, async (req, res) => {
  const raw = req.params.symbol;
  const sym = raw === 'find' ? 'find' : SYMBOL_RE.test(raw) ? raw.toUpperCase() : null;
  const text = req.body?.text;
  if (!sym) return res.status(400).json({ error: 'bad_symbol' });
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) return res.status(400).json({ error: 'bad_text' });
  const devices = await loadDevices(config.devicesFile).catch(() => []);
  const ws = devices.find((d) => d.role === 'hub' && d.runAs && d.enabled !== false);
  if (!ws) return res.status(503).json({ error: 'no_workspace' });
  // Slow parts first (ssh, Toss); then session and send with no await between (C1). Never busy (0.18.0).
  const dir = `${config.askRoot}/${crypto.randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9_-]/g, '_')}`;
  const mk = await runOnDevice(deviceCommand(ws, `mkdir -p ${sq(assertCwd(dir))}`, { hubKeyPath: config.hubKeyPath }));
  if (mk.code !== 0) return res.status(502).json({ error: 'ask_folder_failed' });
  const facts = sym === 'find' ? null : await stocksSymbol(toss, briefingPayload(), sym).catch(() => null);
  const asOf = new Intl.DateTimeFormat('sv-SE', { timeZone: config.tz, dateStyle: 'short', timeStyle: 'short' }).format(new Date());
  const r = beginAsk({
    store, ws, title: sym === 'find' ? '종목 찾기' : `${sym} 묻기`, fresh: Boolean(req.body?.fresh), now: Date.now(),
    model: ws.agentModel || config.agentModel, newDir: () => dir,
    send: (s) => { stockFacts.set(s.id, { facts, asOf }); return worker.send(ws, s.id, text.trim()); },
  });
  // The folder made above is unused when an ask was continued, or its session vanished.
  if (!r.session || r.session.cwd !== dir) runOnDevice(deviceCommand(ws, `rm -rf ${sq(assertCwd(dir))}`, { hubKeyPath: config.hubKeyPath })).catch(() => {});
  if (!r.session) return res.status(500).json({ error: 'ask_failed' });
  const { session } = r;
  audit('stock_ask', { id: session.id, symbol: sym });
  return res.status(201).json({ session: store.get(session.id) });
});

app.get('/api/market/latest', requireAuth, (_req, res) => {
  try {
    res.json(latestFor((date) => latestBriefing(db, date), Date.now(), () => lastBriefing(db)));
  } catch (err) {
    audit('briefing_read_error', { msg: String(err?.message || err) });
    res.status(500).json({ error: 'read_failed' });
  }
});

// Audio sits behind the PIN gate. It narrates real positions and stop levels,
// so it must never ride on the public PWA static mount. Registered before the SPA fallback.
app.use(
  '/api/market/audio',
  requireAuth,
  express.static(config.paths.briefingDir, {
    fallthrough: false,
    setHeaders(res) {
      res.setHeader('Cache-Control', 'private, max-age=31536000');
    },
  })
);

// ── MCP: the home assistant's hub tools ─────────────────────────────────────
// Not behind the PIN: agy on the hub calls it with a bearer token (tailscale serve forwards remote
// requests from loopback too, so the token is the guard, not the address).
const hubTools = createHubTools({
  db, store, me,
  loadDevices: () => loadDevices(config.devicesFile),
  readStatus: () => readTailnetStatus(),
  probe: probeAll,
  run: runOnDevice,
  commandOpts: { hubKeyPath: config.hubKeyPath },
  tz: config.tz,
  now: Date.now,
});
app.post('/mcp', mcpHandler({ tools: hubTools, token: config.mcpToken }));
app.all('/mcp', (_req, res) => res.status(405).end());
// agy probes OAuth metadata before using an HTTP MCP server; the SPA fallback must not answer 200.
app.get('/.well-known/*', (_req, res) => res.status(404).end());

// ── PWA shell (public — serves the unlock screen to unauthenticated users) ────
app.use(
  express.static(config.paths.pwaDir, {
    extensions: ['html'],
    setHeaders(res, filePath) {
      // Content-hashed Vite assets are immutable; the SW + HTML shell must revalidate
      // so a redeploy is picked up immediately.
      if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  })
);

app.get('*', (_req, res) => {
  res.sendFile(path.join(config.paths.pwaDir, 'index.html'));
});
app.use(jsonErrorHandler(audit));

// ── WS /pty relay: phone ⟷ hub ⟷ (ssh) ⟷ tmux ─────────────────────────────────
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
setInterval(() => sweepTokens(), 60_000).unref();

server.on('upgrade', async (req, socket, head) => {
  const reject = (code, event, extra) => {
    audit(event, extra);
    socket.write(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    // /pty = live terminal · /agent = agent chat (needs a session).
    if (!['/pty', '/agent'].includes(url.pathname)) {
      return reject('404 Not Found', 'ws_bad_path', { path: url.pathname });
    }
    if (!originAllowed(req.headers.origin, req.headers.host)) {
      return reject('403 Forbidden', 'ws_bad_origin', { origin: req.headers.origin || null });
    }
    const sid = consumeWsToken(url.searchParams.get('token'));
    if (!sid || !sessionValid(sid)) return reject('401 Unauthorized', 'ws_bad_token');

    const deviceId = url.searchParams.get('device');
    const devices = await loadDevices(config.devicesFile);
    const device = devices.find((d) => d.id === deviceId && d.enabled !== false);
    if (!device) return reject('404 Not Found', 'ws_bad_device', { device: deviceId });

    if (url.pathname === '/agent') {
      const session = store.get(url.searchParams.get('session'));
      if (!session || session.deviceId !== deviceId) return reject('404 Not Found', 'ws_bad_session');
      return wss.handleUpgrade(req, socket, head, (ws) => (session.provider === 'gemini'
        ? worker.attach(ws, device, session)
        : bridgeAgent(ws, device, session)));
    }
    // ?task=<sessionId>: the terminal of that task, in its folder.
    let task = null;
    const taskId = url.searchParams.get('task');
    if (taskId) {
      task = terminalTaskFor(store.get(taskId), deviceId);
      if (task === undefined) return reject('404 Not Found', 'ws_bad_task');
    }
    wss.handleUpgrade(req, socket, head, (ws) => bridgePty(ws, device, task));
  } catch (err) {
    reject('500 Internal Server Error', 'pty_upgrade_error', { msg: String(err?.message || err) });
  }
});

// Pick up Gemini turns that were running when the hub went down.
loadDevices(config.devicesFile).catch(() => []).then((devices) => {
  for (const s of store.running()) {
    if (s.provider !== 'gemini') continue;
    const device = devices.find((d) => d.id === s.deviceId && d.enabled !== false);
    try {
      if (device) worker.resume(device, s);
      else store.setStatus(s.id, 'error');
    } catch (err) {
      audit('agent_resume_error', { id: s.id, msg: String(err?.message || err) });
    }
  }
  // Work that was waiting when the hub went down starts when its slot is free (0.18.0).
  worker.drain(devices.filter((d) => d.enabled !== false));
}).catch((err) => audit('agent_resume_error', { msg: String(err?.message || err) }));

server.listen(config.port, () => {
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  console.log(`[hub] listening on :${port} (tz=${config.tz}, log=${config.logLevel})`);
  if (!existsSync(config.llmLock)) console.warn(`[hub] LLM_LOCK ${config.llmLock} not found: agy runs unlocked`);
  console.log(`[hub] front with:  sudo tailscale serve --bg ${port}`);
});

const shutdown = createShutdownHandler({
  server,
  ptySessions: {
    closeAll() {
      let error;
      try { ptySessions.closeAll(); } catch (caught) { error = caught; }
      try { bridgeAgent.closeAll(); } catch (caught) { error ??= caught; }
      try { worker.closeAll(); } catch (caught) { error ??= caught; }
      if (error) throw error;
    },
  },
  exit: (code) => process.exit(code),
});

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
