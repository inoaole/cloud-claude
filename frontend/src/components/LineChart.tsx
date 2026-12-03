import styles from './LineChart.module.css';

/** The stock line (mockup .chart): one series, a dashed base line (cost or average cost) with its
    label, colored up or down by where it ends against the base. No points → nothing drawn. */
export function LineChart({ values, base, baseLabel }: { values: number[]; base: number | null; baseLabel?: string }) {
  if (values.length < 2) return <div className={styles.empty} aria-hidden />;
  const W = 300, H = 92, PAD = 6;
  const all = base != null ? [...values, base] : values;
  const min = Math.min(...all), max = Math.max(...all);
  const y = (v: number) => (max === min ? H / 2 : PAD + ((max - v) * (H - 2 * PAD)) / (max - min));
  const x = (i: number) => (i * W) / (values.length - 1);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const last = values[values.length - 1];
  const up = last >= (base ?? values[0]);
  const by = base != null ? y(base) : null;
  return (
    <svg className={`${styles.chart} ${up ? styles.up : styles.dn}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="가격 그래프">
      {by != null && <path className={styles.base} d={`M0 ${by.toFixed(1)}H${W}`} />}
      <path className={styles.line} d={d} vectorEffect="non-scaling-stroke" />
      <circle cx={W} cy={y(last)} r="3.5" className={styles.dot} />
      {by != null && baseLabel && <text x={W} y={by > H - 14 ? by - 5 : by + 12} textAnchor="end" className={styles.label}>{baseLabel}</text>}
    </svg>
  );
}
