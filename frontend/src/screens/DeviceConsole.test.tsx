import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./AgentSessions', () => ({
  AgentSessions: () => <div>Agent sessions</div>,
}));
vi.mock('./AgentChat', () => ({ AgentChat: () => <div>Agent chat</div> }));
vi.mock('./Terminal', () => ({ Terminal: () => <div>Terminal</div> }));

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

  it('opens the session named in ?session= directly', () => {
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
    expect(screen.getByText('Agent chat')).toBeInTheDocument();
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
  it('in a task, 터미널 열기 switches to the terminal', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    render(
      <MemoryRouter initialEntries={['/machines/hub?session=abc12345']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes><Route path="/machines/:id" element={<DeviceConsole />} /></Routes>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: '터미널 열기' }));
    expect(screen.queryByText('Agent chat')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  });

  it('without a task there is no 터미널 열기', () => {
    render(
      <MemoryRouter initialEntries={['/machines/hub']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes><Route path="/machines/:id" element={<DeviceConsole />} /></Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: '터미널 열기' })).not.toBeInTheDocument();
  });
});
