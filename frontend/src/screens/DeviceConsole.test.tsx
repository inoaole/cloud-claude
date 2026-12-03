import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./AgentSessions', () => ({
  AgentSessions: () => <div>Agent sessions</div>,
}));
vi.mock('./AgentChat', () => ({ AgentChat: () => <div>Agent chat</div> }));
vi.mock('./CommandChat', () => ({ CommandChat: () => <div>Shell</div> }));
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
});
