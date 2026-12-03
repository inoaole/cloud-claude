import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getChangedFiles: vi.fn(), killAgentSession: vi.fn(),
  ApiError: class extends Error { constructor(public status: number, public body: unknown) { super(String(status)); } },
}));
vi.mock('../lib/api', () => api);
const chatProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock('./AgentChat', () => ({ AgentChat: (p: Record<string, unknown>) => { chatProps.last = p; return <div>task chat</div>; } }));
import { TaskScreen } from './TaskScreen';
import type { AgentSession, Device } from '../lib/api';

const Where = () => <div>AT {useLocation().pathname}</div>;
const S = (over: Partial<AgentSession> = {}): AgentSession => ({
  id: 's1', deviceId: 'workspace', kind: 'agent', title: 'README 다듬기', cwd: '/home/ccworker/work/golf-ai-x', status: 'idle',
  createdAt: Date.now() - 3 * 60_000, repo: 'inoaole/golf-ai', baseSha: 'a'.repeat(40), ...over,
});
const D: Device = { id: 'workspace', label: '작업 공간', os: 'linux', isHub: true, status: 'online', reason: null, detail: null, character: { kind: 'acorn', color: 'natural' } };
const show = (session = S(), onTerminal = vi.fn()) => render(
  <MemoryRouter initialEntries={['/machines/workspace?session=s1']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/machines/:id" element={<TaskScreen session={session} device={D} onTerminal={onTerminal} />} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => { api.getChangedFiles.mockReset(); api.killAgentSession.mockReset(); });

describe('TaskScreen', () => {
  it('heads with the title and repo · device · elapsed; the chat speaks as the acorn with steps', () => {
    show();
    expect(screen.getByText('README 다듬기')).toBeInTheDocument();
    expect(screen.getByText('golf-ai · 작업 공간 · ~3분')).toBeInTheDocument();
    expect(chatProps.last).toMatchObject({ avatar: { kind: 'acorn', color: 'natural' }, steps: true, placeholder: '이 작업에 한마디' });
  });

  it('Final: 바뀐 파일 보기 is there from the start; while the folder is being made it says so', async () => {
    api.getChangedFiles.mockRejectedValue(new api.ApiError(409, { error: 'no_folder' }));
    show(S({ baseSha: null }));
    await userEvent.click(screen.getByRole('button', { name: '바뀐 파일 보기' }));
    expect(await screen.findByText('작업 폴더를 준비하는 중이에요.')).toBeInTheDocument();
  });

  it('바뀐 파일 보기 lists files with their counts and the rest as 외 N개', async () => {
    api.getChangedFiles.mockResolvedValue({ total: 2, files: [{ path: 'README.md', ins: 2, del: 1 }] });
    show();
    await userEvent.click(screen.getByRole('button', { name: '바뀐 파일 보기' }));
    expect(await screen.findByText('README.md')).toBeInTheDocument();
    expect(screen.getByText('+2 −1')).toBeInTheDocument();
    expect(screen.getByText('외 1개')).toBeInTheDocument();
  });

  it('a gone folder says so', async () => {
    api.getChangedFiles.mockRejectedValue(new api.ApiError(410, { error: 'gone' }));
    show();
    await userEvent.click(screen.getByRole('button', { name: '바뀐 파일 보기' }));
    expect(await screen.findByText('작업 폴더가 없어요.')).toBeInTheDocument();
  });

  it('작업 지우기 asks first, then deletes and goes to the code tab', async () => {
    api.killAgentSession.mockResolvedValue(undefined);
    show();
    await userEvent.click(screen.getByRole('button', { name: '더 보기' }));
    await userEvent.click(screen.getByRole('button', { name: '작업 지우기' }));
    expect(api.killAgentSession).not.toHaveBeenCalled();
    expect(screen.getByText('지우면 하던 일을 멈추고 작업 폴더도 지워요.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '지우기' }));
    expect(api.killAgentSession).toHaveBeenCalledWith('s1');
    expect(await screen.findByText('AT /code')).toBeInTheDocument();
  });

  it('터미널 열기 asks the parent for the terminal', async () => {
    const onTerminal = vi.fn();
    show(S(), onTerminal);
    await userEvent.click(screen.getByRole('button', { name: '터미널 열기' }));
    expect(onTerminal).toHaveBeenCalled();
  });
});
