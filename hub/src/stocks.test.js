import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overview, chart, search, symbol } from './stocks.js';

// Recorded Toss shapes (2026-12-04 probe) with invented values. Rates are ratios.
const HOLDINGS = {
  totalPurchaseAmount: { krw: '15190000', usd: '11500' },
  marketValue: { amount: { krw: '16420000', usd: '12430' }, amountAfterCost: { krw: '16400000', usd: '12415' } },
  profitLoss: { amount: { krw: '1230000', usd: '930' }, amountAfterCost: { krw: '1210000', usd: '915' }, rate: '0.081', rateAfterCost: '0.08' },
  dailyProfitLoss: { amount: { krw: '-33000', usd: '-25' }, rate: '-0.002' },
  items: [
    { symbol: 'NVDA', name: '엔비디아', marketCountry: 'US', currency: 'USD', quantity: '12', lastPrice: '126.65', averagePurchasePrice: '122.40',
      marketValue: { purchaseAmount: '1468.8', amount: '1519.8', amountAfterCost: '1518' }, profitLoss: { amount: '51', amountAfterCost: '49', rate: '0.036', rateAfterCost: '0.034' },
      dailyProfitLoss: { amount: '-48.6', rate: '-0.031' }, cost: { commission: '0', tax: {} } },
    { symbol: 'PLTR', name: '팔란티어', marketCountry: 'US', currency: 'USD', quantity: '40', lastPrice: '41.5', averagePurchasePrice: '35.36',
      marketValue: { purchaseAmount: '1414.4', amount: '1660', amountAfterCost: '1659' }, profitLoss: { amount: '245.6', amountAfterCost: '244', rate: '0.173', rateAfterCost: '0.172' },
      dailyProfitLoss: { amount: '19.7', rate: '0.012' }, cost: { commission: '0', tax: {} } },
  ],
};
const candles = (closes) => ({ candles: closes.map(([d, c]) => ({ timestamp: `${d}T00:00:00.000+09:00`, openPrice: String(c), highPrice: String(c), lowPrice: String(c), closePrice: String(c), volume: '1', currency: 'USD' })).reverse(), nextBefore: '' });
const STOCKS = { NVDA: { symbol: 'NVDA', name: '엔비디아', englishName: 'NVIDIA Corp', market: 'NASDAQ', currency: 'USD' },
  AMD: { symbol: 'AMD', name: 'AMD', englishName: 'Advanced Micro Devices', market: 'NASDAQ', currency: 'USD' },
  TSLA: { symbol: 'TSLA', name: '테슬라', englishName: 'Tesla Inc', market: 'NASDAQ', currency: 'USD' } };

function fakeToss({ down = false, candleMap = {} } = {}) {
  const calls = [];
  return {
    calls,
    async get(path, params = {}) {
      calls.push([path, params]);
      if (down) throw new Error('toss_http_503:');
      if (path === '/api/v1/holdings') return HOLDINGS;
      if (path === '/api/v1/exchange-rate') return { baseCurrency: 'USD', quoteCurrency: 'KRW', rate: '1321' };
      if (path === '/api/v1/prices') return params.symbols.split(',').map((s) => ({ symbol: s, lastPrice: s === 'AMD' ? '160' : '126.65', currency: 'USD', timestamp: 'x' }));
      if (path === '/api/v1/candles') return candleMap[params.symbol] ?? candles([['2026-12-02', 130.7], ['2026-12-03', 126.65]]);
      if (path === '/api/v1/stocks') return params.symbols.split(',').map((s) => STOCKS[s]).filter(Boolean);
      throw new Error(`unexpected ${path}`);
    },
  };
}
const BRIEFING = { date: '2026-12-03', watchlist_checks: [
  { ticker: 'NVDA', rule: '$119 아래', action: '절반 정리', origin: '8월 AI 반도체', price: 126, triggered: false, position: { quantity: 12, avg_cost: 122.4, pnl_rate: 0.03 } },
  { ticker: 'AMD', rule: null, action: null, origin: null, price: 160, triggered: false },
] };

