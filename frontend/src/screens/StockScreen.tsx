import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Composer } from '../components/Composer';
import { IconBack } from '../components/icons';
import { LineChart } from '../components/LineChart';
import { Screen } from '../components/Screen';
import { getStock, getStockChart, type Period, type StockChart, type StockDetail } from '../lib/api';
import { money, pct, signedMoney, type Cur } from '../lib/stocks';
import styles from './StockScreen.module.css';

const PERIODS: [Period, string][] = [['1w', '1주'], ['1m', '1달'], ['3m', '3달'], ['1y', '1년']];
const tone = (n: number | null | undefined) => (n == null || n === 0 ? '' : n > 0 ? styles.up : styles.dn);

/** One stock (mockup screen 3): price, today, the line with the average cost dashed, what I hold and
    the briefing's rule, then quick asks into "AI에게 묻기". */
export function StockScreen() {
  const { symbol = '' } = useParams();
  const sym = symbol.toUpperCase();
  const navigate = useNavigate();
  const cur: Cur = localStorage.getItem('stocks.cur') === 'usd' ? 'usd' : 'krw';
  const [d, setD] = useState<StockDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [period, setPeriod] = useState<Period>('1m');
  const [line, setLine] = useState<StockChart | null>(null);
  const [text, setText] = useState('');

  useEffect(() => {
    let alive = true;
    getStock(sym).then((r) => { if (alive) setD(r); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [sym]);
  useEffect(() => {
    let alive = true;
    getStockChart(sym, period).then((c) => { if (alive) setLine(c); }).catch(() => { if (alive) setLine(null); });
    return () => { alive = false; };
  }, [sym, period]);

  const ask = (t: string) => { if (t.trim()) navigate(`/stocks/${sym}/ask`, { state: { text: t.trim() } }); };
  const main: Cur = cur === 'krw' && d?.price.krw != null ? 'krw' : 'usd';
  const down = (d?.today.rate ?? 0) < 0;

  return (
    <Screen>
      <header className={styles.bar}>
        <button type="button" className={styles.rb} aria-label="뒤로" onClick={() => navigate(-1)}><IconBack /></button>
        <div className={styles.mid}><b>{sym}</b><span>{[d?.name, d?.market].filter(Boolean).join(' · ')}</span></div>
        <span className={styles.rbGap} />
      </header>
      <div className={styles.body}>
        {failed && <p className={styles.hint}>토스에서 이 종목을 받지 못했어요</p>}
        {d && (
          <>
            <section className={styles.hero}>
              <div className={styles.v}>{d.price[main] != null ? money(d.price[main]!, main) : '못 받음'}</div>
              {main === 'krw' && d.price.usd != null && <div className={styles.sub}>{money(d.price.usd, 'usd')}</div>}
              {d.today.usd != null && d.today.rate != null && (
                <span className={`${styles.chg} ${d.today.rate >= 0 ? styles.chgUp : styles.chgDn}`}>
                  <b className={tone(d.today.rate)}>{`${signedMoney(d.today.usd, 'usd', 2)} (${pct(d.today.rate)})`}</b><span>오늘</span>
                </span>
              )}
            </section>
            <div className={styles.chart}>
              <LineChart values={(line?.points ?? []).map((p) => p.close)} base={line?.base ?? null} baseLabel={line?.base != null ? `평단 ${money(line.base, 'usd', 2)}` : undefined} />
              <div className={styles.per}>
                {PERIODS.map(([p, label]) => (
                  <button key={p} type="button" className={p === period ? styles.on : ''} aria-pressed={p === period} onClick={() => setPeriod(p)}>{label}</button>
                ))}
              </div>
            </div>
            {(d.held || d.rule) && (
              <div className={styles.card}>
                {d.held && <div className={styles.cardTitle}>내 보유</div>}
                {d.held && <div className={styles.kv}><span>보유</span><b>{d.held.quantity}주</b></div>}
                {d.held && d.held.value[main] != null && <div className={styles.kv}><span>평가금액</span><b>{money(d.held.value[main]!, main, main === 'usd' ? 2 : undefined)}</b></div>}
                {d.held && d.held.pnl.usd != null && d.held.pnl.rate != null && (
                  <div className={styles.kv}><span>내 손익</span><b className={tone(d.held.pnl.rate)}>{`${signedMoney(d.held.pnl.usd, 'usd', 0)} (${pct(d.held.pnl.rate)})`}</b></div>
                )}
                {d.rule && <div className={styles.kv}><span>정해둔 선</span><b>{[d.rule.rule, d.rule.action].filter(Boolean).join(' → ')}</b></div>}
              </div>
            )}
            <div className={styles.qr}>
              {[down ? '왜 떨어졌어?' : '왜 올랐어?', '관련 뉴스', '더 사도 될까?'].map((q) => (
                <button key={q} type="button" className={styles.q} onClick={() => ask(q)}>{q}</button>
              ))}
            </div>
          </>
        )}
      </div>
      <Composer value={text} onChange={setText} onSubmit={() => ask(text)} ready placeholder={`${sym}에 대해 묻기`} ariaLabel="질문" sendLabel="묻기" />
    </Screen>
  );
}
