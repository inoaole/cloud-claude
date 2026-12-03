import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ listAllSessions: vi.fn(), getMe: vi.fn(), updateMe: vi.fn(), listApprovals: vi.fn() }));
vi.mock('../lib/api', () => api);
import { Code, diffBars } from './Code';
import { MeProvider } from '../lib/me';

const NOW = new Date('2026-12-03T10:00:00+09:00').getTime();
const s = (over: Record<string, unknown>) => ({
  id: 'id000000', deviceId: 'mac', kind: 'agent', title: 't', cwd: '/w/web-app', status: 'idle',
  createdAt: NOW - 3_600_000, turnStartedAt: null, lastResultOk: true, ...over,
});
const Where = () => <div>AT {useLocation().pathname}{useLocation().search}</div>;
const show = () => render(
  <MemoryRouter initialEntries={['/code']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <MeProvider><Routes><Route path="/code" element={<Code />} /><Route path="*" element={<Where />} /></Routes></MeProvider>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  api.getMe.mockResolvedValue({ name: '자비스', color: 'butter', homeSessionId: 'home0001' });
  api.listApprovals.mockResolvedValue([]);
  api.listAllSessions.mockResolvedValue([
    s({ id: 'run00001', title: 'add dark toggle', status: 'running', turnStartedAt: NOW - 22 * 60_000 }),
    s({ id: 'ok000001', title: 'bump deps', cwd: '/w/dotfiles', turnStartedAt: NOW - 30 * 60_000 }),
    s({ id: 'bad00001', title: 'fix flaky test', cwd: '/w/api-server', lastResultOk: false, turnStartedAt: NOW - 26 * 3_600_000 }),
    s({ id: 'new00001', title: 'fresh', cwd: null, lastResultOk: null }),
  ]);
});
afterEach(() => vi.useRealTimers());

describe('Code', () => {
  it('groups running sessions as cards and the rest as rows', async () => {
    show();
    const running = await screen.findByRole('region', { name: '하는 중' });
    expect(within(running).getByText('add dark toggle')).toBeInTheDocument();
    expect(within(running).getByText('web-app · mac · ~22분')).toBeInTheDocument();
    const done = screen.getByRole('region', { name: '끝난 일' });
    expect(within(done).getAllByRole('link').map((l) => l.textContent)).toEqual([
      expect.stringContaining('bump deps'), expect.stringContaining('fix flaky test'), expect.stringContaining('fresh'),
    ]);
    expect(within(done).getByText('어제')).toBeInTheDocument();
  });

  it('a failed last result never shows the blue check', async () => {
    show();
    const bad = (await screen.findByText('fix flaky test')).closest('a')!;
    expect(within(bad).getByText('실패했어요')).toBeInTheDocument();
    expect(bad.querySelector('[data-mark="ok"]')).toBeNull();
    expect(bad.querySelector('[data-mark="failed"]')).not.toBeNull();
    const ok = screen.getByText('bump deps').closest('a')!;
    expect(ok.querySelector('[data-mark="ok"]')).not.toBeNull();
    const fresh = screen.getByText('fresh').closest('a')!;
    expect(fresh.querySelector('[data-mark="none"]')).not.toBeNull();
  });

  it('tapping a session opens its chat on its device', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    show();
    await user.click(await screen.findByText('bump deps'));
    expect(screen.getByText('AT /machines/mac?session=ok000001')).toBeInTheDocument();
  });

  it('+ goes to /code/new', async () => {
    show();
    expect(await screen.findByRole('link', { name: '새 작업' })).toHaveAttribute('href', '/code/new');
  });

  it('says when nothing has been handed over yet', async () => {
    api.listAllSessions.mockResolvedValue([]);
    show();
    expect(await screen.findByText('맡긴 일이 아직 없어요.')).toBeInTheDocument();
  });

  it('the home conversation is not a task and is not listed', async () => {
    api.listAllSessions.mockResolvedValue([s({ id: 'home0001', title: '홈', deviceId: 'hub', cwd: null }), s({ id: 'ok000001', title: 'bump deps' })]);
    show();
    expect(await screen.findByText('bump deps')).toBeInTheDocument();
    expect(screen.queryByText('홈')).not.toBeInTheDocument();
  });
});

