import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  askStock: vi.fn(),
  listAllSessions: vi.fn(),
  ApiError: class extends Error { constructor(public status: number, public body: unknown) { super(String(status)); } },
}));
vi.mock('../lib/api', () => api);
const chat = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('./AgentChat', () => ({ AgentChat: (p: Record<string, unknown>) => { chat.props = p; return <div>ask chat {String(p.sessionId)}</div>; } }));
import { AskScreen } from './AskScreen';

const Probe = () => { const l = useLocation(); return <div>{`LOC ${l.search || '-'} ${l.state == null ? 'none' : 'some'}`}</div>; };
const show = (entry: string | { pathname: string; search?: string; state?: unknown }) => render(
  <MemoryRouter initialEntries={[entry]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes><Route path="/stocks/:symbol/ask" element={<><AskScreen /><Probe /></>} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  chat.props = null;
  api.askStock.mockReset().mockResolvedValue({ id: 'k1', deviceId: 'workspace', title: 'NVDA 묻기' });
  api.listAllSessions.mockReset().mockResolvedValue([]);
});

describe('AskScreen', () => {
  it('asks once with the question it was opened with, then shows the conversation', async () => {
    show({ pathname: '/stocks/NVDA/ask', state: { text: '왜 떨어졌어?' } });
    expect(await screen.findByText('ask chat k1')).toBeInTheDocument();
    expect(api.askStock).toHaveBeenCalledTimes(1);
    expect(api.askStock).toHaveBeenCalledWith('NVDA', '왜 떨어졌어?');
    expect(screen.getByText('NVDA 묻기')).toBeInTheDocument();
  });

  it('a find opens with the company name as the question', async () => {
    show(`/stocks/find/ask?q=${encodeURIComponent('어떤회사')}`);
    await screen.findByText('ask chat k1');
    expect(api.askStock).toHaveBeenCalledWith('find', '"어떤회사"의 미국 종목 코드를 찾아 줘.');
  });

  it('an error from an old hub (409 busy) is never shown as busy wording (0.18.0)', async () => {
    api.askStock.mockRejectedValue(new api.ApiError(409, { error: 'busy' }));
    show({ pathname: '/stocks/NVDA/ask', state: { text: '왜?' } });
    expect(await screen.findByText('물어보지 못했어요. 잠시 뒤에 다시 해 주세요.')).toBeInTheDocument();
    expect(screen.queryByText(/다른 일을 하고 있어요/)).toBeNull();
  });

  it('opened with no question, it shows that stock\'s existing conversation (the sheet\'s link)', async () => {
    api.listAllSessions.mockResolvedValue([
      { id: 'old', deviceId: 'workspace', title: 'NVDA 묻기', status: 'error', kind: 'stock', createdAt: 9 },
      { id: 's1', deviceId: 'workspace', title: 'NVDA 묻기', status: 'idle', kind: 'stock', createdAt: 5 },
      { id: 'p1', deviceId: 'workspace', title: 'PLTR 묻기', status: 'idle', kind: 'stock', createdAt: 7 },
    ]);
    show('/stocks/NVDA/ask');
    expect(await screen.findByText('ask chat s1')).toBeInTheDocument();
    expect(api.listAllSessions).toHaveBeenCalledWith('stock');
    expect(api.askStock).not.toHaveBeenCalled();
  });

  it('an answer with a json block renders as the card; plain text stays a bubble', async () => {
    show({ pathname: '/stocks/NVDA/ask', state: { text: '왜?' } });
    await screen.findByText('ask chat k1');
    const renderAssistant = chat.props!.renderAssistant as (t: string) => ReactNode | null;
    const json = { lead: '반도체주가 함께 빠졌어요.', reasons: ['규제 보도'], news: [{ title: '수출 규제 확대 검토', source: '로이터', at: '3시간 전', url: 'https://x.test/a' }], symbol: 'NVDA' };
    render(<MemoryRouter>{renderAssistant(`요약이에요.\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\``)}</MemoryRouter>);
    expect(screen.getByText('반도체주가 함께 빠졌어요.')).toBeInTheDocument();
    expect(screen.getByText('규제 보도')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /수출 규제 확대 검토/ })).toHaveAttribute('href', 'https://x.test/a');
    expect(screen.getByText('~ 뉴스 1건과 토스 시세로 요약했어요.')).toBeInTheDocument();
    expect(renderAssistant('그냥 답이에요.')).toBeNull();
  });

  it('Final: after asking, the opening question is cleared so back or reload does not ask again', async () => {
    show(`/stocks/find/ask?q=${encodeURIComponent('어떤회사')}`);
    await screen.findByText('ask chat k1');
    expect(await screen.findByText('LOC - none')).toBeInTheDocument();
  });

  it('Fix: one conversation per stock; there is no + for another agent', async () => {
    show({ pathname: '/stocks/NVDA/ask', state: { text: '왜?' } });
    await screen.findByText('ask chat k1');
    expect(screen.queryByRole('button', { name: '새 대화' })).toBeNull();
  });
});

