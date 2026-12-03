// The stocks tab's answers (0.17.0, issue #42), shaped from Toss reads and the latest briefing.
// Pure over `toss.get` so it tests without the network. Unknown numbers stay null; rates are ratios
// (Toss sends 0.081 for 8.1%, checked live 2026-12-04).
import { num } from './toss.js';

// Daily candles are trading days, about 21 a month (Final review I2).
const PERIODS = { '1w': 5, '1m': 21, '3m': 63, '1y': 252 };
const TICKER = /^[A-Za-z.]{1,6}$/;
const usdKrw = async (toss) => num((await toss.get('/api/v1/exchange-rate', { baseCurrency: 'USD', quoteCurrency: 'KRW' }))?.rate);
// Toss splits account totals by currency: `krw` is the part held in won (Korean stocks), `usd` the
// part in dollars. It is not a conversion: a dollar-only account says krw 0 (live, 2026-12-04). Either
// currency's view is its own part plus the other part at today's rate; without a rate only an account
// held in one currency can be shown in that currency.
const both = (o, fx) => {
  const k = num(o?.krw);
  const u = num(o?.usd);
  if (k == null && u == null) return { krw: null, usd: null };
  return {
    krw: !u ? k ?? 0 : fx != null ? (k ?? 0) + u * fx : null,
    usd: !k ? u ?? 0 : fx != null ? (u ?? 0) + k / fx : null,
  };
};
const krw = (usd, fx) => (usd != null && fx != null ? usd * fx : null);
const holdingsOf = async (toss) => (await toss.get('/api/v1/holdings', {}, { account: true })) ?? {};
const checksOf = (briefing) => (Array.isArray(briefing?.watchlist_checks) ? briefing.watchlist_checks : []);

/** The tab's top half and rows. Toss down → the briefing's holdings, marked as such. */
export async function overview(toss, briefing) {
  let h;
  let fx;
  try {
    [h, fx] = await Promise.all([holdingsOf(toss), usdKrw(toss).catch(() => null)]);
  } catch {
    return {
      source: 'briefing', error: 'toss_unreachable', date: briefing?.date ?? null,
      holdings: checksOf(briefing).filter((c) => c.position).map((c) => ({
        symbol: c.ticker, name: null, quantity: num(c.position.quantity), avgCost: num(c.position.avg_cost),
        price: { usd: num(c.price), krw: null }, today: { rate: null }, total: { rate: num(c.position.pnl_rate) },
      })),
    };
  }
  return {
    source: 'toss', asOf: new Date().toISOString(), fx: { usdKrw: fx },
    total: {
      value: both(h.marketValue?.amount, fx),
      cost: both(h.totalPurchaseAmount, fx),
      pnl: { ...both(h.profitLoss?.amount, fx), rate: num(h.profitLoss?.rate) },
      today: { ...both(h.dailyProfitLoss?.amount, fx), rate: num(h.dailyProfitLoss?.rate) },
    },
    holdings: (h.items ?? []).map((it) => ({
      symbol: it.symbol, name: it.name ?? null, quantity: num(it.quantity), avgCost: num(it.averagePurchasePrice),
      price: { usd: num(it.lastPrice), krw: krw(num(it.lastPrice), fx) },
      today: { rate: num(it.dailyProfitLoss?.rate) }, total: { rate: num(it.profitLoss?.rate) },
    })),
  };
}

// Toss gives at most 200 candles per call (checked live: 252 → 400); older ones come with `before`.
const PAGE = 200;
const dailyCloses = async (toss, sym, count) => {
  const rows = [];
  let before = null;
  while (rows.length < count) {
    const params = { symbol: sym, interval: '1d', count: String(Math.min(PAGE, count - rows.length)), ...(before ? { before } : {}) };
    const r = await toss.get('/api/v1/candles', params);
    const page = r?.candles ?? [];
    rows.push(...page);
    if (page.length === 0 || !r?.nextBefore || rows.length >= count) break;
    before = r.nextBefore;
  }
  return rows.map((c) => ({ t: String(c.timestamp).slice(0, 10), close: num(c.closePrice) }))
    .filter((p) => p.close != null).reverse(); // Toss sends newest first
};

