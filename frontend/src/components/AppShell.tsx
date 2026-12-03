import { type ReactNode, useEffect, useRef } from 'react';
import { TabBar } from './TabBar';
import styles from './AppShell.module.css';

/** The viewport frame: [content / dock]. Each screen draws its own top. The dock (an optional
    composer above the tab pill) sits above the iOS home indicator through safe-area padding.
    `fill`: the content does not scroll itself — the child (the home chat) owns its scroll, and
    the shell follows the visual viewport so the composer stays above the iOS keyboard. */
export function AppShell({ children, dock, fill = false }: { children: ReactNode; dock?: ReactNode; fill?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!fill || !vv) return undefined;
    const apply = () => ref.current?.style.setProperty('--vvh', `${vv.height}px`);
    vv.addEventListener('resize', apply);
    apply();
    return () => vv.removeEventListener('resize', apply);
  }, [fill]);
  return (
    <div ref={ref} className={`${styles.shell} ${fill ? styles.fill : ''}`}>
      <main className={styles.content}>{children}</main>
      <div className={styles.dock}>
        {dock}
        <TabBar />
      </div>
    </div>
  );
}
