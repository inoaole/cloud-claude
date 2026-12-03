import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getStock: vi.fn(), getStockChart: vi.fn() }));
vi.mock('../lib/api', () => api);
import { StockScreen } from './StockScreen';

const NVDA = {
  symbol: 'NVDA', name: '엔비디아', market: 'NASDAQ', price: { usd: 126.65, krw: 167305 }, today: { usd: -4.05, rate: -0.031 },
  held: { quantity: 12, avgCost: 122.4, value: { usd: 1519.8, krw: 2007656 }, pnl: { usd: 51, rate: 0.036 } },
  rule: { rule: '$119 아래', action: '절반 정리', origin: null },
};
const Where = () => { const l = useLocation(); return <div>AT {l.pathname} {JSON.stringify(l.state)}</div>; };
const show = (sym = 'NVDA') => render(
  <MemoryRouter initialEntries={[`/stocks/${sym}`]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes><Route path="/stocks/:symbol" element={<StockScreen />} /><Route path="*" element={<Where />} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  localStorage.clear();
  api.getStock.mockReset().mockResolvedValue(NVDA);
  api.getStockChart.mockReset().mockResolvedValue({ points: [{ t: 'a', close: 130 }, { t: 'b', close: 126.65 }], base: 122.4 });
});

describe('StockScreen', () => {
  it('the price, today, and what I hold, with the briefing rule', async () => {
    show();
    expect(await screen.findByText('₩167,305')).toBeInTheDocument();
    expect(screen.getByText('엔비디아 · NASDAQ')).toBeInTheDocument();
    expect(screen.getByText('−$4.05 (−3.1%)')).toBeInTheDocument();
    expect(screen.getByText('12주')).toBeInTheDocument();
    expect(screen.getByText('+$51 (+3.6%)')).toBeInTheDocument();
    expect(screen.getByText('$119 아래 → 절반 정리')).toBeInTheDocument();
    expect(api.getStockChart).toHaveBeenCalledWith('NVDA', '1m');
  });

  it('a stock not held has no 내 보유 card', async () => {
    api.getStock.mockResolvedValue({ ...NVDA, held: null, rule: null });
    show();
    await screen.findByText('₩167,305');
    expect(screen.queryByText('내 보유')).toBeNull();
  });

  it('down today offers 왜 떨어졌어?, which opens the ask with that question', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: '왜 떨어졌어?' }));
    expect(screen.getByText(/AT \/stocks\/NVDA\/ask/)).toHaveTextContent('"text":"왜 떨어졌어?"');
  });

  it('up today offers 왜 올랐어?', async () => {
    api.getStock.mockResolvedValue({ ...NVDA, today: { usd: 2, rate: 0.016 } });
    show();
    expect(await screen.findByRole('button', { name: '왜 올랐어?' })).toBeInTheDocument();
  });
});
