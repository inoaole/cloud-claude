import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getNow: vi.fn(), getMe: vi.fn(), updateMe: vi.fn() }));
vi.mock('../lib/api', () => api);
import { NowBar, jobHref, jobWho } from './NowBar';
import { MeProvider } from '../lib/me';

const NOW = new Date('2026-12-04T09:12:00+09:00').getTime();
const job = (over = {}) => ({
  id: 't1', title: 'golf-ai README 다듬기', kind: 'task', deviceId: 'hub', deviceName: '작업 공간',
  character: { kind: 'acorn', color: 'natural' }, state: 'running', since: NOW - 3 * 60e3, ok: null, ...over,
});
const ASK = job({ id: 'k1', title: 'NVDA 묻기', kind: 'stock', character: null, state: 'waiting', since: NOW - 60e3 });
const DONE = job({ id: 'p1', title: 'PLTR 묻기', kind: 'stock', state: 'done', since: NOW - 8 * 60e3, ok: true });
const show = () => render(
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <MeProvider><NowBar /></MeProvider>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  api.getMe.mockReset().mockResolvedValue({ name: '자비스', color: 'butter' });
  api.getNow.mockReset();
});

describe('NowBar', () => {
  it('renders nothing when no job runs or waits', async () => {
    api.getNow.mockResolvedValue([DONE]);
    const { container } = show();
    await vi.waitFor(() => expect(api.getNow).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.querySelector('button')).toBeNull();
  });

  it('names the running job and the next one', async () => {
    api.getNow.mockResolvedValue([job(), ASK, DONE]);
    show();
    expect(await screen.findByText('golf-ai README 다듬기 하는 중')).toBeInTheDocument();
    expect(screen.getByText('도토리 · 3분째 · 다음 차례 NVDA 묻기')).toBeInTheDocument();
  });

  it('with only waiting work, names what waits', async () => {
    api.getNow.mockResolvedValue([ASK]);
    show();
    expect(await screen.findByText('NVDA 묻기 기다리는 중')).toBeInTheDocument();
  });

  it('tapping it opens 지금 하는 일, each row a link to its work', async () => {
    api.getNow.mockResolvedValue([job(), ASK, DONE]);
    show();
    await userEvent.click(await screen.findByRole('button', { name: /하는 중/ }));
    expect(screen.getByRole('dialog', { name: '지금 하는 일' })).toBeInTheDocument();
    expect(screen.getByText('작업 공간은 한 번에 하나씩, 끝나면 다음 일을 바로 시작해요')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /golf-ai README 다듬기/ })).toHaveAttribute('href', '/machines/hub?session=t1');
    expect(screen.getByRole('link', { name: /NVDA 묻기/ })).toHaveAttribute('href', '/stocks/NVDA/ask');
    expect(screen.getByText('하는 중')).toBeInTheDocument();
    expect(screen.getByText('다음 차례')).toBeInTheDocument();
    expect(screen.getByText('방금 끝남')).toBeInTheDocument();
    expect(screen.getByText('끝남')).toBeInTheDocument();
  });
});

describe('jobHref and jobWho', () => {
  it('links home, tasks, asks and a ticker search', () => {
    expect(jobHref(job({ kind: 'home' }))).toBe('/');
    expect(jobHref(job({ kind: 'agent', deviceId: 'mac', id: 'a1' }))).toBe('/machines/mac?session=a1');
    expect(jobHref(ASK)).toBe('/stocks/NVDA/ask');
    expect(jobHref(job({ kind: 'stock', title: '종목 찾기' }))).toBe('/stocks/find/ask');
  });
  it('the assistant for home and asks, the character name for workers', () => {
    const me = { name: '자비스' };
    expect(jobWho(ASK, me)).toBe('자비스');
    expect(jobWho(job(), me)).toBe('도토리');
    expect(jobWho(job({ character: null }), me)).toBe('구름');
    expect(jobWho(job({ character: { kind: 'bean', color: 'natural' } }), me)).toBe('콩');
  });
});
