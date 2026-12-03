import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./AgentSessions', () => ({
  AgentSessions: () => <div>Agent sessions</div>,
}));
vi.mock('./AgentChat', () => ({ AgentChat: () => <div>Agent chat</div> }));
vi.mock('./Terminal', () => ({ Terminal: () => <div>Terminal</div> }));
vi.mock('./TaskScreen', () => ({
  TaskScreen: ({ session, onTerminal }: { session: { title: string }; onTerminal: () => void }) => (
    <div>task screen {session.title}<button type="button" onClick={onTerminal}>터미널 열기</button></div>
  ),
}));
const api = vi.hoisted(() => ({
  getDevices: vi.fn(async () => [] as unknown[]),
  listAgentSessions: vi.fn(async () => [] as unknown[]),
}));
vi.mock('../lib/api', () => api);

import { DeviceConsole } from './DeviceConsole';

describe('DeviceConsole', () => {
  it('announces transient connection status changes politely', () => {
    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/machines/hub', state: { label: 'Hub' } }]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Routes>
          <Route path="/machines/:id" element={<DeviceConsole />} />
        </Routes>
      </MemoryRouter>,
    );

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Connecting…');
  });

  it('opens the session named in ?session= directly', async () => {
    api.listAgentSessions.mockResolvedValueOnce([{ id: 'abc12345', deviceId: 'hub', title: 'x', repo: null, status: 'idle', createdAt: 1 }]);
    render(
      <MemoryRouter
        initialEntries={['/machines/hub?session=abc12345']}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Routes>
          <Route path="/machines/:id" element={<DeviceConsole />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Agent chat')).toBeInTheDocument();
  });

  it('offers Agent and Terminal, not Shell', () => {
    render(
      <MemoryRouter initialEntries={['/machines/hub']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes><Route path="/machines/:id" element={<DeviceConsole />} /></Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('tab', { name: 'Agent' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Terminal' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Shell' })).not.toBeInTheDocument();
  });
});

describe('DeviceConsole — task', () => {
  const at = (url: string) => render(
    <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes><Route path="/machines/:id" element={<DeviceConsole />} /></Routes>
    </MemoryRouter>,
  );

  it('a session with a repo opens the task screen, with no Agent/Terminal switch', async () => {
    api.listAgentSessions.mockResolvedValueOnce([{ id: 'abc12345', deviceId: 'workspace', title: 'README 다듬기', repo: 'o/golf-ai', status: 'idle', createdAt: 1 }]);
    at('/machines/workspace?session=abc12345');
    expect(await screen.findByText('task screen README 다듬기')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Agent' })).toBeNull();
  });

  it('the task terminal opens full screen and 닫기 returns to the task', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    api.listAgentSessions.mockResolvedValueOnce([{ id: 'abc12345', deviceId: 'workspace', title: 'README 다듬기', repo: 'o/golf-ai', status: 'idle', createdAt: 1 }]);
    at('/machines/workspace?session=abc12345');
    await userEvent.click(await screen.findByRole('button', { name: '터미널 열기' }));
    expect(screen.getByText('Terminal')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(screen.getByText('task screen README 다듬기')).toBeInTheDocument();
  });
});
