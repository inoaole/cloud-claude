import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VerdictCard } from './VerdictCard';
import type { QosShow } from '../lib/api';

const api = vi.hoisted(() => ({
  qosDecide: vi.fn(),
  ApiError: class extends Error { constructor(public status: number, public body: unknown) { super(String(status)); } },
}));
vi.mock('../lib/api', () => api);
const decide = api.qosDecide;

const claim = {
  id: 'c1', subject_id: 'NVDA', relation: 'supplies', object_id: 'TSMC', direction: 'asserts', modality: 'fact',
  said_by: 'x', quote: '인용 문장', published_at: '2026-01-01', document_url: 'https://e.com', excerpt: '발췌 문장',
};
const blind = (over: Partial<QosShow> = {}): QosShow => ({
  proposal: { id: 'prop:1', action: 'accept_claim', state: 'proposed', tier: 'approve', proposer: 'code', decided_by: null, reason: null, human_verdict: null },
  params: {}, evidence_ids: [], blind: true, stage: 'decide', claim, ...over,
});
const plain = (): QosShow => blind({ blind: false, params: { name: 'ACME' }, evidence_ids: ['ev1'], claim: undefined });
const show = (d: QosShow) => render(<MemoryRouter><VerdictCard data={d} /></MemoryRouter>);

beforeEach(() => { decide.mockReset(); });

describe('VerdictCard', () => {
  it('hides the verifier verdict until a button is pressed, then shows it', async () => {
    decide.mockResolvedValue({ state: 'applied', verifier_verdict: 'supported' });
    show(blind());
    expect(screen.queryByText(/ai:|verifier|검증/i)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '맞음' }));
    expect(await screen.findByText('검증 판정')).toBeInTheDocument();
    expect(decide).toHaveBeenCalledWith('prop:1', { verdict: 'supported', seconds: expect.any(Number), severe: false });
  });

  it('sends the pressed verdict with severe', async () => {
    decide.mockResolvedValue({ state: 'applied', verifier_verdict: 'supported' });
    show(blind());
    await userEvent.click(screen.getByLabelText('심각'));
    await userEvent.click(screen.getByRole('button', { name: '방향 틀림' }));
    expect(decide).toHaveBeenCalledWith('prop:1', { verdict: 'wrong_direction', seconds: expect.any(Number), severe: true });
  });

  it('clamps seconds to the hub limit when the card was left open', async () => {
    decide.mockResolvedValue({ state: 'applied', verifier_verdict: 'supported' });
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(0);
    show(blind());
    now.mockReturnValue(90_000_000);
    await userEvent.click(screen.getByRole('button', { name: '맞음' }));
    expect(decide).toHaveBeenCalledWith('prop:1', expect.objectContaining({ seconds: 86400 }));
    now.mockRestore();
  });

  it('draws no buttons when the excerpt is missing', () => {
    show(blind({ claim: { ...claim, excerpt: null } }));
    expect(screen.getByText('원문을 찾을 수 없어 판정할 수 없습니다')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says so on 409', async () => {
    decide.mockImplementation(async () => { throw new api.ApiError(409, {}); });
    show(blind());
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '근거 없음' }));
    expect(await screen.findByText('이미 처리된 항목입니다')).toBeInTheDocument();
  });

  it('will not reject without a reason, and approves with one tap', async () => {
    decide.mockResolvedValue({ state: 'applied' });
    show(plain());
    const reject = screen.getByRole('button', { name: '거절' });
    expect(reject).toBeDisabled();
    await userEvent.type(screen.getByLabelText('거절 이유'), '   ');
    expect(reject).toBeDisabled();
    expect(decide).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '승인' }));
    expect(decide).toHaveBeenCalledWith('prop:1', { approve: true });
  });
});
