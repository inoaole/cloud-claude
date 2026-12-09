import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getStocksOverview: vi.fn(), getStockChart: vi.fn(), searchStocks: vi.fn(), getMarketLatest: vi.fn(), getMe: vi.fn(), updateMe: vi.fn(), qosInbox: vi.fn(),
}));
vi.mock('../lib/api', () => api);
import { Stocks } from './Stocks';

// Invented numbers (the repo is public).
const OVERVIEW = {
  source: 'toss', asOf: '2026-12-04T00:10:00Z', fx: { usdKrw: 1321 },
  total: {
    value: { krw: 16420000, usd: 12430 }, cost: { krw: 15190000, usd: 11500 },
    pnl: { krw: 1230000, usd: 930, rate: 0.081 }, today: { krw: -33000, usd: -25, rate: -0.002 },
  },
  holdings: [{ symbol: 'NVDA', name: '엔비디아', quantity: 12, avgCost: 122.4, price: { usd: 126.65, krw: 167305 }, today: { rate: -0.031 }, total: { rate: 0.036 } }],
};
const Where = () => <div>AT {useLocation().pathname}{useLocation().search}</div>;
const show = () => render(
  <MemoryRouter initialEntries={['/stocks']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes><Route path="/stocks" element={<Stocks />} /><Route path="*" element={<Where />} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  localStorage.clear();
  for (const f of Object.values(api)) f.mockReset();
  api.getStocksOverview.mockResolvedValue(OVERVIEW);
  api.getStockChart.mockResolvedValue({ points: [{ t: '2026-12-02', close: 12000 }, { t: '2026-12-03', close: 12430 }], base: 11500 });
  api.searchStocks.mockResolvedValue([]);
  api.getMarketLatest.mockResolvedValue({ state: 'ready', briefing: { date: '2026-12-04', status: 'ok', watchlist_checks: [] } });
  api.getMe.mockResolvedValue({ name: '자비스', color: 'butter' });
  api.qosInbox.mockResolvedValue({ pending: [], audit: [] });
});
afterEach(() => vi.useRealTimers());

