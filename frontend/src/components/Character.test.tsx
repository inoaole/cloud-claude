import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Character } from './Character';

const svgs = (c: HTMLElement) => [...c.querySelectorAll('svg')];

describe('Character', () => {
  it('draws the chosen face', () => {
    const { container: work } = render(<Character face="work" color="butter" size={64} />);
    expect(work.querySelector('path[d="M59 82h8"]')).not.toBeNull();
    const { container: sleep } = render(<Character face="sleep" color="butter" size={64} />);
    expect(sleep.querySelector('path[d="M42 67q5 4.500 10 0M68 67q5 4.500 10 0"]')).not.toBeNull();
    expect(sleep.querySelectorAll('ellipse[fill="#17181B"][rx="5.200"]')).toHaveLength(0); // eyes closed
  });

  it('fills the body with the chosen color', () => {
    const { container } = render(<Character color="mint" size={64} />);
    const body = container.querySelector('[data-part="body"]')!;
    const id = body.getAttribute('fill')!.match(/url\(#(.+)\)/)![1];
    const grad = container.querySelector(`[id="${id}"]`)!;
    expect([...grad.querySelectorAll('stop')].map((s) => s.getAttribute('stop-color'))).toEqual(['#E2FAEE', '#8FDDB6', '#45AA7C']);
  });

  it('two characters on one screen do not share gradient ids', () => {
    const { container } = render(<><Character color="sky" size={30} /><Character color="sky" size={30} /></>);
    const ids = [...container.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is labelled when it speaks for the assistant, hidden otherwise', () => {
    render(<Character color="butter" size={64} label="자비스" />);
    expect(screen.getByRole('img', { name: '자비스' })).toBeInTheDocument();
    const { container } = render(<Character color="butter" size={30} />);
    expect(svgs(container)[0]).toHaveAttribute('aria-hidden', 'true');
  });

  it('sizes to 64 × 66 in the header', () => {
    const { container } = render(<Character color="butter" size={64} />);
    expect(svgs(container)[0]).toHaveAttribute('width', '64');
    expect(svgs(container)[0]).toHaveAttribute('height', '66');
  });
});
