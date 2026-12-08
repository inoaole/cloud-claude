// Single fetch wrapper for the hub. Same-origin (dev uses Vite's proxy), always sends
// the session cookie, and funnels every unexpected 401 to a global handler so protected
// screens drop back to the unlock gate instead of showing broken/empty UI.

// Paths that legitimately return 401 as data (not "session expired") — never trip the gate.
const AUTH_PATHS = new Set(['/auth', '/auth/me', '/logout']);

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;

/** Register the app-level "session is gone" handler (App wires this to its state machine). */
export function setUnauthorizedHandler(fn: UnauthorizedHandler | null): void {
  onUnauthorized = fn;
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) {
    super(`api ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  });
  // A 401 on a protected endpoint means the session lapsed — kick back to unlock.
  if (res.status === 401 && !AUTH_PATHS.has(path)) {
    onUnauthorized?.();
  }
  return res;
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

// ── Auth ────────────────────────────────────────────────────────────────────
export type LoginResult =
  | { kind: 'ok' }
  | { kind: 'bad_pin' }
  | { kind: 'locked'; retryAfter: number }
  | { kind: 'no_pin' }
  | { kind: 'unreachable' };

export async function login(pin: string): Promise<LoginResult> {
  let res: Response;
  try {
    res = await apiFetch('/auth', { method: 'POST', body: JSON.stringify({ pin }) });
  } catch {
    return { kind: 'unreachable' };
  }
  if (res.ok) return { kind: 'ok' };
  const body = await readJson(res);
  if (res.status === 429) {
    const retryAfter = Number(body.retryAfter) || 60;
    return { kind: 'locked', retryAfter };
  }
  if (res.status === 503) return { kind: 'no_pin' };
  if (res.status === 401) return { kind: 'bad_pin' };
  // 5xx / 502 gateway (hub process down) etc. — NOT a wrong PIN. Be honest.
  return { kind: 'unreachable' };
}

/** Is there a live session? Used on boot to skip the unlock screen. */
export async function checkAuth(): Promise<boolean> {
  try {
    const res = await apiFetch('/auth/me');
    return res.ok;
  } catch {
    throw new ApiError(0, 'unreachable');
  }
}

export async function logout(): Promise<void> {
  try {
    await apiFetch('/logout', { method: 'POST' });
  } catch {
    /* best-effort; the state machine clears locally regardless */
  }
}

// ── Devices (Machines tab) ────────────────────────────────────────────────────
export type DeviceStatus = 'online' | 'offline' | 'disabled';

export interface Device {
  id: string;
  label: string;
  os: string | null;
  isHub: boolean;
  status: DeviceStatus;
  reason: string | null;
  /** Human-readable offline explanation (design: distinguish the reason honestly). */
  detail: string | null;
  /** 0.16.0: the worker's character for this device (the hub validates it; gray cloud by default). */
  character?: { kind: 'sprout' | 'acorn' | 'cloud' | 'bean'; color: CharacterColor | 'steel' | 'natural' };
}

export async function getDevices(): Promise<Device[]> {
  const res = await apiFetch('/devices');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  const body = await readJson(res);
  return Array.isArray(body.devices) ? (body.devices as Device[]) : [];
}

/** Mint a short-lived, single-use WS token for the terminal relay. */
export async function getPtyToken(): Promise<string> {
  const res = await apiFetch('/pty/token', { method: 'POST' });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  const body = await readJson(res);
  if (typeof body.token !== 'string') throw new ApiError(res.status, body);
  return body.token;
}

// ── Agent sessions (Agent mode) ───────────────────────────────────────────────
export interface AgentSession {
  id: string;
  deviceId: string;
  kind: string;
  title: string;
  cwd: string | null;
  status: string;
  createdAt: number;
  provider?: 'claude' | 'gemini';
  model?: string | null;
  /** When the current turn began (epoch ms), while status is 'running'. */
  turnStartedAt?: number | null;
  /** The newest result's ok; null before any result (stage 2, list only). */
  lastResultOk?: boolean | null;
  /** Stage 4: ask before pushing (false = the hub pushes on its own). */
  askPush?: boolean;
  /** Stage 4: files changed since the task began, with lines added and removed. */
  diff?: { files: number; ins: number; del: number } | null;
  /** Stage 4: a running task's last few steps, one line each (list only). */
  preview?: string[];
  /** 0.15.0: owner/name of a hub-workspace task (its folder is <name>-<random>). */
  repo?: string | null;
  /** The commit the task started from; null until its folder exists. */
  baseSha?: string | null;
}

// ── Code tab (stage 4): tasks, projects, approvals ───────────────────────────
/** A GitHub repo a task can work on in the hub workspace (0.15.0). */
export interface Project { device: string; deviceLabel: string; repo: string; name: string }

/** 503 {error:'no_github_token' | 'no_workspace'} throws ApiError with that body. */
export async function listProjects(): Promise<{ projects: Project[] }> {
  const res = await apiFetch('/api/projects');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  const body = await readJson(res);
  return { projects: Array.isArray(body.projects) ? (body.projects as Project[]) : [] };
}

/** A task with its first message: the hub starts it, so the app can close at once. */
export async function createTask(t: { device: string; repo: string; text: string; askPush: boolean }): Promise<AgentSession> {
  const res = await apiFetch('/sessions', { method: 'POST', body: JSON.stringify(t) });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)).session as AgentSession;
}

export type ApprovalStatus = 'pending' | 'running' | 'done' | 'failed' | 'denied' | 'expired';
export interface Approval {
  id: string; sessionId: string; deviceId: string; repo: string; branch: string; command: string;
  status: ApprovalStatus; output: string | null; createdAt: number;
}

export async function listApprovals(status?: ApprovalStatus): Promise<Approval[]> {
  const res = await apiFetch(`/api/approvals${status ? `?status=${status}` : ''}`);
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  const body = await readJson(res);
  return Array.isArray(body.approvals) ? (body.approvals as Approval[]) : [];
}

/** Allow or deny. Already decided (409) is not an error: the row says what happened. */
export async function decideApproval(id: string, allow: boolean): Promise<Approval> {
  const res = await apiFetch(`/api/approvals/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ allow }) });
  const body = await readJson(res);
  if ((res.ok || res.status === 409) && body.approval) return body.approval as Approval;
  throw new ApiError(res.status, body);
}

