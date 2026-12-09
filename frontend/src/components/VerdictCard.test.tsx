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
  params: {}, evidence_ids: [], blind: true, stage: 'decide', claim, names: { NVDA: 'NVIDIA', TSMC: 'TSMC Corp' }, ...over,
});
const plain = (): QosShow => blind({ blind: false, params: { name: 'ACME' }, evidence_ids: ['ev1'], claim: undefined });
const show = (d: QosShow) => render(<MemoryRouter><VerdictCard data={d} /></MemoryRouter>);

beforeEach(() => { decide.mockReset(); });

describe('VerdictCard', () => {
  it('reads the claim as a sentence with names, tag, hints and a source link', () => {
    show(blind({ claim: { ...claim, relation: 'raises_demand_for', direction: 'denies', modality: 'forecast' } }));
    expect(screen.getByText(/NVIDIA → TSMC Corp의 수요를 늘린다/)).toBeInTheDocument();
    expect(screen.getByText('전망')).toBeInTheDocument();
    expect(screen.getByText('부정')).toBeInTheDocument();
    expect(screen.getByText(/AI의 판정은 누른 뒤에 보입니다/)).toBeInTheDocument();
    expect(screen.getByText(/같은 얘기지만 방향이 반대/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '원문 보기' });
    expect(link).toHaveAttribute('href', 'https://e.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(screen.queryByText('NVDA')).toBeNull();
  });

  it('explains what each verdict button means', () => {
    show(blind());
    for (const hint of [
      '문장이 이 주장을 그대로 말함',
      '같은 얘기지만 방향이 반대(늘어남↔줄어듦, 그렇다↔아니다)',
      '문장에 이런 말이 없음',
      '사실·전망·의견 어느 주장도 아님(머리말·법적 고지·질문·가정형 위험)',
    ]) expect(screen.getByText(hint, { exact: false })).toBeInTheDocument();
  });

  it.each(['http://e.com', 'javascript:alert(1)', 'data:text/html,x'])('renders no source link on a claim card for %s', (url) => {
    show(blind({ claim: { ...claim, document_url: url } }));
    expect(screen.getByText('인용 문장')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows create_entity as name / kind / aliases without evidence ids', () => {
    show(blind({
      blind: false, claim: undefined, evidence_ids: ['ev1'],
      proposal: { ...blind().proposal, action: 'create_entity' },
      params: { id: 'local:x', name: 'ACME', kind: 'Company', aliases: ['A', 'B'] },
    }));
    expect(screen.getByText('그래프가 다룰 대상에 이것을 추가할지 정하세요.')).toBeInTheDocument();
    expect(screen.getByText('기업')).toBeInTheDocument();
    expect(screen.getByText('A, B')).toBeInTheDocument();
    expect(screen.queryByText('ev1')).toBeNull();
    expect(screen.queryByText('local:x')).toBeNull();
  });

  describe('create_entity context', () => {
    const ctx = { quote: '엔비디아가 메모리를 샀다', claim: 'ent:nvda raises_demand_for ent:hbm', document_url: 'https://e.com/doc' };
    const entity = (context?: unknown): QosShow => blind({
      blind: false, claim: undefined, proposal: { ...blind().proposal, action: 'create_entity' },
      params: { name: 'ACME', kind: 'Company', aliases: [], ...(context === undefined ? {} : { context }) },
    });
    it('shows quote, claim and source link', () => {
      show(entity(ctx));
      expect(screen.getByText('엔비디아가 메모리를 샀다')).toBeInTheDocument();
      expect(screen.getByText('ent:nvda raises_demand_for ent:hbm')).toBeInTheDocument();
      expect(screen.getByText(/추가하면 아래 주장을 다시 뽑을 수 있습니다/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: '원문 보기' })).toHaveAttribute('href', 'https://e.com/doc');
    });
    it('tells how to judge a new entity', () => {
      show(entity(ctx));
      expect(screen.getByText(/이름이 있는 회사·기관·제품이면 추가, 일반적인 말이면 거절하세요\./)).toBeInTheDocument();
    });
    it('without context keeps the old ask line and no extras', () => {
      show(entity());
      expect(screen.getByText('그래프가 다룰 대상에 이것을 추가할지 정하세요.')).toBeInTheDocument();
      expect(screen.queryByText('나온 문장')).toBeNull();
      expect(screen.queryByRole('link')).toBeNull();
    });
    it('renders no link for a non-https document_url', () => {
      show(entity({ ...ctx, document_url: 'javascript:alert(1)' }));
      expect(screen.getByText('나온 문장')).toBeInTheDocument();
      expect(screen.queryByRole('link')).toBeNull();
    });
  });

  it('hides the verifier verdict until a button is pressed, then shows it', async () => {
    decide.mockResolvedValue({ state: 'applied', verifier_verdict: 'supported' });
    show(blind());
    expect(screen.queryByText(/ai:|verifier|검증/i)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '맞음' }));
    expect(await screen.findByText('검증 판정')).toBeInTheDocument();
    expect(screen.getByText('반영됨')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '목록으로' })).toHaveAttribute('href', '/stocks/verdicts');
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
