// The assistant: a round body with a sprout, drawn as in the approved mockup
// (docs/superpowers/specs/2026-12-03-companion-mockup.html, defs + draw()). Shaded vector, three
// faces, five colors. It appears only where the assistant speaks or is being configured.
import { useId } from 'react';
import styles from './Character.module.css';

export type CharacterColor = 'butter' | 'sky' | 'mint' | 'peach' | 'lilac';
export type CharacterFace = 'smile' | 'work' | 'sleep';
export const CHARACTER_COLORS: CharacterColor[] = ['butter', 'sky', 'mint', 'peach', 'lilac'];
/** The assistant is the sprout; the workers are the acorn (coding), the cloud and the bean (devices). */
export type CharacterKind = 'sprout' | 'acorn' | 'cloud' | 'bean';
/** The owner's five, plus `steel` (a device with no character of its own) and `natural` (the kind's own palette). */
export type WorkerColor = CharacterColor | 'steel' | 'natural';
export interface CharacterSpec { kind: CharacterKind; color: WorkerColor }
export const DEFAULT_WORKER: CharacterSpec = { kind: 'cloud', color: 'steel' };

type Stops = [string, string, string];
const STOPS: Record<CharacterColor | 'steel', Stops> = {
  steel: ['#EEF1F6', '#B4BDCC', '#6E7A90'],
  butter: ['#FFF4C7', '#FFD961', '#EDA428'],
  sky: ['#E6F0FF', '#9CC2FF', '#5A8BE6'],
  mint: ['#E2FAEE', '#8FDDB6', '#45AA7C'],
  peach: ['#FFE7DD', '#FFAE92', '#EC7656'],
  lilac: ['#F1EAFF', '#C3AEFF', '#8B6FE4'],
};

const BLOB = 'M60 22c28 0 46 19 46 47 0 25-19 41-46 41S14 94 14 69c0-28 18-47 46-47z';
const SPROUT = 'M57 25c-4-10 2-18 13-19 1 10-4 17-11 20z';

// The workers (approved in the visual companion, 2026-12-03). Same style as the assistant; each body
// carries its face shifted to fit (dx, dy) and, for the cloud, a wider view.
const KINDS: Record<CharacterKind, { body: string; natural: Stops; face: [number, number]; viewBox: string }> = {
  sprout: { body: BLOB, natural: ['#FFF4C7', '#FFD961', '#EDA428'], face: [0, 0], viewBox: '0 0 120 124' },
  acorn: { body: 'M60 30c27 0 44 20 44 46 0 24-18 36-44 36S16 100 16 76c0-26 17-46 44-46z', natural: ['#FFF1DC', '#F2C68E', '#C98A4B'], face: [0, 8], viewBox: '0 0 120 124' },
  cloud: {
    body: 'M32 108c-13 0-22-9-22-21 0-11 8-19 18-20 1-17 14-29 31-29 10 0 19 5 24 13 3-2 7-3 11-3 14 0 24 11 24 25v2c7 3 11 9 11 16 0 10-8 17-18 17z',
    natural: ['#FFFFFF', '#DCE6F5', '#9BB0CF'], face: [7, 8], viewBox: '-6 -2 134 128',
  },
  bean: { body: 'M60 18c26 0 42 22 42 52 0 27-17 42-42 42S18 97 18 70c0-30 16-52 42-52z', natural: ['#F3ECFF', '#C3AEFF', '#7F63D9'], face: [0, 0], viewBox: '0 0 120 124' },
};
const CAP = 'M13 56c0-24 21-40 47-40s47 16 47 40c0 5-3 7-8 7H21c-5 0-8-2-8-7z';
const CAP_LINES = 'M24 50q8-9 16 0M40 50q8-9 16 0M56 50q8-9 16 0M72 50q8-9 16 0M32 38q8-9 16 0M48 38q8-9 16 0M64 38q8-9 16 0';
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

