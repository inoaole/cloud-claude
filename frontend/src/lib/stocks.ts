// Pure arithmetic for the stocks screen. Everything comes from the morning briefing's
// watchlist_checks and the hub's price trend; nothing is guessed. Unknown stays unknown.
import type { WatchlistCheck } from './api';

export type Cur = 'krw' | 'usd';

/** ₩16,420,000 · $12,430 · $126.65. Dollars keep cents under $1,000 unless `digits` says (totals pass 0). */
export function money(v: number, cur: Cur, digits?: number): string {
  if (cur === 'krw') return `₩${Math.round(Math.abs(v)).toLocaleString('en-US')}`;
  digits ??= Math.abs(v) >= 1000 ? 0 : 2;
  return `$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
const sign = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '');
/** +₩1,230,000 · −$25 */
export const signedMoney = (v: number, cur: Cur, digits?: number) => `${sign(v)}${money(v, cur, digits)}`;
/** +8.1% · −0.2% (rates are ratios) */
export const pct = (r: number) => `${sign(r)}${Math.abs(r * 100).toFixed(1)}%`;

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