/** One symbol's daily closes, or the portfolio: Σ close × today's quantity on days every holding traded. */
export async function chart(toss, { symbol: sym, period }) {
  const count = PERIODS[period];
  if (!count) throw new Error('bad_period');
  const h = await holdingsOf(toss);
  const items = h.items ?? [];
  if (sym !== 'portfolio') {
    const held = items.find((it) => it.symbol === sym);
    return { points: await dailyCloses(toss, sym, count), base: held ? num(held.averagePurchasePrice) : null };
  }
  const series = await Promise.all(items.map(async (it) => ({ q: num(it.quantity) ?? 0, closes: new Map((await dailyCloses(toss, it.symbol, count)).map((p) => [p.t, p.close])) })));
  const days = series.length ? [...series[0].closes.keys()].filter((d) => series.every((s) => s.closes.has(d))) : [];
  return {
    points: days.sort().map((t) => ({ t, close: series.reduce((sum, s) => sum + s.closes.get(t) * s.q, 0) })),
    base: num(h.totalPurchaseAmount?.usd),
  };
}

/** Toss has no name search: an exact ticker, or the names of held and watched symbols. */
export async function search(toss, briefing, q) {
  const query = String(q ?? '').trim();
  if (!query) return [];
  const h = await holdingsOf(toss).catch(() => ({}));
  const held = new Set((h.items ?? []).map((it) => it.symbol));
  const known = [...new Set([...held, ...checksOf(briefing).map((c) => c.ticker).filter(Boolean)])];
  const exact = TICKER.test(query) ? query.toUpperCase() : null;
  const symbols = [...new Set([...(exact ? [exact] : []), ...known])];
  const master = symbols.length ? (await toss.get('/api/v1/stocks', { symbols: symbols.join(',') })) ?? [] : [];
  const lower = query.toLowerCase();
  return master
    .filter((s) => s.symbol === exact || [s.name, s.englishName, s.symbol].some((n) => String(n ?? '').toLowerCase().includes(lower)))
    .filter((s) => s.symbol === exact || known.includes(s.symbol))
    .slice(0, 10)
    .map((s) => ({ symbol: s.symbol, name: s.name ?? s.englishName ?? s.symbol, held: held.has(s.symbol) }));
}

/** The stock screen: quote, today against the previous close, my holding, the briefing's rule. */
export async function symbol(toss, briefing, raw) {
  const sym = String(raw).toUpperCase();
  const [master, prices, closes, h, fx] = await Promise.all([
    toss.get('/api/v1/stocks', { symbols: sym }),
    toss.get('/api/v1/prices', { symbols: sym }),
    dailyCloses(toss, sym, 2),
    holdingsOf(toss).catch(() => ({})),
    usdKrw(toss).catch(() => null),
  ]);
  const info = (master ?? [])[0] ?? {};
  const last = num((prices ?? []).find((p) => p.symbol === sym)?.lastPrice);
  const prev = closes.length > 1 ? closes.at(-2).close : null;
  const it = (h.items ?? []).find((x) => x.symbol === sym);
  const check = checksOf(briefing).find((c) => c.ticker === sym);
  return {
    symbol: sym, name: info.name ?? null, market: info.market ?? null,
    price: { usd: last, krw: krw(last, fx) },
    today: last != null && prev ? { usd: last - prev, rate: (last - prev) / prev } : { usd: null, rate: null },
    held: it ? {
      quantity: num(it.quantity), avgCost: num(it.averagePurchasePrice),
      value: { usd: num(it.marketValue?.amount), krw: krw(num(it.marketValue?.amount), fx) },
      pnl: { usd: num(it.profitLoss?.amount), rate: num(it.profitLoss?.rate) },
    } : null,
    rule: check && (check.rule || check.action || check.origin) ? { rule: check.rule ?? null, action: check.action ?? null, origin: check.origin ?? null } : null,
  };
}
