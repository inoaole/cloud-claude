import { describe, expect, it } from 'vitest';
import { closeLabel, dayChange, holdings, remark, total, type Holding } from './stocks';
import type { WatchlistCheck } from './api';

// Made-up tickers and numbers. Never real positions (the repo is public).
const h = (ticker: string, quantity: number, price: number | null, avgCost = 10): Holding =>
  ({ ticker, quantity, avgCost, price, changeRate: price == null ? null : price / avgCost - 1 });
const chk = (ticker: string, over: Partial<WatchlistCheck> = {}): WatchlistCheck =>
  ({ ticker, price: 10, rule: null, action: null, triggered: false, ...over });

describe('stocks', () => {
  it('holdings keeps only checks with a position', () => {
    const out = holdings([
      chk('AAA', { price: 12, position: { quantity: 3, avg_cost: 10, pnl_rate: 0.2 } }),
      chk('WATCH'),
    ]);
    expect(out).toEqual([{ ticker: 'AAA', quantity: 3, avgCost: 10, price: 12, changeRate: 0.2 }]);
  });

  it('Review Focus 1: total adds priced holdings only and counts the missing ones', () => {
    expect(total([h('AAA', 10, 5), h('BBB', 2, null)])).toEqual({ value: 50, missing: 1 });
    expect(total([h('BBB', 2, null)])).toEqual({ value: null, missing: 1 });
    expect(total([])).toEqual({ value: null, missing: 0 });
  });

  it('dayChange needs every holding priced on both of the last two days', () => {
    const hs = [h('AAA', 10, 5), h('BBB', 2, 20)];
    const trend = { dates: ['d1', 'd2'], prices: { AAA: [4, 5], BBB: [20, 20] } };
    expect(dayChange(trend, hs)).toEqual({ amount: 10, rate: 10 / 80 });
    expect(dayChange({ ...trend, prices: { AAA: [4, 5], BBB: [null, 20] } }, hs)).toBeNull();
    expect(dayChange({ dates: ['d2'], prices: { AAA: [5], BBB: [20] } }, hs)).toBeNull();
    expect(dayChange(trend, [])).toBeNull();
  });

  it('remark names triggered tickers, admits unknown prices, or says nothing crossed', () => {
    expect(remark([chk('AAA', { triggered: true }), chk('BBB'), chk('CCC', { triggered: true })]))
      .toBe('정해둔 선에 닿은 종목이 있어요: AAA, CCC.');
    expect(remark([chk('AAA', { triggered: null, price: null }), chk('BBB', { triggered: null, price: null })]))
      .toBe('가격을 못 받은 종목이 2개 있어요. 정해둔 선은 확인하지 못했어요.');
    expect(remark([chk('AAA')])).toBe('오늘은 정해둔 선에 닿은 종목이 없어요.');
  });

  it('closeLabel says the previous US session today and the age otherwise', () => {
    expect(closeLabel('2026-12-03', '2026-12-03')).toBe('수 종가'); // Thursday morning → Wednesday close
    expect(closeLabel('2026-12-07', '2026-12-07')).toBe('금 종가'); // Monday morning → Friday close
    expect(closeLabel('2026-12-01', '2026-12-03')).toBe('2일 전 종가');
  });
});

describe('stocks — final review fixes', () => {
  it('I1: a stale briefing never speaks as today', () => {
    expect(remark([chk('AAA')], 1)).toBe('1일 전 브리핑에서는 정해둔 선에 닿은 종목이 없었어요.');
    expect(remark([chk('AAA', { triggered: true })], 2)).toBe('2일 전 브리핑에서 정해둔 선에 닿은 종목: AAA.');
    expect(remark([chk('AAA')], 0)).toBe('오늘은 정해둔 선에 닿은 종목이 없어요.');
  });
});
