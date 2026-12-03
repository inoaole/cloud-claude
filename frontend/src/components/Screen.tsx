import { type ReactNode, useRef } from 'react';
import { usePinToVisualViewport } from '../lib/viewport';
import styles from './Screen.module.css';

/** A full screen with no tab bar (a stock, an ask), pinned to the visual viewport like the task screen. */
export function Screen({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  usePinToVisualViewport(ref);
  return <div className={styles.screen} ref={ref}>{children}</div>;
}
