import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSessions } from './AgentSessions';
import { listAgentSessions, killAgentSession, type AgentSession } from '../lib/api';

vi.mock('../lib/me', () => ({ useMe: () => ({ homeSessionId: 'home1' }) }));
vi.mock('../lib/api', () => ({
  listAgentSessions: vi.fn(),
  killAgentSession: vi.fn().mockResolvedValue(undefined),
}));
const mk = (over: Partial<AgentSession>): AgentSession => ({
  id: 'x', deviceId: 'macbook-pro', kind: 'agent', title: 'x', cwd: null, status: 'idle', createdAt: Date.now(), ...over,
});

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('AgentSessions (이전 대화)', () => {
  it('lists the device conversations only (no coding tasks), newest first, and opens one on tap', async () => {
    vi.mocked(listAgentSessions).mockResolvedValue([
      mk({ id: 'a', title: '사진 찾기', createdAt: 2 }), mk({ id: 't', title: '코딩', repo: 'o/r', createdAt: 3 }), mk({ id: 'home1', title: '홈 대화', createdAt: 4 }), mk({ id: 'b', title: '렌더 걸기', createdAt: 1 }),
    ]);
    const onOpen = vi.fn();
    render(<AgentSessions device="macbook-pro" onOpen={onOpen} />);
    expect(await screen.findByText('사진 찾기')).toBeInTheDocument();
    expect(screen.queryByText('코딩')).toBeNull();
    expect(screen.queryByText('홈 대화')).toBeNull();
    const titles = screen.getAllByText(/찾기|걸기/).map((e) => e.textContent);
    expect(titles).toEqual(['사진 찾기', '렌더 걸기']);
    await userEvent.click(screen.getByText('렌더 걸기'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
  });

  it('지우기 removes one', async () => {
    vi.mocked(listAgentSessions).mockResolvedValue([mk({ id: 'a', title: '사진 찾기' })]);
    render(<AgentSessions device="macbook-pro" onOpen={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: '사진 찾기 지우기' }));
    expect(killAgentSession).toHaveBeenCalledWith('a');
  });

  it('says so when there are none', async () => {
    vi.mocked(listAgentSessions).mockResolvedValue([]);
    render(<AgentSessions device="macbook-pro" onOpen={() => {}} />);
    expect(await screen.findByText('아직 나눈 대화가 없어요.')).toBeInTheDocument();
  });
});
