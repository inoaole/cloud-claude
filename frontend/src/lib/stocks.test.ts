import { describe, expect, it } from 'vitest';
import { closeLabel, money, pct, remark, signedMoney } from './stocks';
import type { WatchlistCheck } from './api';

// Made-up tickers and numbers. Never real positions (the repo is public).
const chk = (ticker: string, over: Partial<WatchlistCheck> = {}): WatchlistCheck =>
  ({ ticker, price: 10, rule: null, action: null, triggered: false, ...over });

describe('stocks', () => {
  it('money, signedMoney and pct read the way the tab shows them', () => {
    expect(money(16420000, 'krw')).toBe('₩16,420,000');
    expect(money(12430, 'usd')).toBe('$12,430');
    expect(money(126.65, 'usd')).toBe('$126.65');
    expect(signedMoney(-33000, 'krw')).toBe('−₩33,000');
    expect(signedMoney(930, 'usd', 0)).toBe('+$930');
    expect(pct(0.081)).toBe('+8.1%');
    expect(pct(-0.002)).toBe('−0.2%');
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
