import { render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePinToVisualViewport } from './viewport';

class FakeVV extends EventTarget { height = 800; offsetTop = 0; }

function Pinned() {
  const ref = useRef<HTMLDivElement>(null);
  usePinToVisualViewport(ref);
  return <div data-testid="pinned" ref={ref} />;
}

afterEach(() => vi.unstubAllGlobals());

describe('usePinToVisualViewport', () => {
  it('follows the visual viewport height and top, and stops after unmount', () => {
    const vv = new FakeVV();
    vi.stubGlobal('visualViewport', vv);
    const { getByTestId, unmount } = render(<Pinned />);
    const el = getByTestId('pinned');
    expect(el.style.getPropertyValue('--vvh')).toBe('800px');
    vv.height = 450; vv.offsetTop = 120;
    vv.dispatchEvent(new Event('resize'));
    expect(el.style.getPropertyValue('--vvh')).toBe('450px');
    expect(el.style.getPropertyValue('--vvt')).toBe('120px');
    vv.offsetTop = 60;
    vv.dispatchEvent(new Event('scroll'));
    expect(el.style.getPropertyValue('--vvt')).toBe('60px');
    unmount();
    vv.offsetTop = 5;
    expect(() => vv.dispatchEvent(new Event('scroll'))).not.toThrow();
    expect(el.style.getPropertyValue('--vvt')).toBe('60px');
  });
});
