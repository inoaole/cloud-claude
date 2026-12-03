// Tab glyphs — distinct inline SVGs (design-review: no more identical squares).
// stroke/fill: currentColor so the TabBar's active/inactive color drives them.
import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

const base = {
  width: 24,
  height: 24,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

/** Today — a sun/day marker. */
export function IconToday(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
    </svg>
  );
}

/** Timeline — stacked rows. */
export function IconTimeline(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M8 6h12M8 12h12M8 18h12" />
      <circle cx="3.5" cy="6" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="18" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Projects — a folder. */
export function IconProjects(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />
    </svg>
  );
}

/** Machines — a terminal prompt. */
export function IconMachines(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M7 9l3 3-3 3M13 15h4" />
    </svg>
  );
}

/** Settings — a gear. */
export function IconSettings(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.2 7l1.9 1.1M17.9 15.9l1.9 1.1M4.2 17l1.9-1.1M17.9 8.1l1.9-1.1" />
    </svg>
  );
}

/** Market — a rising line over a baseline. Deliberately not a candlestick:
    this screen is a briefing to read, not a chart to trade off. */
export function IconMarket(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M3.5 19.5h17" />
      <path d="M5 15.5l4.5-5 3.5 3 5.5-6.5" />
      <path d="M18.5 7v3.2M18.5 7h-3.2" />
    </svg>
  );
}

/** Trailing-edge disclosure chevron for the Cell component. */
export function IconChevron(props: IconProps) {
  return (
    <svg {...base} width={18} height={18} {...props}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

// ── Companion line icons (DESIGN.md: 22 grid, stroke 1.9, round caps and joins) ──
// Copied from the approved mockup's <symbol>s. Parts with className="f" fill when the
// active tab sets `.on .f { fill: currentColor }`.
const line = {
  width: 22,
  height: 22,
  viewBox: '0 0 22 22',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export const IconChat = (p: IconProps) => (
  <svg {...line} {...p}><path className="f" d="M11 3.500c4.400 0 8 3 8 6.800s-3.600 6.800-8 6.800c-.9 0-1.800-.1-2.600-.4L4.500 18.500l.9-3.400C4 13.900 3 12.200 3 10.300c0-3.800 3.600-6.800 8-6.800z" /></svg>
);
export const IconTerm = (p: IconProps) => (
  <svg {...line} {...p}><rect x="3" y="4" width="16" height="14" rx="3.500" /><path d="M7 9l2.600 2L7 13M12.200 13.200h3" /></svg>
);
export const IconChart = (p: IconProps) => (
  <svg {...line} {...p}><path d="M3.500 15.500 8 10.800l3.300 2.900L17 6.500" /><circle className="f" cx="17.500" cy="6" r="1.600" /></svg>
);
export const IconMe = (p: IconProps) => (
  <svg {...line} {...p}><circle className="f" cx="11" cy="7.600" r="3.300" /><path className="f" d="M4.500 18.200a6.500 6.500 0 0 1 13 0z" /></svg>
);
export const IconMenu = (p: IconProps) => (<svg {...line} {...p}><path d="M6 8.500h10M6 13.500h10" /></svg>);
export const IconBell = (p: IconProps) => (
  <svg {...line} {...p}><path d="M6 15.500V10a5 5 0 0 1 10 0v5.500l1.500 1.500h-13zM9.500 18.500a1.700 1.700 0 0 0 3 0" /></svg>
);
export const IconPlus = (p: IconProps) => (<svg {...line} {...p}><path d="M11 5v12M5 11h12" /></svg>);
export const IconUp = (p: IconProps) => (<svg {...line} {...p}><path d="M11 17.500V5M5.500 10.500 11 5l5.500 5.500" /></svg>);
export const IconChev = (p: IconProps) => (<svg {...line} {...p}><path d="M8.500 5 14.500 11l-6 6" /></svg>);
export const IconBack = (p: IconProps) => (<svg {...line} {...p}><path d="M13.500 5 7.500 11l6 6" /></svg>);
export const IconMore = (p: IconProps) => (
  <svg {...line} {...p}><circle cx="5.500" cy="11" r="1.200" fill="currentColor" /><circle cx="11" cy="11" r="1.200" fill="currentColor" /><circle cx="16.500" cy="11" r="1.200" fill="currentColor" /></svg>
);
export const IconPush = (p: IconProps) => (<svg {...line} {...p}><path d="M11 14.500V4.500M6.500 9 11 4.500 15.500 9M5 18h12" /></svg>);
export const IconLock = (p: IconProps) => (
  <svg {...line} {...p}><rect x="5" y="10" width="12" height="8.500" rx="2.500" /><path d="M8 10V7.500a3 3 0 0 1 6 0V10" /></svg>
);
export const IconMoon = (p: IconProps) => (<svg {...line} {...p}><path d="M17.500 12.800A7 7 0 1 1 9.200 4.500a5.400 5.400 0 0 0 8.300 8.300z" /></svg>);
export const IconMac = (p: IconProps) => (
  <svg {...line} {...p}><rect x="3.500" y="4" width="15" height="10.500" rx="2" /><path d="M8 18h6M11 14.500V18" /></svg>
);
export const IconCheck = (p: IconProps) => (
  <svg {...line} viewBox="0 0 12 12" strokeWidth={2.6} {...p}><path d="M2.500 6.200 5 8.600l4.500-5" /></svg>
);
export const IconStop = (p: IconProps) => (<svg {...line} {...p}><rect x="7" y="7" width="8" height="8" rx="1.600" fill="currentColor" stroke="none" /></svg>);
export const IconAlert = (p: IconProps) => (<svg {...line} viewBox="0 0 12 12" strokeWidth={2.4} {...p}><path d="M6 2.800v3.800M6 9.100v.1" /></svg>);