export function Character({ kind = 'sprout', face = 'smile', color, size, label, className }: {
  kind?: CharacterKind;
  face?: CharacterFace;
  color: WorkerColor;
  size: number;
  label?: string;
  className?: string;
}) {
  // Several characters share a screen: every defs id must be unique (useId → safe for url(#…)).
  const uid = `ch${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const g = `${uid}-g`, soft = `${uid}-s`, soft2 = `${uid}-s2`, clip = `${uid}-c`, cap = `${uid}-k`, lens = `${uid}-l`;
  const k = KINDS[kind];
  const [c0, c1, c2] = color === 'natural' ? k.natural : STOPS[color];
  const [vx, , vw, vh] = k.viewBox.split(' ').map(Number);
  return (
    <svg
      className={className}
      width={size}
      height={Math.round((size * vh) / vw)}
      viewBox={k.viewBox}
      data-kind={kind}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <defs>
        <radialGradient id={g} cx="36%" cy="28%" r="82%">
          <stop offset="0" stopColor={c0} /><stop offset=".5" stopColor={c1} /><stop offset="1" stopColor={c2} />
        </radialGradient>
        {kind === 'acorn' && (
          <radialGradient id={cap} cx="40%" cy="20%" r="82%">
            <stop offset="0" stopColor="#D9A877" /><stop offset=".5" stopColor="#9A6A3F" /><stop offset="1" stopColor="#5E3A1E" />
          </radialGradient>
        )}
        {kind === 'bean' && (
          <radialGradient id={lens} cx="35%" cy="30%" r="82%">
            <stop offset="0" stopColor="#F4FBFF" /><stop offset=".5" stopColor="#A9DCF2" /><stop offset="1" stopColor="#4E9CC2" />
          </radialGradient>
        )}
        <filter id={soft} x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="3" /></filter>
        <filter id={soft2} x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="2.4" /></filter>
        <clipPath id={clip}><path d={k.body} /></clipPath>
      </defs>
      <ellipse cx={vx + vw / 2} cy="116" rx="27" ry="5" fill="#0B1220" opacity=".16" filter={`url(#${soft})`} />
      {kind === 'sprout' && <path d={SPROUT} fill={`url(#${g})`} />}
      <path data-part="body" d={k.body} fill={`url(#${g})`} />
      <g clipPath={`url(#${clip})`}>
        <ellipse cx="62" cy="108" rx="44" ry="16" fill="#000" opacity=".10" filter={`url(#${soft})`} />
        <ellipse cx="40" cy="43" rx="16" ry="9" fill="#fff" opacity=".6" transform="rotate(-30 40 43)" filter={`url(#${soft2})`} />
      </g>
      <g transform={k.face[0] || k.face[1] ? `translate(${k.face[0]} ${k.face[1]})` : undefined}><Face face={face} /></g>
      {kind === 'acorn' && (
        <g data-part="cap">
          <path d="M60 18c0-7 3-11 8-13" fill="none" stroke="#5E3A1E" strokeWidth="4" strokeLinecap="round" />
          <path d={CAP} fill={`url(#${cap})`} />
          <path d={CAP_LINES} fill="none" stroke="#4A2C14" strokeWidth="1.6" opacity=".35" strokeLinecap="round" />
          <ellipse cx="42" cy="28" rx="12" ry="5" fill="#fff" opacity=".35" transform="rotate(-15 42 28)" />
        </g>
      )}
      {kind === 'bean' && (
        <g data-part="goggles">
          <path d="M19 42q41-16 82 0" fill="none" stroke="#2E3440" strokeWidth="7" strokeLinecap="round" />
          <circle cx="45" cy="37" r="11" fill="#2E3440" /><circle cx="75" cy="37" r="11" fill="#2E3440" />
          <circle cx="45" cy="37" r="7.800" fill={`url(#${lens})`} /><circle cx="75" cy="37" r="7.800" fill={`url(#${lens})`} />
          <circle cx="42" cy="34" r="2.200" fill="#fff" /><circle cx="72" cy="34" r="2.200" fill="#fff" />
        </g>
      )}
    </svg>
  );
}
