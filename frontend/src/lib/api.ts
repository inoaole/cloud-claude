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

export async function killAgentSession(id: string): Promise<void> {
  await apiFetch(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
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

// ── Today: day rollup + reflection note (Sprint 6) ──────────────────────────
export interface RollupCommit { sha: string; subject: string; authorTs: number }
export interface RollupRepo { repoId: string; commits: RollupCommit[] }
export interface RollupPulseDevice { deviceId: string; beats: number; first: number; last: number }
export interface RollupSession {
  tool: 'claude' | 'codex' | 'tmux' | 'agy';
  cwd: string | null;
  started: number;
  ended: number;
  durationMs: number;
  deviceId: string;
}
export type RollupStatus = 'normal' | 'quiet' | 'offline';
export interface Rollup {
  date: string;
  tz: string;
  status: RollupStatus;
  sensorDegraded: boolean;
  commitCount: number;
  commits: RollupRepo[];
  sessions: RollupSession[];
  pulse: { devices: RollupPulseDevice[]; beats: number; first: number | null; last: number | null };
  note: { date: string; text: string } | null;
}

export async function getRollup(date: string, tz: string): Promise<Rollup> {
  const res = await apiFetch(`/rollup?date=${encodeURIComponent(date)}&tz=${encodeURIComponent(tz)}`);
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await res.json()) as Rollup;
}

export async function saveNote(date: string, tz: string, text: string): Promise<void> {
  const res = await apiFetch('/note', { method: 'POST', body: JSON.stringify({ date, tz, text }) });
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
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
}

export async function getMarketLatest(): Promise<MarketLatest> {
  const res = await apiFetch('/api/market/latest');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await res.json()) as MarketLatest;
}

// ── Projects (2026-10-07) ───────────────────────────────────────────────────

/** Every source says which of the three it is. `error` and `unconfigured` must never
    render alike, and neither may look like "nothing happened". */
export type SourceState = 'ok' | 'error' | 'unconfigured';
export type JudgeStatus = 'pass' | 'fail' | 'hold' | 'exempt';
export interface TeamSummary { onTrack: number; judged: number }
export interface ProjectPr { label: string; title: string; url: string; state: 'open' | 'closed' | 'merged' }
export interface Person {
  name: string;
  github: string | null;
  mode: 'plan' | 'dev' | 'exempt';
  /** null = never judged. Not the same as false. */
  onTrack: boolean | null;
  history: { week: string; status: JudgeStatus; reason: string }[];
  /** null = could not check (GitHub error/unconfigured). [] = genuinely no PRs. */
  prs: ProjectPr[] | null;
}
export interface DiscordMessage { id: string; author: string; content: string; ts: string; attachments: number }
export interface DiscordChannel { id: string; name: string; state: SourceState; messages: DiscordMessage[] }
export type HealthLevel = 'on' | 'risk' | 'off' | 'unknown';
export type FeatureStatus = 'done' | 'pr' | 'todo' | 'unlinked' | null;
export interface ProjectHealth { level: HealthLevel; why: string }
export interface PlanFeature { name: string; owner: string; status: FeatureStatus; pr: string | null }
export interface Phase { name: string; start: string; end: string; rest?: boolean }
export interface Milestone { id: string; due: string; done: boolean }
export type PlanData =
  | { state: 'ok'; today: string; phases: Phase[]; milestones: Milestone[];
      current: { id: string; due: string; goal: string; daysLeft: number; features: PlanFeature[] } | null }
  | { state: 'error' | 'unconfigured' };
export type Verdict = 'ok' | 'check' | 'suspect';
export interface ReviewSignal { kind: 'plan' | 'chunk' | 'reason' | 'contract' | 'smell' | 'tests'; ok: boolean; detail: string }
export interface PrReview { key: string; label: string; author: string; title: string; url: string; verdict: Verdict; signals: ReviewSignal[]; question: string }
export interface TldrDay { day: string; count: number; items: { kind: '결정' | '막힘' | '질문' | '공지'; text: string }[] }
export type Brief =
  | { state: 'ok'; generatedAt: string; tldr: TldrDay[]; reviews: PrReview[]; pending: { label: string; author: string; url: string }[] }
  | { state: 'error' | 'unconfigured'; generatedAt?: string | null };
export type ProjectException =
  | { kind: 'stalled' | 'failed'; who: string; text: string }
  | { kind: 'review'; label: string; verdict: Verdict; url: string; question: string; text: string };

export interface ProjectDetailData {
  id: string;
  name: string;
  weekStart: string;
  team: { state: SourceState; summary: TeamSummary | null; people: Person[] };
  ledger: { state: SourceState };
  github: { state: SourceState };
  discord: { state: SourceState; channels: DiscordChannel[] };
  plan: PlanData;
  health: ProjectHealth;
  exceptions: ProjectException[];
  brief: Brief;
}
export interface ProjectListItem {
  id: string; name: string; state: SourceState; summary: TeamSummary | null; lastMessageAt: string | null;
  health: ProjectHealth; currentId: string | null; daysLeft: number | null; exceptionCount: number;
}

export async function getProjects(): Promise<ProjectListItem[]> {
  const res = await apiFetch('/api/projects');
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await res.json()) as ProjectListItem[];
}

export async function getProject(id: string): Promise<ProjectDetailData> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(id)}`);
  if (!res.ok) throw new ApiError(res.status, await readJson(res));
  return (await res.json()) as ProjectDetailData;
}