describe('Stocks', () => {
  it('shows 판정 대기 with pending plus audit and links to the list', async () => {
    api.qosInbox.mockResolvedValue({ pending: [{}, {}], audit: [{}] });
    show();
    expect(await screen.findByRole('link', { name: /판정 대기 3건/ })).toHaveAttribute('href', '/stocks/verdicts');
  });

  it('hides the verdict row while search results show', async () => {
    const user = userEvent.setup();
    api.qosInbox.mockResolvedValue({ pending: [{}], audit: [] });
    api.searchStocks.mockResolvedValue([{ symbol: 'NVDA', name: '엔비디아', held: true }]);
    show();
    expect(await screen.findByRole('link', { name: /판정 대기 1건/ })).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: '종목 검색' }), '엔비');
    expect(await screen.findByRole('link', { name: /엔비디아/ })).toBeInTheDocument();
    expect(screen.queryByText(/판정 대기/)).toBeNull();
  });

  it('hides the verdict row when nothing waits', async () => {
    show();
    await screen.findByText('₩16,420,000');
    expect(screen.queryByText(/판정 대기/)).toBeNull();
  });

  it('hides the verdict row when the inbox fails', async () => {
    api.qosInbox.mockRejectedValue(new Error('x'));
    show();
    expect(await screen.findByText('₩16,420,000')).toBeInTheDocument();
    expect(screen.queryByText(/판정 대기/)).toBeNull();
  });

  it('in 원: the value, then 총 손익 and 오늘 named, with their rates; no estimate mark', async () => {
    show();
    expect(await screen.findByText('₩16,420,000')).toBeInTheDocument();
    expect(screen.getByText('내 주식 평가금액')).toBeInTheDocument();
    expect(screen.getByText('총 손익')).toBeInTheDocument();
    expect(screen.getByText('원금 대비')).toBeInTheDocument();
    expect(screen.getByText('+₩1,230,000')).toHaveClass(/up/);
    expect(screen.getByText('+8.1%')).toBeInTheDocument();
    expect(screen.getByText('오늘')).toBeInTheDocument();
    expect(screen.getByText('−₩33,000')).toHaveClass(/dn/);
    expect(screen.getByText('−0.2%')).toBeInTheDocument();
    expect(screen.queryByText(/추정/)).toBeNull();
  });

  it('$ shows the dollar values and is remembered', async () => {
    const user = userEvent.setup();
    const { unmount } = show();
    await user.click(await screen.findByRole('button', { name: '$' }));
    expect(screen.getByText('$12,430')).toBeInTheDocument();
    expect(screen.getByText('+$930')).toBeInTheDocument();
    unmount();
    show();
    expect(await screen.findByText('$12,430')).toBeInTheDocument();
  });

  it('a holding row: price, today badge, total return, and it opens the stock', async () => {
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('12주 · 평단 $122.40')).toBeInTheDocument();
    expect(screen.getByText('₩167,305')).toBeInTheDocument();
    expect(screen.getByText('−3.1%')).toBeInTheDocument();
    expect(screen.getByText('총 +3.6%')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: /NVDA/ }));
    expect(screen.getByText('AT /stocks/NVDA')).toBeInTheDocument();
  });

  it('a period pill fetches that period of the portfolio line', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('₩16,420,000');
    expect(api.getStockChart).toHaveBeenCalledWith('portfolio', '1m');
    await user.click(screen.getByRole('button', { name: '3달' }));
    expect(api.getStockChart).toHaveBeenLastCalledWith('portfolio', '3m');
    expect(screen.getByText(/지금 수량 기준/)).toBeInTheDocument();
  });

  it('search lists a match; with none it offers asking the AI to find it', async () => {
    const user = userEvent.setup();
    api.searchStocks.mockImplementation(async (q: string) => (q === '엔비' ? [{ symbol: 'NVDA', name: '엔비디아', held: true }] : []));
    show();
    const box = await screen.findByRole('searchbox', { name: '종목 검색' });
    await user.type(box, '엔비');
    expect(await screen.findByRole('link', { name: /엔비디아/ })).toHaveAttribute('href', '/stocks/NVDA');
    await user.clear(box);
    await user.type(box, '어떤회사');
    const ai = await screen.findByRole('link', { name: 'AI에게 "어떤회사" 찾아 달라고 하기' });
    expect(ai.getAttribute('href')).toBe(`/stocks/find/ask?q=${encodeURIComponent('어떤회사')}`);
  });

  it('Toss unreachable: says so and shows the briefing holdings with their date', async () => {
    api.getStocksOverview.mockResolvedValue({ source: 'briefing', error: 'toss_unreachable', date: '2026-12-03', holdings: [
      { symbol: 'NVDA', name: null, quantity: 12, avgCost: 122.4, price: { usd: 126, krw: null }, today: { rate: null }, total: { rate: 0.03 } },
    ] });
    show();
    expect(await screen.findByText('토스에 연결하지 못했어요')).toBeInTheDocument();
    expect(screen.getByText(/2026-12-03 브리핑/)).toBeInTheDocument();
    expect(screen.getByText('$126.00')).toBeInTheDocument(); // no rate to show 원: the briefing's dollars
  });

  it('a briefing remark still speaks under the numbers', async () => {
    api.getMarketLatest.mockResolvedValue({ state: 'ready', briefing: { date: new Date().toLocaleDateString('sv-SE'), status: 'ok', watchlist_checks: [{ ticker: 'NVDA', triggered: true }] } });
    show();
    expect(await screen.findByText(/정해둔 선에 닿은 종목이 있어요: NVDA/)).toBeInTheDocument();
    await act(async () => {});
  });
});
