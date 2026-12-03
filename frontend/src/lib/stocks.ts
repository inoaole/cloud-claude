// Pure arithmetic for the stocks screen. Everything comes from the morning briefing's
// watchlist_checks and the hub's price trend; nothing is guessed. Unknown stays unknown.
import type { WatchlistCheck } from './api';

export interface Holding {
  ticker: string;
  quantity: number;
  avgCost: number;
  price: number | null;
  /** vs. average cost, as a ratio (0.2 = +20%). null when the price is unknown. */
  changeRate: number | null;
}

export interface Trend { dates: string[]; prices: Record<string, (number | null)[]> }

export function holdings(checks: WatchlistCheck[] | undefined): Holding[] {
  return (checks ?? []).filter((c) => c.position).map((c) => ({
    ticker: c.ticker,
    quantity: c.position!.quantity,
    avgCost: c.position!.avg_cost,
    price: c.price,
    changeRate: c.position!.pnl_rate,
  }));
}

/** Sum of price × quantity over priced holdings. value is null when none is priced. */
export function total(hs: Holding[]): { value: number | null; missing: number } {
  const priced = hs.filter((h) => h.price != null);
  return {
    value: priced.length ? priced.reduce((s, h) => s + h.price! * h.quantity, 0) : null,
    missing: hs.length - priced.length,
  };
}

/** Change between the last two trend days, only when every holding is priced on both. */
export function dayChange(trend: Trend, hs: Holding[]): { amount: number; rate: number } | null {
  const n = trend.dates.length;
  if (n < 2 || hs.length === 0) return null;
  let prev = 0;
  let last = 0;
  for (const h of hs) {
    const p = trend.prices[h.ticker];
    const a = p?.[n - 2];
    const b = p?.[n - 1];
    if (a == null || b == null) return null;
    prev += a * h.quantity;
    last += b * h.quantity;
  }
  return prev > 0 ? { amount: last - prev, rate: (last - prev) / prev } : null;
}

/** Per-day portfolio value for the hero line: null on a day any holding is unpriced. */
export function totalsByDay(trend: Trend, hs: Holding[]): (number | null)[] {
  return trend.dates.map((_, i) => {
    if (hs.length === 0) return null;
    let sum = 0;
    for (const h of hs) {
      const p = trend.prices[h.ticker]?.[i];
      if (p == null) return null;
      sum += p * h.quantity;
    }
    return sum;
  });
}

/** The assistant's fixed remark under the total (stage 2: code-made, no model). */
export function remark(checks: WatchlistCheck[] | undefined, staleDays = 0): string {
  const list = checks ?? [];
  const hit = list.filter((c) => c.triggered === true).map((c) => c.ticker);
  const unknown = list.filter((c) => c.triggered === null).length;
  if (staleDays > 0) {
    // An old briefing never speaks as today's.
    const when = `${staleDays}일 전 브리핑`;
    if (hit.length) return `${when}에서 정해둔 선에 닿은 종목: ${hit.join(', ')}.`;
    if (unknown) return `${when}에서는 가격을 못 받은 종목이 ${unknown}개 있었어요.`;
    return `${when}에서는 정해둔 선에 닿은 종목이 없었어요.`;
  }
  if (hit.length) return `정해둔 선에 닿은 종목이 있어요: ${hit.join(', ')}.`;
  if (unknown) return `가격을 못 받은 종목이 ${unknown}개 있어요. 정해둔 선은 확인하지 못했어요.`;
  return '오늘은 정해둔 선에 닿은 종목이 없어요.';
}

/** Whole days between two YYYY-MM-DD dates (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b) - utc(a)) / 86_400_000);
}

const DAY = ['일', '월', '화', '수', '목', '금', '토'];
const utc = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));

/** A briefing dated D (Korean morning) reports the US close of the business day before D.
    Today's reads "수 종가"; an older one says its age. ponytail: US holidays not skipped. */
export function closeLabel(briefingDate: string, today: string): string {
  const age = Math.round((utc(today) - utc(briefingDate)) / 86_400_000);
  if (age > 0) return `${age}일 전 종가`;
  const dow = new Date(utc(briefingDate)).getUTCDay();
  const back = dow === 1 ? 3 : dow === 0 ? 2 : 1;
  return `${DAY[new Date(utc(briefingDate) - back * 86_400_000).getUTCDay()]} 종가`;
}
