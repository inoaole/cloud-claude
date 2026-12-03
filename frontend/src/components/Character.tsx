// The assistant: a round body with a sprout, drawn as in the approved mockup
// (docs/superpowers/specs/2026-12-03-companion-mockup.html, defs + draw()). Shaded vector, three
// faces, five colors. It appears only where the assistant speaks or is being configured.
import { useId } from 'react';
import styles from './Character.module.css';

export type CharacterColor = 'butter' | 'sky' | 'mint' | 'peach' | 'lilac';
export type CharacterFace = 'smile' | 'work' | 'sleep';
export const CHARACTER_COLORS: CharacterColor[] = ['butter', 'sky', 'mint', 'peach', 'lilac'];

const STOPS: Record<CharacterColor, [string, string, string]> = {
  butter: ['#FFF4C7', '#FFD961', '#EDA428'],
  sky: ['#E6F0FF', '#9CC2FF', '#5A8BE6'],
  mint: ['#E2FAEE', '#8FDDB6', '#45AA7C'],
  peach: ['#FFE7DD', '#FFAE92', '#EC7656'],
  lilac: ['#F1EAFF', '#C3AEFF', '#8B6FE4'],
};

const BLOB = 'M60 22c28 0 46 19 46 47 0 25-19 41-46 41S14 94 14 69c0-28 18-47 46-47z';
const SPROUT = 'M57 25c-4-10 2-18 13-19 1 10-4 17-11 20z';
const INK = '#17181B';
const BLUSH = '#FF6B6B';

function Face({ face }: { face: CharacterFace }) {
  if (face === 'work') {
    return (
      <g>
        <g className={styles.eyes}>
          <ellipse cx="50" cy="69" rx="5.200" ry="7" fill={INK} /><ellipse cx="76" cy="69" rx="5.200" ry="7" fill={INK} />
          <circle cx="51.500" cy="66" r="1.900" fill="#fff" /><circle cx="77.500" cy="66" r="1.900" fill="#fff" />
        </g>
        <ellipse cx="38" cy="81" rx="6" ry="3.400" fill={BLUSH} opacity=".28" /><ellipse cx="88" cy="81" rx="6" ry="3.400" fill={BLUSH} opacity=".28" />
        <path d="M59 82h8" fill="none" stroke={INK} strokeWidth="2.600" strokeLinecap="round" />
      </g>
    );
  }
  if (face === 'sleep') {
    return (
      <g>
        <path d="M42 67q5 4.500 10 0M68 67q5 4.500 10 0" fill="none" stroke={INK} strokeWidth="2.600" strokeLinecap="round" />
        <ellipse cx="36" cy="78" rx="6" ry="3.600" fill={BLUSH} opacity=".28" /><ellipse cx="84" cy="78" rx="6" ry="3.600" fill={BLUSH} opacity=".28" />
        <ellipse cx="60" cy="80" rx="2.600" ry="2" fill={INK} />
      </g>
    );
  }
  return (
    <g>
      <g className={styles.eyes}>
        <ellipse cx="47" cy="66" rx="5.200" ry="7.400" fill={INK} /><ellipse cx="73" cy="66" rx="5.200" ry="7.400" fill={INK} />
        <circle cx="49" cy="62.500" r="2" fill="#fff" /><circle cx="75" cy="62.500" r="2" fill="#fff" />
      </g>
      <ellipse cx="36" cy="79" rx="6" ry="3.600" fill={BLUSH} opacity=".32" /><ellipse cx="84" cy="79" rx="6" ry="3.600" fill={BLUSH} opacity=".32" />
      <path d="M55 79q5 5 10 0" fill="none" stroke={INK} strokeWidth="2.600" strokeLinecap="round" />
    </g>
  );
}

export function Character({ face = 'smile', color, size, label, className }: {
  face?: CharacterFace;
  color: CharacterColor;
  size: number;
  label?: string;
  className?: string;
}) {
  // Several characters share a screen: every defs id must be unique (useId → safe for url(#…)).
  const uid = `ch${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const g = `${uid}-g`, soft = `${uid}-s`, soft2 = `${uid}-s2`, clip = `${uid}-c`;
  const [c0, c1, c2] = STOPS[color];
  return (
    <svg
      className={className}
      width={size}
      height={Math.round((size * 124) / 120)}
      viewBox="0 0 120 124"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <defs>
        <radialGradient id={g} cx="36%" cy="28%" r="82%">
          <stop offset="0" stopColor={c0} /><stop offset=".5" stopColor={c1} /><stop offset="1" stopColor={c2} />
        </radialGradient>
        <filter id={soft} x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="3" /></filter>
        <filter id={soft2} x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="2.4" /></filter>
        <clipPath id={clip}><path d={BLOB} /></clipPath>
      </defs>
      <ellipse cx="60" cy="116" rx="27" ry="5" fill="#0B1220" opacity=".16" filter={`url(#${soft})`} />
      <path d={SPROUT} fill={`url(#${g})`} />
      <path data-part="body" d={BLOB} fill={`url(#${g})`} />
      <g clipPath={`url(#${clip})`}>
        <ellipse cx="62" cy="108" rx="44" ry="16" fill="#000" opacity=".10" filter={`url(#${soft})`} />
        <ellipse cx="40" cy="43" rx="16" ry="9" fill="#fff" opacity=".6" transform="rotate(-30 40 43)" filter={`url(#${soft2})`} />
      </g>
      <Face face={face} />
    </svg>
  );
}