test('overview: the account in both currencies, its parts added at the rate', async () => {
  const o = await overview(fakeToss(), BRIEFING);
  assert.equal(o.source, 'toss');
  assert.equal(o.fx.usdKrw, 1321);
  // The fixture holds both a won part and a dollar part: each view adds the other part at the rate.
  assert.deepEqual(o.total.value, { krw: 16420000 + 12430 * 1321, usd: 12430 + 16420000 / 1321 });
  assert.deepEqual(o.total.pnl, { krw: 1230000 + 930 * 1321, usd: 930 + 1230000 / 1321, rate: 0.081 });
  assert.equal(o.total.today.rate, -0.002);
  const nv = o.holdings[0];
  assert.deepEqual([nv.symbol, nv.name, nv.quantity, nv.avgCost], ['NVDA', '엔비디아', 12, 122.4]);
  assert.equal(nv.price.usd, 126.65);
  assert.equal(Math.round(nv.price.krw), Math.round(126.65 * 1321));
  assert.deepEqual([nv.today.rate, nv.total.rate], [-0.031, 0.036]);
});

test('overview: Toss unreachable falls back to the briefing holdings, with its date', async () => {
  const o = await overview(fakeToss({ down: true }), BRIEFING);
  assert.equal(o.source, 'briefing');
  assert.equal(o.date, '2026-12-03');
  assert.equal(o.error, 'toss_unreachable');
  assert.deepEqual(o.holdings.map((h) => [h.symbol, h.quantity, h.total.rate]), [['NVDA', 12, 0.03]]);
});

test('overview: a missing Toss field is null, not a guess', async () => {
  const toss = fakeToss();
  const get = toss.get;
  toss.get = async (p, q) => (p === '/api/v1/exchange-rate' ? {} : get(p, q));
  const o = await overview(toss, null);
  assert.equal(o.fx.usdKrw, null);
  assert.equal(o.holdings[0].price.krw, null);
});

test('chart: a period asks for that many daily candles, oldest first, with the average cost as base', async () => {
  const toss = fakeToss();
  const c = await chart(toss, { symbol: 'NVDA', period: '1m' });
  // Daily candles are trading days: 1달 ≈ 21 (Final review I2).
  assert.deepEqual(toss.calls.find(([p]) => p === '/api/v1/candles')[1], { symbol: 'NVDA', interval: '1d', count: '21' });
  assert.deepEqual(c.points.map((p) => p.close), [130.7, 126.65]);
  assert.equal(c.base, 122.4);
  assert.equal((await chart(fakeToss(), { symbol: 'AMD', period: '1w' })).base, null);
  await assert.rejects(chart(fakeToss(), { symbol: 'NVDA', period: '5y' }), /bad_period/);
});

test('chart: the portfolio sums close × current quantity, only on days every holding traded', async () => {
  const candleMap = {
    NVDA: candles([['2026-12-01', 100], ['2026-12-02', 110], ['2026-12-03', 120]]),
    PLTR: candles([['2026-12-02', 40], ['2026-12-03', 41]]),
  };
  const c = await chart(fakeToss({ candleMap }), { symbol: 'portfolio', period: '1w' });
  assert.deepEqual(c.points.map((p) => [p.t, p.close]), [['2026-12-02', 110 * 12 + 40 * 40], ['2026-12-03', 120 * 12 + 41 * 40]]);
  assert.equal(c.base, 11500);
});

test('search: an exact ticker, a held or watched name, or nothing', async () => {
  assert.deepEqual((await search(fakeToss(), BRIEFING, 'tsla')).map((r) => [r.symbol, r.held]), [['TSLA', false]]);
  assert.deepEqual((await search(fakeToss(), BRIEFING, '엔비')).map((r) => [r.symbol, r.name, r.held]), [['NVDA', '엔비디아', true]]);
  assert.deepEqual((await search(fakeToss(), BRIEFING, 'micro')).map((r) => r.symbol), ['AMD']);
  assert.deepEqual(await search(fakeToss(), BRIEFING, '없는회사'), []);
  assert.deepEqual(await search(fakeToss(), BRIEFING, '  '), []);
});

