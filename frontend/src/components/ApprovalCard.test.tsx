import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';

// A plain function, not vi.fn: vitest 2.1's spy leaves an unhandled rejection behind when a mocked
// call rejects, even though the card catches it.
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = () => new Promise(() => {});
vi.mock('../lib/api', () => ({ decideApproval: (...a: unknown[]) => { calls.push(a); return reply(); } }));
import { ApprovalCard, type ApprovalCardData } from './ApprovalCard';

const A: ApprovalCardData = { id: 'ap1', repo: 'api-server', branch: 'fix/login', device: 'mac', command: 'git push origin fix/login', status: 'pending', output: null };

beforeEach(() => { calls.length = 0; });

describe('ApprovalCard', () => {
  it('shows the fixed copy and two buttons while pending', () => {
    render(<ApprovalCard approval={A} />);
    expect(screen.getByText('api-server에 올리기')).toBeInTheDocument();
    expect(screen.getByText('fix/login · mac')).toBeInTheDocument();
    expect(screen.getByText('git push origin fix/login')).toBeInTheDocument();
    expect(screen.getByText('올리면 되돌릴 수 없어요.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '거절' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '허용' })).toBeInTheDocument();
  });

  it('allow calls decideApproval(id, true) and then shows 올렸어요', async () => {
    reply = async () => ({ ...A, sessionId: 's', deviceId: 'mac', createdAt: 1, status: 'done', output: '' });
    render(<ApprovalCard approval={A} />);
    await userEvent.click(screen.getByRole('button', { name: '허용' }));
    expect(calls).toEqual([['ap1', true]]);
    expect(await screen.findByText('올렸어요')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '허용' })).not.toBeInTheDocument();
  });

  it('deny calls decideApproval(id, false)', async () => {
    reply = async () => ({ ...A, sessionId: 's', deviceId: 'mac', createdAt: 1, status: 'denied', output: null });
    render(<ApprovalCard approval={A} />);
    await userEvent.click(screen.getByRole('button', { name: '거절' }));
    expect(calls).toEqual([['ap1', false]]);
    expect(await screen.findByText('거절했어요')).toBeInTheDocument();
  });

  it('a failed request says so and keeps the buttons', async () => {
    reply = async () => { throw new Error('net'); };
    render(<ApprovalCard approval={A} />);
    await userEvent.click(screen.getByRole('button', { name: '허용' }));
    expect(await screen.findByText('보내지 못했어요. 다시 눌러 주세요.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '허용' })).toBeInTheDocument();
  });

  it.each([
    ['running', null, '올리는 중이에요'],
    ['denied', null, '거절했어요'],
    ['failed', ' ! [rejected] main\nmore', '못 올렸어요: ! [rejected] main'],
    ['expired', null, '새 결과가 있어서 이 요청은 닫혔어요'],
  ] as const)('status %s shows its line and no buttons', (status, output, text) => {
    render(<ApprovalCard approval={{ ...A, status, output }} />);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText('올리면 되돌릴 수 없어요.')).not.toBeInTheDocument();
  });
});
