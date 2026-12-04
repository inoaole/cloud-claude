// The morning message (stage 3): once a day, code collects what changed overnight. If something did,
// one `agy` call (tools off) writes the first words of the day into the home chat, and one push goes
// out. On a quiet morning nothing runs and nothing is sent. When the quota is low or agy fails, the
// same facts go out as a fixed sentence instead.
import { buildRollup, todayInTz } from './rollup.js';
import { latestFor } from './market.js';
import { latestBriefing, lastBriefing } from './db.js';

const FROM_HOUR = 6; // never before this, in the hub's tz
const TICK_HOUR = 9; // without a briefing, the timer sends it from this hour

export const MORNING_PROMPT = (name) => `너는 "${name}", 개인 비서다. 아래 JSON은 코드가 모은 오늘 아침의 사실이다. `
  + '이것만 근거로 해요체 두세 문장의 첫 인사를 써라. 없는 사실은 지어내지 말고, 못 받은 것은 못 받았다고 써라. 이모지 금지.';

const hourIn = (ms, tz) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms)));

/** The facts, all from code. `devices` are probeAll rows. */
export function gatherMorning({ db, store, homeSessionId, devices, tz, now, since }) {
  const tasks = store.list()
    .filter((s) => s.id !== homeSessionId && s.status !== 'running' && (s.turnStartedAt ?? 0) > since && s.lastResultOk != null)
    .map((s) => ({ title: s.title, ok: s.lastResultOk }));
  const l = latestFor((d) => latestBriefing(db, d), now, () => lastBriefing(db));
  // Today's run can be in and failed: that is not "ready", and must not read as a calm market.
  const state = l.state === 'ready' && l.briefing?.status === 'failed' ? 'failed' : l.state;
  const checks = state === 'ready' && Array.isArray(l.briefing?.watchlist_checks) ? l.briefing.watchlist_checks : [];
  const y = buildRollup(db, { date: todayInTz(now - 864e5, tz), tz, now });
  return {
    date: todayInTz(now, tz),
    tasks,
    stocks: { state, triggered: checks.filter((c) => c?.triggered === true).map((c) => c.ticker) },
    yesterday: { commitCount: y.commitCount, sessions: y.sessions.length },
    offline: devices.filter((d) => d.status === 'offline').map((d) => d.label || d.id),
  };
}

/** Worth a message? An asleep laptop or a late briefing alone is not news worth a push. */
export function changed(f) {
  return f.tasks.length > 0 || f.stocks.triggered.length > 0 || f.yesterday.commitCount > 0 || f.stocks.state === 'ready';
}

export function morningText(f) {
  const parts = ['좋은 아침이에요.'];
  if (f.tasks.length) {
    const failed = f.tasks.filter((t) => !t.ok).length;
    parts.push(`어제부터 작업 ${f.tasks.length}개가 끝났어요${failed ? ` (실패 ${failed}개)` : ''}.`);
  }
  if (f.yesterday.commitCount) parts.push(`어제 커밋 ${f.yesterday.commitCount}개를 남겼어요.`);
  if (f.stocks.triggered.length) parts.push(`손절 규칙에 닿은 종목이 있어요: ${f.stocks.triggered.join(', ')}.`);
  else if (f.stocks.state === 'ready') parts.push('오늘 주식 브리핑이 왔어요. 손절 규칙에 닿은 종목은 없어요.');
  if (f.stocks.state === 'failed') parts.push('오늘 주식 브리핑이 실패했어요.');
  else if (f.stocks.state !== 'ready') parts.push('오늘 주식 브리핑은 아직 못 받았어요.');
  if (f.offline.length) parts.push(`${f.offline.join(', ')}에 연결이 안 돼요.`);
  return parts.join(' ');
}

/** maybeRun('tick') from a timer, maybeRun('briefing') when today's stock briefing arrives. */
export function createMorning({ settings, gather, runGemini, usage, post, push, homeBusy, name, tz, now, onIdle = () => {} }) {
  let inFlight = false;
  return {
    /** True while the morning run is going: the home chat waits (one agy at a time on the hub). */
    running: () => inFlight,
    async maybeRun(reason) {
      const t = now();
      const today = todayInTz(t, tz);
      const hour = hourIn(t, tz);
      if (settings.get('morningDate') === today || hour < FROM_HOUR) return;
      if (reason === 'tick' && hour < TICK_HOUR) return;
      if (homeBusy()) return; // one agy at a time on the hub; the next tick tries again
      settings.set('morningDate', today); // before any await: a crash or a second caller cannot send twice
      inFlight = true;
      // onIdle once it no longer runs: a home message sent meanwhile can start (0.18.0).
      try { await this.send(t); } finally { inFlight = false; try { onIdle(); } catch { /* best effort */ } }
    },
    async send(t) {
      const facts = await gather();
      settings.set('morningAt', t);
      if (!changed(facts)) return;
      let text = null;
      const left = await usage().catch(() => null);
      if (left != null && left >= 0.1) {
        try { text = String(await runGemini(MORNING_PROMPT(name()), JSON.stringify(facts))).trim() || null; } catch { text = null; }
      }
      text ??= morningText(facts);
      post({ type: 'morning', text, at: now() });
      push({ title: name(), body: text.slice(0, 80), url: '/', sessionId: 'morning' });
    },
  };
}
