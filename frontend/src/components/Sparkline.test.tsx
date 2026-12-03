import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Sparkline } from './Sparkline';

describe('Sparkline', () => {
  it('Review Focus 2: breaks the line at a missing day', () => {
    const { container } = render(<Sparkline values={[1, 2, null, 3, 4]} size="row" />);
    expect(container.querySelectorAll('path[data-part="line"]')).toHaveLength(2);
  });

  it('Review Focus 2: draws nothing with fewer than two points', () => {
    expect(render(<Sparkline values={[5]} size="hero" />).container.querySelector('svg')).toBeNull();
    expect(render(<Sparkline values={[null, 5, null]} size="row" />).container.querySelector('svg')).toBeNull();
  });

  it('colors by the first and last known value: up, down, flat', () => {
    const cls = (v: (number | null)[]) => render(<Sparkline values={v} size="row" />).container.querySelector('svg')!.getAttribute('data-trend');
    expect(cls([1, 2])).toBe('up');
    expect(cls([2, 1])).toBe('down');
    expect(cls([2, null, 2])).toBe('flat');
  });

  it('marks the last point only when the last day has a value', () => {
    expect(render(<Sparkline values={[1, 2]} size="row" />).container.querySelector('circle')).not.toBeNull();
    expect(render(<Sparkline values={[1, 2, null]} size="row" />).container.querySelector('circle')).toBeNull();
  });
});