test('symbol: price, today against the previous close, what I hold, and the briefing rule', async () => {
  const s = await symbol(fakeToss(), BRIEFING, 'nvda');
  assert.deepEqual([s.symbol, s.name, s.market], ['NVDA', '엔비디아', 'NASDAQ']);
  assert.equal(s.price.usd, 126.65);
  assert.equal(Math.round(s.today.usd * 100) / 100, -4.05);
  assert.equal(Math.round(s.today.rate * 1000) / 1000, -0.031);
  assert.deepEqual([s.held.quantity, s.held.value.usd, s.held.pnl.rate], [12, 1519.8, 0.036]);
  assert.deepEqual(s.rule, { rule: '$119 아래', action: '절반 정리', origin: '8월 AI 반도체' });
  const amd = await symbol(fakeToss(), BRIEFING, 'AMD');
  assert.equal(amd.held, null);
  assert.equal(amd.rule, null);
});

test('Final: a year is 252 trading days, fetched as 200 then the rest before the oldest', async () => {
  const calls = [];
  const day = (i) => new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
  const toss = {
    async get(path, params = {}) {
      if (path === '/api/v1/holdings') return HOLDINGS;
      calls.push(params);
      const n = Number(params.count);
      const end = params.before ? 52 : 252; // newest first, like Toss
      const rows = Array.from({ length: n }, (_, k) => ({ timestamp: `${day(end - 1 - k)}T00:00:00.000+09:00`, closePrice: String(end - k) }));
      return { candles: rows, nextBefore: params.before ? '' : `${day(52)}T00:00:00.000+09:00` };
    },
  };
  const c = await chart(toss, { symbol: 'NVDA', period: '1y' });
  assert.deepEqual(calls.map((p) => [p.count, p.before ?? null]), [['200', null], ['52', '2026-02-22T00:00:00.000+09:00']]);
  assert.equal(c.points.length, 252);
  assert.ok(c.points[0].t < c.points.at(-1).t); // oldest first, no overlap
  assert.equal(new Set(c.points.map((p) => p.t)).size, 252);
});

test('Fix: Toss totals are split by currency (a dollar-only account has krw 0); 원 = krw part + usd part × rate', async () => {
  const toss = fakeToss();
  const get = toss.get;
  const usdOnly = {
    ...HOLDINGS,
    totalPurchaseAmount: { krw: '0', usd: '11500' },
    marketValue: { amount: { krw: '0', usd: '12430' }, amountAfterCost: { krw: '0', usd: '12415' } },
    profitLoss: { amount: { krw: '0', usd: '930' }, amountAfterCost: { krw: '0', usd: '915' }, rate: '0.081', rateAfterCost: '0.08' },
    dailyProfitLoss: { amount: { krw: '0', usd: '-25' }, rate: '-0.002' },
  };
  toss.get = async (p, q) => (p === '/api/v1/holdings' ? usdOnly : get(p, q));
  const o = await overview(toss, null);
  assert.deepEqual(o.total.value, { krw: 12430 * 1321, usd: 12430 });
  assert.deepEqual(o.total.cost, { krw: 11500 * 1321, usd: 11500 });
  assert.deepEqual(o.total.pnl, { krw: 930 * 1321, usd: 930, rate: 0.081 });
  assert.deepEqual(o.total.today, { krw: -25 * 1321, usd: -25, rate: -0.002 });
});

test('Fix: both parts add up in either currency; without a rate each stays its own part', async () => {
  const toss = fakeToss();
  const get = toss.get;
  const mixed = { ...HOLDINGS, marketValue: { amount: { krw: '1321000', usd: '1000' } } };
  toss.get = async (p, q) => (p === '/api/v1/holdings' ? mixed : get(p, q));
  assert.deepEqual((await overview(toss, null)).total.value, { krw: 1321000 + 1000 * 1321, usd: 1000 + 1000 });
  toss.get = async (p, q) => (p === '/api/v1/holdings' ? mixed : p === '/api/v1/exchange-rate' ? {} : get(p, q));
  assert.deepEqual((await overview(toss, null)).total.value, { krw: null, usd: null });
});
