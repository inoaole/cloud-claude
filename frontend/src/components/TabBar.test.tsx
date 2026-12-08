import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { TabBar } from './TabBar';

const at = (path: string) => render(
  <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><TabBar /></MemoryRouter>,
);

describe('TabBar', () => {
  it('shows five icon-only tabs named 대화, 코드, 주식, 판정, 나 and marks the current one', () => {
    at('/stocks');
    const links = screen.getAllByRole('link');
    expect(links.map((l) => l.getAttribute('aria-label'))).toEqual(['대화', '코드', '주식', '판정', '나']);
    expect(links.map((l) => l.textContent)).toEqual(['', '', '', '', '']); // icon only
    expect(screen.getByRole('link', { name: '주식' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: '대화' })).not.toHaveAttribute('aria-current');
  });

  it('home is current only on /, not on every path', () => {
    at('/me');
    expect(screen.getByRole('link', { name: '대화' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: '나' })).toHaveAttribute('aria-current', 'page');
  });
});