export async function createAgentSession(device: string, cwd?: string): Promise<AgentSession> {
  const res = await apiFetch('/sessions', { method: 'POST', body: JSON.stringify({ device, cwd }) });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)).session as AgentSession;
}

export async function listAgentSessions(device: string): Promise<AgentSession[]> {
  const res = await apiFetch(`/sessions?device=${encodeURIComponent(device)}`);
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  const body = await readJson(res);
  return Array.isArray(body.sessions) ? (body.sessions as AgentSession[]) : [];
}

/** Every device's sessions, newest first (the code tab). `stock`: the stock asks instead. */
export async function listAllSessions(kind?: 'stock'): Promise<AgentSession[]> {
  const res = await apiFetch(kind ? `/sessions?kind=${kind}` : '/sessions');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  const body = await readJson(res);
  return Array.isArray(body.sessions) ? (body.sessions as AgentSession[]) : [];
}

/** 지금 하는 일 (0.18.0): one row of GET /api/now. */
export interface NowJob {
  id: string;
  title: string;
  kind: 'home' | 'stock' | 'task' | 'agent';
  deviceId: string;
  deviceName: string | null;
  character: { kind: 'sprout' | 'acorn' | 'cloud' | 'bean'; color: CharacterColor | 'steel' | 'natural' } | null;
  state: 'running' | 'waiting' | 'done';
  since: number;
  ok: boolean | null;
}

/** What runs, what waits for its turn, and what ended in the last 30 minutes. */
export async function getNow(): Promise<NowJob[]> {
  const res = await apiFetch('/api/now');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  const body = await readJson(res);
  return Array.isArray(body.jobs) ? (body.jobs as NowJob[]) : [];
}

/** A device conversation started by its first message (the hub starts the turn). */
export async function startDeviceChat(device: string, text: string): Promise<AgentSession> {
  const res = await apiFetch('/sessions', { method: 'POST', body: JSON.stringify({ device, text }) });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)).session as AgentSession;
}

export interface ChangedFile { path: string; ins: number | null; del: number | null }
/** "바뀐 파일 보기": a task's changed files since its base. 410 = its folder is gone. */
export async function getChangedFiles(id: string): Promise<{ total: number; files: ChangedFile[] }> {
  const res = await apiFetch(`/sessions/${encodeURIComponent(id)}/files`);
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)) as { total: number; files: ChangedFile[] };
}

/** "새 대화" on home: the next home turn starts a fresh conversation (0.16.1). */
export async function freshHome(): Promise<void> {
  const res = await apiFetch('/api/me/fresh', { method: 'POST' });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
}

