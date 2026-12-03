import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Machines } from './Machines';
import { getDevices, listAgentSessions, type Device } from '../lib/api';

vi.mock('../lib/api', () => ({ getDevices: vi.fn(), listAgentSessions: vi.fn() }));
const mockGet = vi.mocked(getDevices);
const mockSessions = vi.mocked(listAgentSessions);

const Where = () => <div>AT {useLocation().pathname}</div>;
const renderMachines = () => render(
  <MemoryRouter initialEntries={['/machines']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes><Route path="/machines" element={<Machines />} /><Route path="*" element={<Where />} /></Routes>
  </MemoryRouter>,
);

const devices: Device[] = [
  { id: 'macbook-pro', label: 'MacBook Pro', os: 'macos', isHub: false, status: 'online', reason: null, detail: null, character: { kind: 'cloud', color: 'natural' } },
  { id: 'workspace', label: '작업 공간', os: 'linux', isHub: true, status: 'online', reason: null, detail: 'This hub', character: { kind: 'acorn', color: 'natural' } },
  { id: 'mac-mini', label: 'Mac mini', os: 'macos', isHub: false, status: 'offline', reason: 'asleep', detail: 'Offline or asleep' },
  { id: 'desktop', label: 'Desktop', os: 'windows', isHub: false, status: 'disabled', reason: 'disabled', detail: 'Turned off in config' },
];

describe('Machines', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockSessions.mockReset();
    mockSessions.mockResolvedValue([
      { id: 't1', deviceId: 'workspace', kind: 'agent', title: 'a', cwd: null, status: 'running', createdAt: 1, repo: 'o/a' },
      { id: 't2', deviceId: 'workspace', kind: 'agent', title: 'b', cwd: null, status: 'idle', createdAt: 1, repo: 'o/b' },
    ]);
  });

  it('shows each device with its character and a Korean status, and no English', async () => {
    mockGet.mockResolvedValue(devices);
    const { container } = renderMachines();
    expect(await screen.findByText('MacBook Pro')).toBeInTheDocument();
    expect(screen.getByText('켜짐')).toBeInTheDocument();
    expect(screen.getByText('꺼짐 · 잠자는 중')).toBeInTheDocument();
    expect(screen.getByText('꺼 둠')).toBeInTheDocument();
    expect(await screen.findByText('작업 1개 도는 중')).toBeInTheDocument();
    expect([...container.querySelectorAll('svg[data-kind]')].map((s) => s.getAttribute('data-kind'))).toEqual(['cloud', 'acorn', 'cloud', 'cloud']);
    expect(screen.queryByText(/online|Recheck|^Hub$|asleep/)).toBeNull();
    expect(screen.getByRole('heading', { name: '기기' })).toBeInTheDocument();
  });

  it('the workspace opens the code tab; an online device opens its screen; an offline one does nothing', async () => {
    mockGet.mockResolvedValue(devices);
    const user = userEvent.setup();
    renderMachines();
    await user.click(await screen.findByText('작업 공간'));
    expect(screen.getByText('AT /code')).toBeInTheDocument();
  });

  it('opens an online device', async () => {
    mockGet.mockResolvedValue(devices);
    const user = userEvent.setup();
    renderMachines();
    await user.click(await screen.findByText('Mac mini'));
    expect(screen.queryByText(/^AT /)).toBeNull();
    await user.click(screen.getByText('MacBook Pro'));
    expect(screen.getByText('AT /machines/macbook-pro')).toBeInTheDocument();
  });

  it('says so in Korean while loading and when the hub cannot be reached; 다시 시도 retries', async () => {
    mockGet.mockRejectedValueOnce(new Error('x')).mockResolvedValue(devices);
    const user = userEvent.setup();
    renderMachines();
    expect(screen.getByText('기기를 확인하는 중이에요')).toBeInTheDocument();
    expect(await screen.findByText('허브에 연결하지 못했어요')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('MacBook Pro')).toBeInTheDocument();
  });
});
