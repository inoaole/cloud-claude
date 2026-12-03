import type { ReactNode } from 'react';
import { TabBar } from './TabBar';
import styles from './AppShell.module.css';

/** The viewport frame: a 100dvh grid of [scrollable content / dock]. Each screen draws its own
    top. The dock (an optional composer above the tab pill) sits above the iOS home indicator
    through safe-area padding — the iPhone 16 Pro fix carried over. */
export function AppShell({ children, dock }: { children: ReactNode; dock?: ReactNode }) {
  return (
    <div className={styles.shell}>
      <main className={styles.content}>{children}</main>
      <div className={styles.dock}>
        {dock}
        <TabBar />
      </div>
    </div>
  );
}
