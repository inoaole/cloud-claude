import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Character } from '../components/Character';
import { Sparkline } from '../components/Sparkline';
import { TopBar } from '../components/TopBar';
import { getMarketLatest, getMarketTrend, type Briefing, type MarketLatest } from '../lib/api';
import { useMe } from '../lib/me';
import { closeLabel, dayChange, daysBetween, holdings, remark, total, totalsByDay, type Trend } from '../lib/stocks';
import styles from './Stocks.module.css';

const usd = (n: number, digits = 2) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (n: number, text: string) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${text}`;
const pct = (r: number) => signed(r, `${Math.abs(r * 100).toFixed(1)}%`);
const tone = (n: number | null) => (n == null || n === 0 ? '' : n > 0 ? styles.up : styles.dn);
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** 주식 at a glance (mockup "STOCKS"): total, the assistant's remark, holdings with trend lines.
    Everything comes from the morning briefing; unknown stays unknown, old values say their age. */
export function Stocks() {
  const { color } = useMe();
  const [latest, setLatest] = useState<MarketLatest | null>(null);
  const [trend, setTrend] = useState<Trend>({ dates: [], prices: {} });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    getMarketLatest().then((l) => { if (alive) setLatest(l); }).catch(() => { if (alive) setFailed(true); });
    getMarketTrend(30).then((t) => { if (alive) setTrend(t); }).catch(() => { /* lines are optional */ });
    return () => { alive = false; };
  }, []);

  // A failed run is news about the generator, not prices: show the last good briefing instead.
  const todayFailed = latest?.briefing?.status === 'failed';
  const shown: Briefing | undefined = todayFailed ? latest?.last : latest?.briefing ?? latest?.last;
  const hs = shown ? holdings(shown.watchlist_checks) : [];
  const sum = total(hs);
  // A partial total cannot be compared with a complete one: no change pill while any price is missing.
  const change = latest?.briefing && !todayFailed && sum.missing === 0 ? dayChange(trend, hs) : null;
  const status = failed ? '허브에 못 붙었어요'
    : !latest ? '…'
    : shown ? closeLabel(shown.date, localDate())
    : todayFailed ? '브리핑 실패'
    : latest.state === 'pending' ? '브리핑 기다리는 중' : '브리핑 안 옴';
  const notice = todayFailed ? '오늘 브리핑이 실패했어요' : latest?.state === 'pending' ? '06:30에 와요' : latest?.state === 'missing' ? '오늘 브리핑이 안 왔어요' : '';

  return (
    <>
      <TopBar title="주식" right={<span className={styles.pill}><i className={styles.dotGray} />{status}</span>} />

      <section className={styles.hero}>
        <div className={styles.k}>내 주식</div>
        {notice && <div className={styles.notice}>{notice}</div>}
        {sum.value != null && (
          <div className={styles.v} data-testid="total">
            <span className={styles.tilde}>~</span><sup>$</sup>{usd(sum.value, 0)}
          </div>
        )}
        {sum.missing > 0 && <div className={styles.missing}>{sum.missing}개 못 받음</div>}
        {change && (
          <span className={`${styles.chg} ${tone(change.amount)}`} data-testid="change">
            {signed(change.amount, `$${usd(Math.abs(change.amount), 0)}`)} ({Math.abs(change.rate * 100).toFixed(1)}%)
            <span>~추정</span>
          </span>
        )}
        <Sparkline values={totalsByDay(trend, hs)} size="hero" />
      </section>

      {shown && (
        <div className={styles.say}>
          <Character color={color} size={30} />
          <p className={styles.bubble}>{remark(shown.watchlist_checks, Math.max(0, daysBetween(shown.date, localDate())))}</p>
        </div>
      )}

      {hs.length > 0 && (
        <div className={styles.card}>
          {hs.map((h) => (
            <div key={h.ticker} className={styles.row}>
              <div className={styles.x}>
                <b>{h.ticker}</b>
                <span>{h.quantity}주 · 평단 ${usd(h.avgCost)}</span>
              </div>
              <Sparkline values={trend.prices[h.ticker] ?? []} size="row" />
              <div className={styles.z}>
                {h.price == null ? (
                  <><b className={styles.unknown}>—</b><span className={styles.unknownText}>못 받음</span></>
                ) : (
                  <><b>${usd(h.price)}</b>{h.changeRate != null && <span className={tone(h.changeRate)}>{pct(h.changeRate)}</span>}</>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className={styles.more}>
        <Link to="/stocks/briefing" className={styles.q}>오늘 브리핑</Link>
      </div>
    </>
  );
}