export async function killAgentSession(id: string): Promise<void> {
  await apiFetch(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ── 나: the assistant's name and color, and the home conversation ─────────────
export type CharacterColor = 'butter' | 'sky' | 'mint' | 'peach' | 'lilac';
export interface MeSettings { name: string; color: CharacterColor; homeSessionId?: string | null }

export async function getMe(): Promise<MeSettings> {
  const res = await apiFetch('/api/me');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)) as unknown as MeSettings;
}

/** 400 (bad_name / bad_color) throws ApiError; the caller restores what was shown. */
export async function updateMe(patch: Partial<MeSettings>): Promise<MeSettings> {
  const res = await apiFetch('/api/me', { method: 'PUT', body: JSON.stringify(patch) });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)) as unknown as MeSettings;
}

/** The home conversation's session (created on first use). 503 = no hub device registered. */
export async function getHomeSession(): Promise<AgentSession> {
  const res = await apiFetch('/api/home', { method: 'POST' });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)).session as AgentSession;
}

// ── Push (stage 1: "task finished / failed") ─────────────────────────────────
/** The hub's VAPID public key, or null when the hub has push turned off. */
export async function getPushKey(): Promise<string | null> {
  const res = await apiFetch('/api/push/key');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  const body = await readJson(res);
  return typeof body.key === 'string' ? body.key : null;
}

export async function savePushSubscription(sub: PushSubscriptionJSON): Promise<void> {
  const res = await apiFetch('/api/push/subscribe', { method: 'POST', body: JSON.stringify(sub) });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
}

// ── Health ──────────────────────────────────────────────────────────────────
export type Health = { ok: boolean; version?: string };

export async function getHealth(): Promise<Health> {
  try {
    const res = await apiFetch('/healthz');
    if (!res.ok) return { ok: false };
    const body = await readJson(res);
    return { ok: Boolean(body.ok), version: typeof body.version === 'string' ? body.version : undefined };
  } catch {
    return { ok: false };
  }
}

// ── Market: the morning briefing (Phase 1b) ─────────────────────────────────

/** ready — a briefing exists for today. pending — 06:30 KST has not passed yet.
    missing — the deadline is behind us and nothing reported. `missing` is the
    hub's own judgement: a runner that never started cannot report itself. */
export type MarketState = 'ready' | 'pending' | 'missing';

/** `triggered: null` means the price could not be fetched — NOT "not triggered".
    The gate goes to real trouble to keep these apart; nothing downstream may
    flatten them back together. */
/** What the position cost you. `pnl_rate` is a RATIO (0.0155 == 1.55%), and it
    is null when the price could not be fetched — unknown, never break-even. */
export interface Position {
  quantity: number;
  avg_cost: number;
  pnl_rate: number | null;
}

/** Where this holding came from: the briefing that first proposed it. Absent on
    anything the bot never surfaced, which is a normal state, not a failure. */
export interface Origin {
  surfaced_date: string | null;
  price_at_surface: number;
  return_since_surface: number | null;
}

export interface WatchlistCheck {
  ticker: string;
  price: number | null;
  rule: string | null;
  action: string | null;
  triggered: boolean | null;
  unresolved_reason?: string | null;
  note?: string | null;
  position?: Position | null;
  origin?: Origin | null;
}

export interface Evidence { claim: string; url: string; published_at: string }

export interface Candidate {
  ticker: string;
  incumbent: string;
  dimension: string;
  period: string;
  growth_gap_pp: number;
  dilution_yoy_pct: number;
  price_at_surface: number;
  thesis: string;
  evidence: Evidence[];
}

/** The 20-trading-day scoreboard. `unresolved` is surfaced deliberately: a hit
    rate that silently omits unpriceable rows is an inflated one. */
export interface Outcomes {
  n: number;
  scored: number;
  positive: number;
  hit_rate_pct: number | null;
  median_pct: number | null;
  best: { ticker: string; return_pct: number } | null;
  worst: { ticker: string; return_pct: number } | null;
  unresolved: number;
}

export interface Briefing {
  run_id: string;
  date: string;
  status: 'ok' | 'degraded' | 'failed';
  dropped: { ticker: string; reason: string }[];
  script_ko: { heading: string; text: string }[];
  watchlist_checks: WatchlistCheck[];
  candidates: Candidate[];
  outcomes?: Outcomes | null;
  failure_reason?: string | null;
  audio?: { path: string } | null;
}

export interface MarketLatest {
  state: MarketState;
  briefing?: Briefing;
  expected_at?: string;
  /** pending / missing: the last briefing the hub has, shown with its age, never as today's. */
  last?: Briefing;
}

