import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ listAgentSessions: vi.fn(), startDeviceChat: vi.fn(), killAgentSession: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('../lib/me', () => ({ useMe: () => ({ homeSessionId: 'home1' }) }));
vi.mock('./AgentChat', () => ({ AgentChat: ({ sessionId }: { sessionId: string }) => <div>chat {sessionId}</div> }));
import { DeviceScreen } from './DeviceScreen';
import type { AgentSession } from '../lib/api';

const mk = (over: Partial<AgentSession>): AgentSession => ({
  id: 'x', deviceId: 'macbook-pro', kind: 'agent', title: 'x', cwd: null, status: 'idle', createdAt: 1, ...over,
});
const show = (initialSession: string | null = null) => render(
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <DeviceScreen id="macbook-pro" label="MacBook Pro" character={{ kind: 'cloud', color: 'natural' }} initialSession={initialSession} onTerminal={() => {}} />
  </MemoryRouter>,
);

beforeEach(() => { api.listAgentSessions.mockReset(); api.startDeviceChat.mockReset(); });

describe('DeviceScreen', () => {
  it('heads with the device worker and its name, and continues the newest live conversation', async () => {
    api.listAgentSessions.mockResolvedValue([mk({ id: 'old', status: 'exited', createdAt: 9 }), mk({ id: 'task', repo: 'o/r', createdAt: 8 }), mk({ id: 'live', createdAt: 5 })]);
    const { container } = show();
    expect(container.querySelector('svg[data-kind="cloud"]')).not.toBeNull();
    expect(screen.getByText('MacBook Pro')).toBeInTheDocument();
    expect(await screen.findByText('chat live')).toBeInTheDocument();
  });

  it('with no live conversation, opening creates nothing; the first message starts one', async () => {
    api.listAgentSessions.mockResolvedValue([mk({ id: 'old', status: 'exited' })]);
    api.startDeviceChat.mockResolvedValue(mk({ id: 'new1' }));
    const user = userEvent.setup();
    show();
    const box = await screen.findByLabelText('메시지');
    expect(api.startDeviceChat).not.toHaveBeenCalled();
    await user.type(box, '다운로드 폴더 사진 찾아줘{Enter}');
    expect(api.startDeviceChat).toHaveBeenCalledTimes(1);
    expect(api.startDeviceChat).toHaveBeenCalledWith('macbook-pro', '다운로드 폴더 사진 찾아줘');
    expect(await screen.findByText('chat new1')).toBeInTheDocument();
  });

  it('이전 대화 opens an earlier one; an ended one offers 새 대화로 이어가기', async () => {
    api.listAgentSessions.mockResolvedValue([mk({ id: 'old', title: '사진 찾기', status: 'exited' })]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: '더 보기' }));
    await user.click(screen.getByRole('button', { name: '이전 대화' }));
    await user.click(await screen.findByText('사진 찾기'));
    expect(await screen.findByText('chat old')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '새 대화로 이어가기' }));
    expect(await screen.findByLabelText('메시지')).toBeInTheDocument();
    expect(screen.queryByText('chat old')).toBeNull();
  });

  it('새 대화 clears to an empty conversation', async () => {
    api.listAgentSessions.mockResolvedValue([mk({ id: 'live' })]);
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('chat live')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await user.click(screen.getByRole('button', { name: '새 대화' }));
    expect(screen.queryByText('chat live')).toBeNull();
    expect(screen.getByLabelText('메시지')).toBeInTheDocument();
  });

  it('Final: the hub device never opens the home assistant conversation', async () => {
    api.listAgentSessions.mockResolvedValue([mk({ id: 'home1', createdAt: 9 }), mk({ id: 'live', createdAt: 5 })]);
    show();
    expect(await screen.findByText('chat live')).toBeInTheDocument();
    expect(screen.queryByText('chat home1')).toBeNull();
  });

  it('Final: a first message the hub refuses says so', async () => {
    api.listAgentSessions.mockResolvedValue([]);
    api.startDeviceChat.mockRejectedValue(new Error('400'));
    const user = userEvent.setup();
    show();
    await user.type(await screen.findByLabelText('메시지'), '사진 찾아줘{Enter}');
    expect(await screen.findByText('보내지 못했어요. 잠시 뒤에 다시 해 주세요.')).toBeInTheDocument();
  });
});

