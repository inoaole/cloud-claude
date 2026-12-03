import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getMe: vi.fn(),
  updateMe: vi.fn(),
  getHomeSession: vi.fn(),
  ApiError: class extends Error { constructor(public status: number) { super(String(status)); } },
}));
vi.mock('../lib/api', () => api);
const chat = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('./AgentChat', () => ({
  AgentChat: (p: Record<string, unknown>) => { chat.props = p; return <div>chat for {String(p.sessionId)} on {String(p.id)}</div>; },
}));
import { Home } from './Home';
import { MeProvider } from '../lib/me';

const session = (over = {}) => ({ id: 'home1234', deviceId: 'hub', kind: 'agent', title: '홈', cwd: null, status: 'idle', createdAt: 1, turnStartedAt: null, ...over });
const show = () => render(
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <MeProvider><Home /></MeProvider>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-03T10:00:00+09:00'));
  api.getMe.mockResolvedValue({ name: '나비', color: 'mint' });
  api.getHomeSession.mockResolvedValue(session());
  chat.props = null;
});
afterEach(() => vi.useRealTimers());

describe('Home', () => {
  it('opens on the character with its name and the hub conversation', async () => {
    show();
    expect(await screen.findByRole('img', { name: '나비' })).toBeInTheDocument();
    expect(screen.getByText('나비', { selector: 'span' })).toBeInTheDocument();
    expect(await screen.findByText('chat for home1234 on hub')).toBeInTheDocument();
    expect(chat.props?.variant).toBe('home');
  });

  it('shows 일하는 중이에요 · ~N분 and the work face while a turn runs', async () => {
    api.getHomeSession.mockResolvedValue(session({ status: 'running', turnStartedAt: Date.now() - 3 * 60_000 }));
    const { container } = show();
    await screen.findByText(/chat for/);
    act(() => { (chat.props!.onBusy as (b: boolean) => void)(true); });
    expect(screen.getByText('일하는 중이에요 · ~3분')).toBeInTheDocument();
    expect(container.querySelector('path[d="M59 82h8"]')).not.toBeNull();
  });

  it('at night with nothing running shows 지금은 쉬는 중이에요 and the sleep face', async () => {
    vi.setSystemTime(new Date('2026-12-03T23:10:00+09:00'));
    const { container } = show();
    await screen.findByText(/chat for/);
    expect(screen.getByText('지금은 쉬는 중이에요')).toBeInTheDocument();
    expect(container.querySelector('path[d="M42 67q5 4.500 10 0M68 67q5 4.500 10 0"]')).not.toBeNull();
  });

  it('by day with nothing running shows no doing line and the smile face', async () => {
    const { container } = show();
    await screen.findByText(/chat for/);
    expect(screen.queryByText(/일하는 중|쉬는 중/)).not.toBeInTheDocument();
    expect(container.querySelector('path[d="M55 79q5 5 10 0"]')).not.toBeNull();
  });

  it('Review Focus 3: with no hub device the home says so instead of connecting forever', async () => {
    api.getHomeSession.mockRejectedValue(new api.ApiError(503));
    show();
    expect(await screen.findByText('허브 기기를 찾지 못했어요. devices.json을 확인해 주세요.')).toBeInTheDocument();
    expect(screen.queryByText(/chat for/)).not.toBeInTheDocument();
  });

  it('the menu and bell buttons go to 내 기기 and 알림', async () => {
    show();
    expect(await screen.findByRole('link', { name: '내 기기' })).toHaveAttribute('href', '/machines');
    expect(screen.getByRole('link', { name: '알림' })).toHaveAttribute('href', '/me#notifications');
  });
});

describe('Home — final review fixes', () => {
  it('I3: a connection that fails says so and offers to reconnect', async () => {
    show();
    await screen.findByText(/chat for/);
    act(() => { (chat.props!.onStatus as (c: string) => void)('error'); });
    expect(screen.getByText('허브에 연결하지 못했어요.')).toBeInTheDocument();
    const before = chat.props;
    act(() => { screen.getByRole('button', { name: '다시 연결' }).click(); });
    expect(chat.props).not.toBe(before);
  });
});