/** Prices by date for the trend lines (stage 2). */
export async function getMarketTrend(days = 30): Promise<{ dates: string[]; prices: Record<string, (number | null)[]> }> {
  const res = await apiFetch(`/api/market/trend?days=${days}`);
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await res.json()) as { dates: string[]; prices: Record<string, (number | null)[]> };
}

// ── Stocks on Toss (0.17.0) ─────────────────────────────────────────────────
export interface Money2 { krw: number | null; usd: number | null }
export interface StockHolding {
  symbol: string; name: string | null; quantity: number | null; avgCost: number | null;
  price: Money2; today: { rate: number | null }; total: { rate: number | null };
}
export type StocksOverview =
  | { source: 'toss'; asOf: string; fx: { usdKrw: number | null };
      total: { value: Money2; cost: Money2; pnl: Money2 & { rate: number | null }; today: Money2 & { rate: number | null } };
      holdings: StockHolding[] }
  | { source: 'briefing'; error: string; date: string | null; holdings: StockHolding[] };
export type Period = '1w' | '1m' | '3m' | '1y';
export interface StockChart { points: { t: string; close: number }[]; base: number | null }
export interface StockHit { symbol: string; name: string; held: boolean }
export interface StockDetail {
  symbol: string; name: string | null; market: string | null; price: Money2; today: { usd: number | null; rate: number | null };
  held: { quantity: number | null; avgCost: number | null; value: Money2; pnl: { usd: number | null; rate: number | null } } | null;
  rule: { rule: string | null; action: string | null; origin: string | null } | null;
}
const getJson = async <T,>(path: string): Promise<T> => {
  const res = await apiFetch(path);
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)) as T;
};
export const getStocksOverview = () => getJson<StocksOverview>('/api/stocks/overview');
export const getStockChart = (symbol: string, period: Period) =>
  getJson<StockChart>(`/api/stocks/chart?symbol=${encodeURIComponent(symbol)}&period=${period}`);
export const searchStocks = (q: string) => getJson<StockHit[]>(`/api/stocks/search?q=${encodeURIComponent(q)}`);
export const getStock = (symbol: string) => getJson<StockDetail>(`/api/stocks/${encodeURIComponent(symbol)}`);
/** "AI에게 묻기": `symbol` may be 'find' (find a ticker from a company name). Never busy (0.18.0): a question sent while the workspace is taken waits on the hub. */
export async function askStock(symbol: string, text: string, fresh = false): Promise<AgentSession> {
  const res = await apiFetch(`/api/stocks/${encodeURIComponent(symbol)}/ask`, { method: 'POST', body: JSON.stringify({ text, fresh }) });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)).session as AgentSession;
}

export async function getMarketLatest(): Promise<MarketLatest> {
  const res = await apiFetch('/api/market/latest');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await res.json()) as MarketLatest;
}

// ── QOS verdicts ────────────────────────────────────────────────────────────
export type Verdict = 'supported' | 'wrong_direction' | 'unsupported' | 'not_claim';
export interface QosSummary { subject?: string; relation?: string; object?: string; modality?: string; name?: string; kind?: string }
export interface QosItem { id: string; action: string; subject: string; summary?: QosSummary }
export interface QosInbox { pending: (QosItem & { blind: boolean })[]; audit: QosItem[]; halted: boolean }
export interface QosClaim {
  id: string; subject_id: string; relation: string; object_id: string; direction: string; modality: string;
  said_by: string; quote: string; published_at: string; document_url: string; excerpt: string | null;
  status?: string; verdict?: string; verifier?: string; verifier_verdict?: string;
}
export interface QosShow {
  proposal: { id: string; action: string; state: string; tier: string; proposer: string; decided_by: string | null; reason: string | null; human_verdict: string | null };
  params: Record<string, unknown>; evidence_ids: string[]; blind: boolean; stage: 'decide' | 'audit' | null; claim?: QosClaim;
  names?: Record<string, string>;
}
export type QosDecision = { verdict: Verdict; seconds: number; severe: boolean } | { approve: true } | { approve: false; reason: string };
export type QosDecided = { state?: string; verifier_verdict?: string };
export const qosInbox = () => getJson<QosInbox>('/api/qos/inbox');
export const qosShow = (id: string) => getJson<QosShow>(`/api/qos/proposals/${encodeURIComponent(id)}`);
/** Throws ApiError on non-2xx; the card reads `.status` (409 = already handled). */
export async function qosDecide(id: string, body: QosDecision): Promise<QosDecided> {
  const res = await apiFetch(`/api/qos/proposals/${encodeURIComponent(id)}/decide`, { method: 'POST', body: JSON.stringify(body) });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await readJson(res)) as QosDecided;
}
