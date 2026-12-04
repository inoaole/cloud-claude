import { type RefObject, useRef } from 'react';
import { IconStop, IconUp } from './icons';
import styles from './Composer.module.css';

interface ComposerProps {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  ready: boolean;
  placeholder: string;
  ariaLabel: string;
  /** When busy, the round button becomes Stop → onStop. */
  busy?: boolean;
  onStop?: () => void;
  /** Accessible names of the round button. */
  sendLabel?: string;
  stopLabel?: string;
  inputRef?: RefObject<HTMLInputElement>;
}

/** The white 52px pill: text field and one round black button (send, or stop while busy).
    No + and no mic: a button that does nothing is a lie (stage 2 plan). */
export function Composer({ value, onChange, onSubmit, ready, placeholder, ariaLabel, busy, onStop, sendLabel = 'Send', stopLabel = 'Stop', inputRef }: ComposerProps) {
  const internal = useRef<HTMLInputElement>(null);
  const ref: RefObject<HTMLInputElement> = inputRef ?? internal;
  return (
    <form className={styles.composer} onSubmit={(e) => { e.preventDefault(); onSubmit(); ref.current?.focus(); }}>
      <input
        ref={ref}
        className={styles.input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false}
        enterKeyHint="send" aria-label={ariaLabel}
      />
      {/* While busy with text typed it sends (the hub keeps it for after this turn); empty, it stops. */}
      {busy && !value.trim()
        ? <button type="button" className={styles.go} onClick={onStop} aria-label={stopLabel}><IconStop /></button>
        : <button type="submit" className={styles.go} disabled={!value.trim() || !ready} aria-label={sendLabel}><IconUp /></button>}
    </form>
  );
}
