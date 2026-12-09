import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Verdicts } from './Verdicts';
import { qosInbox } from '../lib/api';

vi.mock('../lib/api', () => ({ qosInbox: vi.fn(), qosShow: vi.fn() }));

describe('Verdicts', () => {
  it('lists pending and audit items and shows the halt mark', async () => {
    vi.mocked(qosInbox).mockResolvedValue({ halted: true, pending: [
      { id: 'p1', action: 'accept_claim', subject: 'c1', blind: true, summary: { subject: 'NVIDIA', relation: 'raises_demand_for', object: 'Memory', modality: 'fact' } },
      { id: 'p2', action: 'create_entity', subject: 'local:x', blind: false, summary: { name: 'X Corp', kind: 'Company' } },
      { id: 'p3', action: 'retract_claim', subject: 'c9', blind: false, summary: {} },
    ], audit: [{ id: 'a1', action: 'accept_claim', subject: 'c2', summary: { subject: 'TSMC', relation: 'supplies', object: 'Apple', modality: 'fact' } }] });
    render(<MemoryRouter><Verdicts /></MemoryRouter>);
    expect(await screen.findByText('NVIDIA → Memory의 수요를 늘린다')).toBeInTheDocument();
    expect(screen.getByText('TSMC → Apple에 공급한다')).toBeInTheDocument();
    expect(screen.getByText('판정 대기')).toBeInTheDocument();
    expect(screen.getByText('감사 표본')).toBeInTheDocument();
    expect(screen.getByText('새 대상: X Corp (기업)')).toBeInTheDocument();
    expect(screen.getAllByText('주장 철회').length).toBe(2); // title fallback + subtitle
    expect(screen.getAllByText('주장 판정 · 눈가림').length).toBe(2);
    expect(screen.getByText('AI가 뽑은 주장이나 변경 제안이 내 결정을 기다립니다')).toBeInTheDocument();
    expect(screen.getByText('정지됨')).toBeInTheDocument();
  });

  it('opens a pending item under /stocks/verdicts', async () => {
    vi.mocked(qosInbox).mockResolvedValue({ pending: [
      { id: 'p1', action: 'accept_claim', subject: 'c1', blind: true, summary: { subject: 'NVIDIA', relation: 'raises_demand_for', object: 'Memory', modality: 'fact' } },
    ], audit: [] });
    const Where = () => <div>AT {useLocation().pathname}</div>;
    render(<MemoryRouter><Routes><Route path="/" element={<Verdicts />} /><Route path="*" element={<Where />} /></Routes></MemoryRouter>);
    await userEvent.click(await screen.findByText('NVIDIA → Memory의 수요를 늘린다'));
    expect(screen.getByText('AT /stocks/verdicts/p1')).toBeInTheDocument();
  });
});
