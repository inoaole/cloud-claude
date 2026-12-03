import { type RefObject, useEffect } from 'react';

/** Pin a `position: fixed` screen to the visual viewport: `--vvh` is its height and `--vvt` its top.
    When the iOS keyboard opens, the visual viewport shrinks and may slide down the page; following
    both keeps the header and the composer in view instead of letting the page scroll away. */
export function usePinToVisualViewport(ref: RefObject<HTMLElement>, enabled = true): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!enabled || !vv) return undefined;
    const apply = () => {
      ref.current?.style.setProperty('--vvh', `${vv.height}px`);
      ref.current?.style.setProperty('--vvt', `${vv.offsetTop}px`);
    };
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    apply();
    return () => { vv.removeEventListener('resize', apply); vv.removeEventListener('scroll', apply); };
  }, [ref, enabled]);
}
