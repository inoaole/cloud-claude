import type { ReactNode } from 'react';
import styles from './TopBar.module.css';

/** Tab screens: a 27px title on the left and one round action or status pill on the right. */
export function TopBar({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <header className={styles.top}>
      <h1 className={styles.ttl}>{title}</h1>
      {right}
    </header>
  );
}
