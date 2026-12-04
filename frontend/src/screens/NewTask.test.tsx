import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listProjects: vi.fn(), createTask: vi.fn(),
  ApiError: class extends Error { constructor(public status: number, public body: unknown) { super(String(status)); } },
}));
vi.mock('../lib/api', () => api);
import { NewTask } from './NewTask';

const Where = () => <div>AT {useLocation().pathname}{useLocation().search}</div>;
const show = () => render(
  <MemoryRouter initialEntries={['/code/new']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes><Route path="/code/new" element={<NewTask />} /><Route path="*" element={<Where />} /></Routes>
  </MemoryRouter>,
);
const P = [
  { device: 'workspace', deviceLabel: '작업 공간', repo: 'o/api-server', name: 'api-server' },
  { device: 'workspace', deviceLabel: '작업 공간', repo: 'o/cloud', name: 'cloud' },
];

beforeEach(() => {
  api.listProjects.mockReset();
  api.createTask.mockReset();
  api.listProjects.mockResolvedValue({ projects: P });
});

describe('NewTask', () => {
  it('shows 프로젝트 찾는 중이에요 while loading, then lists projects with their device', async () => {
    api.listProjects.mockReturnValue(new Promise(() => {}));
    show();
    expect(screen.getByText('프로젝트 찾는 중이에요')).toBeInTheDocument();
  });

  it('lists repos by name with owner/repo under it', async () => {
    show();
    expect(await screen.findByRole('radio', { name: /api-server.*o\/api-server/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /cloud.*o\/cloud/ })).toBeInTheDocument();
  });

  it('a hub without a GitHub token says so', async () => {
    api.listProjects.mockImplementation(async () => { throw new api.ApiError(503, { error: 'no_github_token' }); });
    show();
    expect(await screen.findByText('허브에 GitHub 토큰이 없어요.')).toBeInTheDocument();
  });

  it('올리기 is on by default; 지우기 and 설치하기 are always blocked', async () => {
    show();
    const push = await screen.findByRole('switch', { name: '올리기' });
    expect(push).toBeChecked();
    expect(screen.getAllByText('항상 막아요')).toHaveLength(2);
    expect(screen.getByText('지우기')).toBeInTheDocument();
    expect(screen.getByText('설치하기')).toBeInTheDocument();
  });

  it('맡기기 is disabled until there is text and a project', async () => {
    const user = userEvent.setup();
    show();
    const go = screen.getByRole('button', { name: '맡기기' });
    expect(go).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: '할 말' }), '로그인 테스트 고쳐줘');
    expect(go).toBeDisabled();
    await user.click(await screen.findByRole('radio', { name: /api-server/ }));
    expect(go).toBeEnabled();
  });

  it('submit calls createTask and opens the task', async () => {
    const user = userEvent.setup();
    api.createTask.mockResolvedValue({ id: 'task0001', deviceId: 'workspace' });
    show();
    await user.type(screen.getByRole('textbox', { name: '할 말' }), '고쳐줘');
    await user.click(await screen.findByRole('radio', { name: /api-server/ }));
    await user.click(screen.getByRole('switch', { name: '올리기' }));
    await user.click(screen.getByRole('button', { name: '맡기기' }));
    expect(api.createTask).toHaveBeenCalledWith({ device: 'workspace', repo: 'o/api-server', text: '고쳐줘', askPush: false });
    expect(await screen.findByText('AT /machines/workspace?session=task0001')).toBeInTheDocument();
  });

  it('a failed create keeps the text and says 맡기지 못했어요', async () => {
    const user = userEvent.setup();
    api.createTask.mockImplementation(async () => { throw new Error('down'); });
    show();
    await user.type(screen.getByRole('textbox', { name: '할 말' }), '고쳐줘');
    await user.click(await screen.findByRole('radio', { name: /api-server/ }));
    await user.click(screen.getByRole('button', { name: '맡기기' }));
    expect(await screen.findByText('맡기지 못했어요. 다시 해 주세요.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '할 말' })).toHaveValue('고쳐줘');
  });

  it('a failed project search says so', async () => {
    api.listProjects.mockImplementation(async () => { throw new Error('down'); });
    show();
    expect(await screen.findByText('프로젝트를 찾지 못했어요.')).toBeInTheDocument();
  });
});

describe('NewTask — reasons', () => {
  it('Final: no workspace on the hub says so', async () => {
    api.listProjects.mockImplementation(async () => { throw new api.ApiError(503, { error: 'no_workspace' }); });
    show();
    expect(await screen.findByText('허브에 작업 공간이 없어요.')).toBeInTheDocument();
  });

  const submit = async () => {
    const user = userEvent.setup();
    show();
    await user.type(screen.getByRole('textbox', { name: '할 말' }), '고쳐줘');
    await user.click(await screen.findByRole('radio', { name: /api-server/ }));
    await user.click(screen.getByRole('button', { name: '맡기기' }));
  };

  it('an error from an old hub (409 busy) falls back to the plain message, no busy wording (0.18.0)', async () => {
    api.createTask.mockImplementation(async () => { throw new api.ApiError(409, { error: 'busy' }); });
    await submit();
    expect(await screen.findByText('맡기지 못했어요. 다시 해 주세요.')).toBeInTheDocument();
    expect(screen.queryByText(/다른 작업이 돌고 있어요/)).toBeNull();
  });

  it('two taps before the screen updates send one task', async () => {
    const user = userEvent.setup();
    api.createTask.mockReturnValue(new Promise(() => {}));
    show();
    await user.type(screen.getByRole('textbox', { name: '할 말' }), '고쳐줘');
    await user.click(await screen.findByRole('radio', { name: /api-server/ }));
    const go = screen.getByRole('button', { name: '맡기기' });
    act(() => { go.click(); go.click(); });
    expect(api.createTask).toHaveBeenCalledTimes(1);
  });
});
