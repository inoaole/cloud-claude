import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getMe: vi.fn(),
  updateMe: vi.fn(),
  getHomeSession: vi.fn(),
  listAllSessions: vi.fn(),
  freshHome: vi.fn(),
  getNow: vi.fn(),
  ApiError: class extends Error { constructor(public status: number) { super(String(status)); } },
}));
vi.mock('../lib/api', () => api);
const chat = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('./AgentChat', () => ({
  AgentChat: (p: Record<string, unknown>) => { chat.props = p; return <div>chat for {String(p.sessionId)} on {String(p.id)}</div>; },
}));
import { Home, doingLine } from './Home';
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
  api.listAllSessions.mockResolvedValue([]);
  api.getNow.mockResolvedValue([]);
  chat.props = null;
});
afterEach(() => vi.useRealTimers());

describe('Home', () => {
  it('tapping the doing line opens 지금 하는 일 (0.18.0)', async () => {
    api.listAllSessions.mockResolvedValue([session({ id: 'task1', deviceId: 'mac', title: 'add dark toggle', status: 'running', turnStartedAt: Date.now() - 2 * 60_000 })]);
    api.getNow.mockResolvedValue([{ id: 'task1', title: 'add dark toggle', kind: 'agent', deviceId: 'mac', deviceName: '맥북', character: null, state: 'running', since: Date.now() - 2 * 60_000, ok: null }]);
    show();
    const line = await screen.findByText('add dark toggle 하는 중 · ~2분');
    act(() => { line.click(); });
    expect(await screen.findByRole('dialog', { name: '지금 하는 일' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /add dark toggle/ })).toHaveAttribute('href', '/machines/mac?session=task1');
  });

  it('opens on the character with its name and the hub conversation', async () => {
    show();
    expect(await screen.findByRole('img', { name: '나비' })).toBeInTheDocument();
    expect(screen.getByText('나비', { selector: 'span' })).toBeInTheDocument();
    expect(await screen.findByText('chat for home1234 on hub')).toBeInTheDocument();
    expect(chat.props?.steps).toBeFalsy(); // home: the source line, no steps card or avatar
    expect(chat.props?.avatar).toBeUndefined();
  });

  it('home busy wins: 답을 찾는 중이에요 and the work face', async () => {
    api.listAllSessions.mockResolvedValue([session({ id: 'task1', title: 'fix login', status: 'running', turnStartedAt: Date.now() - 5 * 60_000 })]);
    const { container } = show();
    await screen.findByText(/chat for/);
    act(() => { (chat.props!.onBusy as (b: boolean) => void)(true); });
    expect(screen.getByText('답을 찾는 중이에요')).toBeInTheDocument();
    expect(container.querySelector('path[d="M59 82h8"]')).not.toBeNull();
  });

  it('a running task opened mid-turn shows its real minutes and the work face', async () => {
    api.listAllSessions.mockResolvedValue([session({ id: 'task1', deviceId: 'mac', title: 'add dark toggle', status: 'running', turnStartedAt: Date.now() - 22 * 60_000 })]);
    const { container } = show();
    expect(await screen.findByText('add dark toggle 하는 중 · ~22분')).toBeInTheDocument();
    expect(container.querySelector('path[d="M59 82h8"]')).not.toBeNull();
  });

  it('the home session is not counted as a task', async () => {
    api.listAllSessions.mockResolvedValue([session({ status: 'running', turnStartedAt: Date.now() - 60_000 })]);
    show();
    await screen.findByText(/chat for/);
    await act(async () => {});
    expect(screen.queryByText(/하는 중/)).not.toBeInTheDocument();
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

describe('doingLine', () => {
  const now = Date.parse('2026-12-03T10:00:00+09:00');
  const task = (title: string, mins: number | null) => ({ title, turnStartedAt: mins == null ? null : now - mins * 60_000 });
  it('one running task shows its title and minutes', () => {
    expect(doingLine({ homeBusy: false, tasks: [task('fix login', 7)], now, night: false })).toEqual({ text: 'fix login 하는 중 · ~7분', busy: true });
    expect(doingLine({ homeBusy: false, tasks: [task('fix login', null)], now, night: true }).text).toBe('fix login 하는 중');
  });
  it('two running tasks show the count', () => {
    expect(doingLine({ homeBusy: false, tasks: [task('a', 1), task('b', 2)], now, night: false })).toEqual({ text: '작업 2개 하는 중', busy: true });
  });
  it('home busy wins', () => {
    expect(doingLine({ homeBusy: true, tasks: [task('a', 1)], now, night: true })).toEqual({ text: '답을 찾는 중이에요', busy: true });
  });
  it('nothing running: night rests, day says nothing', () => {
    expect(doingLine({ homeBusy: false, tasks: [], now, night: true })).toEqual({ text: '지금은 쉬는 중이에요', busy: false });
    expect(doingLine({ homeBusy: false, tasks: [], now, night: false })).toEqual({ text: '', busy: false });
  });
});

describe('Home — polling', () => {
  afterEach(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }));
  it('does not poll while the page is hidden', async () => {
    show();
    await screen.findByText(/chat for/);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const calls = api.listAllSessions.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(api.listAllSessions.mock.calls.length).toBe(calls);
  });
});

describe('Home — 새 대화', () => {
  it('tapping the character offers 새 대화, which asks the hub once and closes', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api.freshHome.mockResolvedValue(undefined);
    show();
    await user.click(await screen.findByRole('button', { name: '나비 메뉴' }));
    await user.click(screen.getByRole('button', { name: '새 대화' }));
    expect(api.freshHome).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '새 대화' })).toBeNull();
  });
});

