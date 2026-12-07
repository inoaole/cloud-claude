import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Verdicts } from './Verdicts';
import { qosInbox } from '../lib/api';

vi.mock('../lib/api', () => ({ qosInbox: vi.fn(), qosShow: vi.fn() }));

describe('Verdicts', () => {
  it('lists pending and audit items and shows the halt mark', async () => {
    vi.mocked(qosInbox).mockResolvedValue({ halted: true, pending: [{ id: 'p1', action: 'accept_claim', subject: 'NVDA', blind: true }], audit: [{ id: 'a1', action: 'accept_claim', subject: 'TSMC' }] });
    render(<MemoryRouter><Verdicts /></MemoryRouter>);
    expect(await screen.findByText('NVDA')).toBeInTheDocument();
    expect(screen.getByText('TSMC')).toBeInTheDocument();
    expect(screen.getByText('판정 대기')).toBeInTheDocument();
    expect(screen.getByText('감사 표본')).toBeInTheDocument();
    expect(screen.getByText('정지됨')).toBeInTheDocument();
  });
});
