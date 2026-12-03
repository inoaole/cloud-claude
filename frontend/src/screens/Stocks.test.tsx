import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getMarketLatest: vi.fn(), getMarketTrend: vi.fn(), getMe: vi.fn(), updateMe: vi.fn() }));
vi.mock('../lib/api', () => api);
import { Stocks } from './Stocks';

// Made-up tickers and numbers (the repo is public).
const pos = (quantity: number, avg_cost: number, pnl_rate: number | null) => ({ quantity, avg_cost, pnl_rate });
const briefing = (date: string, checks: unknown[]) => ({
  run_id: 'r', date, status: 'ok', dropped: [], script_ko: [], candidates: [], watchlist_checks: checks,
});
const CHECKS = [
  { ticker: 'AAA', price: 12, rule: 'r', action: null, triggered: false, position: pos(10, 10, 0.2) },
  { ticker: 'BBB', price: 30, rule: 'r', action: null, triggered: true, position: pos(2, 40, -0.25) },
];
const TREND = { dates: ['2026-12-02', '2026-12-03'], prices: { AAA: [11, 12], BBB: [31, 30] } };

const show = () => render(
  <MemoryRouter initialEntries={['/stocks']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/stocks" element={<Stocks />} />
      <Route path="/stocks/briefing" element={<div>BRIEFING SCREEN</div>} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-03T08:00:00+09:00'));
  api.getMe.mockResolvedValue({ name: '자비스', color: 'butter' });
  api.getMarketLatest.mockResolvedValue({ state: 'ready', briefing: briefing('2026-12-03', CHECKS) });
  api.getMarketTrend.mockResolvedValue(TREND);
});
afterEach(() => vi.useRealTimers());

describe('Stocks', () => {
  it('the total carries a leading ~ and the change pill says ~추정', async () => {
    show();
    expect(await screen.findByText('180')).toBeInTheDocument(); // 12×10 + 30×2
    expect(screen.getByTestId('total')).toHaveTextContent('~$180');
    expect(screen.getByTestId('change')).toHaveTextContent('+$8 (4.7%)~추정'); // 170 → 180
    expect(screen.getByText('수 종가')).toBeInTheDocument();
  });

  it('rows show holdings, average cost, price and change vs average cost', async () => {
    show();
    expect(await screen.findByText('10주 · 평단 $10.00')).toBeInTheDocument();
    expect(screen.getByText('$12.00')).toBeInTheDocument();
    expect(screen.getByText('+20.0%')).toBeInTheDocument();
    expect(screen.getByText('−25.0%')).toBeInTheDocument();
  });

  it('the assistant names what crossed its line', async () => {
    show();
    expect(await screen.findByText('정해둔 선에 닿은 종목이 있어요: BBB.')).toBeInTheDocument();
  });

  it('Review Focus 1: a holding with no price shows — and 못 받음, and the total says 1개 못 받음', async () => {
    api.getMarketLatest.mockResolvedValue({ state: 'ready', briefing: briefing('2026-12-03', [
      CHECKS[0], { ...CHECKS[1], price: null, triggered: null, position: pos(2, 40, null) },
    ]) });
    show();
    expect(await screen.findByText('못 받음')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByTestId('total')).toHaveTextContent('~$120');
    expect(screen.getByText('1개 못 받음')).toBeInTheDocument();
    expect(screen.queryByTestId('change')).not.toBeInTheDocument(); // not every holding priced
  });

  it('Review Focus 1: a missing briefing says so and shows the last known close with its age', async () => {
    api.getMarketLatest.mockResolvedValue({ state: 'missing', last: briefing('2026-12-01', CHECKS) });
    show();
    expect(await screen.findByText('오늘 브리핑이 안 왔어요')).toBeInTheDocument();
    expect(screen.getByText('2일 전 종가')).toBeInTheDocument();
    expect(screen.getByTestId('total')).toHaveTextContent('~$180');
  });

  it('Review Focus 1: before 06:30 with nothing yet, it says when to expect it and shows no 0', async () => {
    api.getMarketLatest.mockResolvedValue({ state: 'pending' });
    show();
    expect(await screen.findByText('06:30에 와요')).toBeInTheDocument();
    expect(screen.queryByText(/\$0/)).not.toBeInTheDocument();
  });

  it('Review Focus 2: one day of trend draws no line but still shows the numbers', async () => {
    api.getMarketTrend.mockResolvedValue({ dates: ['2026-12-03'], prices: { AAA: [12], BBB: [30] } });
    const { container } = show();
    expect(await screen.findByText('180')).toBeInTheDocument();
    expect(container.querySelector('svg[data-trend]')).toBeNull();
  });

  it('오늘 브리핑 opens the briefing screen', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    show();
    await user.click(await screen.findByRole('link', { name: '오늘 브리핑' }));
    expect(screen.getByText('BRIEFING SCREEN')).toBeInTheDocument();
  });
});

describe('Stocks — final review fixes', () => {
  it('C2: a failed briefing today says so and shows the last good one with its age', async () => {
    api.getMarketLatest.mockResolvedValue({ state: 'ready', briefing: { status: 'failed', date: '2026-12-03' }, last: briefing('2026-12-01', CHECKS) });
    show();
    expect(await screen.findByText('오늘 브리핑이 실패했어요')).toBeInTheDocument();
    expect(screen.getByText('2일 전 종가')).toBeInTheDocument();
    expect(screen.getByTestId('total')).toHaveTextContent('~$180');
    expect(screen.queryByText(/^오늘은/)).not.toBeInTheDocument();
  });

  it('C2: a bare failed record with nothing older does not crash the app', async () => {
    api.getMarketLatest.mockResolvedValue({ state: 'ready', briefing: { status: 'failed', date: '2026-12-03' } });
    show();
    expect(await screen.findByText('오늘 브리핑이 실패했어요')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '오늘 브리핑' })).toBeInTheDocument();
  });
});