describe('Code — final review fixes', () => {
  it('I4: a failed list says so instead of "nothing yet"', async () => {
    api.listAllSessions.mockRejectedValue(new Error('down'));
    show();
    expect(await screen.findByText('목록을 받지 못했어요.')).toBeInTheDocument();
    expect(screen.queryByText('맡긴 일이 아직 없어요.')).not.toBeInTheDocument();
  });

  it('I4: the list refreshes on its own', async () => {
    show();
    await screen.findByText('bump deps');
    const calls = api.listAllSessions.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(api.listAllSessions.mock.calls.length).toBeGreaterThan(calls);
  });

  it('I5: the home session is left out even when the app-wide settings were loaded before it existed', async () => {
    // No MeProvider: the code tab must learn the home id itself (the app-wide copy may be stale).
    api.listAllSessions.mockResolvedValue([s({ id: 'home0001', title: '홈' }), s({ id: 'ok000001', title: 'bump deps' })]);
    render(
      <MemoryRouter initialEntries={['/code']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes><Route path="/code" element={<Code />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('bump deps')).toBeInTheDocument();
    expect(screen.queryByText('홈')).not.toBeInTheDocument();
  });
});

describe('Code — stage 4', () => {
  const hidden = (v: 'hidden' | 'visible') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  afterEach(() => hidden('visible'));

  it('a task with a pending approval is under 확인이 필요해요 with the pill, not under 하는 중/끝난 일', async () => {
    api.listApprovals.mockResolvedValue([{ id: 'ap1', sessionId: 'ok000001', deviceId: 'mac', repo: 'dotfiles', branch: 'b', command: 'git push origin b', status: 'pending', output: null, createdAt: NOW }]);
    show();
    const ask = await screen.findByRole('region', { name: '확인이 필요해요' });
    expect(within(ask).getByText('bump deps')).toBeInTheDocument();
    expect(within(ask).getByText('올리기 전에 물어보고 있어요')).toBeInTheDocument();
    expect(within(ask).getByRole('link')).toHaveAttribute('href', '/machines/mac?session=ok000001');
    expect(within(screen.getByRole('region', { name: '끝난 일' })).queryByText('bump deps')).not.toBeInTheDocument();
    expect(api.listApprovals).toHaveBeenCalledWith('pending');
  });

  it('a failed approvals call leaves the section out and shows the rest', async () => {
    api.listApprovals.mockRejectedValue(new Error('down'));
    show();
    expect(await screen.findByText('bump deps')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '확인이 필요해요' })).not.toBeInTheDocument();
  });

  it('a running task shows its last three preview lines in a terminal block', async () => {
    api.listAllSessions.mockResolvedValue([s({ id: 'run00001', title: 'add dark toggle', status: 'running', turnStartedAt: NOW - 60_000, preview: ['$ npm test', '✓ 7 passed', '› Settings.tsx'] })]);
    show();
    const running = await screen.findByRole('region', { name: '하는 중' });
    const term = within(running).getByTestId('term');
    expect(term.textContent).toBe('$ npm test✓ 7 passed› Settings.tsx');
  });

  it('a finished task shows 파일 N개 and four bars', async () => {
    api.listAllSessions.mockResolvedValue([s({ id: 'ok000001', title: 'bump deps', cwd: '/w/dotfiles', diff: { files: 2, ins: 10, del: 3 } })]);
    show();
    const row = (await screen.findByText('bump deps')).closest('a')!;
    expect(within(row).getByText(/파일 2개/)).toBeInTheDocument();
    expect(row.querySelectorAll('[data-bar]')).toHaveLength(4);
    expect(row.querySelectorAll('[data-bar="add"]')).toHaveLength(3);
  });

  it('diffBars(10, 3) → 3 add + 1 del; (0,0) → 4 del', () => {
    expect(diffBars({ ins: 10, del: 3 })).toEqual(['add', 'add', 'add', 'del']);
    expect(diffBars({ ins: 0, del: 0 })).toEqual(['del', 'del', 'del', 'del']);
    expect(diffBars({ ins: 5, del: 0 })).toEqual(['add', 'add', 'add', 'add']);
  });

  it('does not poll while the page is hidden', async () => {
    show();
    await screen.findByText('bump deps');
    hidden('hidden');
    const calls = api.listAllSessions.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(api.listAllSessions.mock.calls.length).toBe(calls);
  });
});

describe('Code — workspace', () => {
  it('Final: a workspace task shows its repo name, not its clone folder', async () => {
    api.listAllSessions.mockResolvedValue([s({ id: 'ok000001', title: 'readme', deviceId: 'workspace', cwd: '/home/ccworker/work/cloud-claude-Ab3_x9Qz', repo: 'o/cloud-claude' })]);
    show();
    expect(await screen.findByText(/cloud-claude · workspace/)).toBeInTheDocument();
    expect(screen.queryByText(/Ab3_x9Qz/)).not.toBeInTheDocument();
  });
});
