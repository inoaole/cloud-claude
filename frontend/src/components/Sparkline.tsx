import styles from './Sparkline.module.css';

const SIZES = { hero: { w: 316, h: 46, pad: 4, r: 3.5 }, row: { w: 50, h: 22, pad: 2, r: 2 } };

/** A trend line (mockup .l5 / .spk). Missing days break the line; a dashed baseline sits at the
    first known value; the last point gets a dot when that day is known. Fewer than two known
    points draw nothing — numbers alone (spec 8). */
export function Sparkline({ values, size }: { values: (number | null)[]; size: 'hero' | 'row' }) {
  const known = values.filter((v): v is number => v != null);
  if (known.length < 2) return null;
  const { w, h, pad, r } = SIZES[size];
  const min = Math.min(...known);
  const max = Math.max(...known);
  const x = (i: number) => (values.length === 1 ? w / 2 : pad + (i * (w - 2 * pad)) / (values.length - 1));
  const y = (v: number) => (max === min ? h / 2 : pad + ((max - v) * (h - 2 * pad)) / (max - min));
  const segments: string[] = [];
  let cur = '';
  values.forEach((v, i) => {
    if (v == null) { if (cur) segments.push(cur); cur = ''; return; }
    cur += `${cur ? ' L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
  });
  if (cur) segments.push(cur);
  const first = known[0];
  const lastKnown = known[known.length - 1];
  const trend = lastKnown > first ? 'up' : lastKnown < first ? 'down' : 'flat';
  const last = values[values.length - 1];
  return (
    <svg
      className={`${styles.spk} ${styles[size]} ${styles[trend]}`}
      data-trend={trend}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden
    >
      <path className={styles.base} d={`M0 ${y(first).toFixed(1)}H${w}`} />
      {segments.map((d) => <path key={d} data-part="line" className={styles.line} d={d} />)}
      {last != null && <circle cx={x(values.length - 1)} cy={y(last)} r={r} />}
    </svg>
  );
}
