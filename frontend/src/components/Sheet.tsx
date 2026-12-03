import { type ReactNode, useEffect } from 'react';
import styles from './Sheet.module.css';

/** A bottom sheet over a scrim (in place of browser dialogs). Tap the scrim or press Escape to close. */
export function Sheet({ title, onClose, children }: { title?: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className={styles.scrim} onClick={onClose}>
      <div className={styles.sheet} role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <span className={styles.grab} aria-hidden />
        {title && <h2 className={styles.title}>{title}</h2>}
        {children}
      </div>
    </div>
  );
}
