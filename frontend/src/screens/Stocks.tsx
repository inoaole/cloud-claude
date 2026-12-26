import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Character } from '../components/Character';
import { IconChev } from '../components/icons';
import { LineChart } from '../components/LineChart';
import { TopBar } from '../components/TopBar';
import {
  getMarketLatest, getStockChart, qosInbox, getStocksOverview, searchStocks,
  type MarketLatest, type Period, type StockChart, type StockHit, type StocksOverview,
} from '../lib/api';
import { useMe } from '../lib/me';
import { daysBetween, money, pct, remark, signedMoney, type Cur } from '../lib/stocks';
import styles from './Stocks.module.css';

const PERIODS: [Period, string][] = [['1w', '1주'], ['1m', '1달'], ['3m', '3달'], ['1y', '1년']];
const CUR_KEY = 'stocks.cur';
const tone = (n: number | null | undefined) => (n == null || n === 0 ? '' : n > 0 ? styles.up : styles.dn);
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hhmm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const tile = (sym: string) => sym.replace(/[^A-Z]/g, '').slice(0, 2);

/** 주식 (spec 2026-12-04-stocks-toss, mockup screens 1–2): the Toss account in 원 or $, total P&L and
    today named, a line with no holes, search, the holdings. The briefing still gives the remark. */
export function Stocks() {
  const { color } = useMe();
  const [cur, setCur] = useState<Cur>(() => (localStorage.getItem(CUR_KEY) === 'usd' ? 'usd' : 'krw'));
  const [ov, setOv] = useState<StocksOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [period, setPeriod] = useState<Period>('1m');
  const [line, setLine] = useState<StockChart | null>(null);
  const [latest, setLatest] = useState<MarketLatest | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<StockHit[] | null>(null);
  const [waiting, setWaiting] = useState(0);

  useEffect(() => {
    let alive = true;
    qosInbox().then((i) => { if (alive) setWaiting(i.pending.length + i.audit.length); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => getStocksOverview().then((o) => { if (alive) { setOv(o); setFailed(false); } }).catch(() => { if (alive) setFailed(true); });
    load();
    // ponytail: refreshes every minute while visible, market open or not; Toss caches 20 s anyway.
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60_000);
    getMarketLatest().then((l) => { if (alive) setLatest(l); }).catch(() => {});
    return () => { alive = false; clearInterval(t); };
  }, []);
  useEffect(() => {
    let alive = true;
    getStockChart('portfolio', period).then((c) => { if (alive) setLine(c); }).catch(() => { if (alive) setLine(null); });
    return () => { alive = false; };
  }, [period]);
  useEffect(() => {
    const query = q.trim();
    if (!query) { setHits(null); return undefined; }
    let alive = true;
    const t = setTimeout(() => { searchStocks(query).then((r) => { if (alive) setHits(r); }).catch(() => { if (alive) setHits([]); }); }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);

  const pick = (c: Cur) => { setCur(c); localStorage.setItem(CUR_KEY, c); };
  const toss = ov?.source === 'toss' ? ov : null;
  const fx = toss?.fx.usdKrw ?? null;
  const shown = latest?.briefing?.status === 'failed' ? latest?.last : latest?.briefing ?? latest?.last;
  const other: Cur = cur === 'krw' ? 'usd' : 'krw';
  const conv = (usd: number) => (cur === 'krw' && fx != null ? usd * fx : usd);
  const lineCur: Cur = cur === 'krw' && fx != null ? 'krw' : 'usd';

  return (
    <>
      <TopBar title="주식" right={(
        <span className={styles.seg} role="group" aria-label="통화">
          <button type="button" className={cur === 'krw' ? styles.on : ''} aria-pressed={cur === 'krw'} onClick={() => pick('krw')}>원</button>
          <button type="button" className={cur === 'usd' ? styles.on : ''} aria-pressed={cur === 'usd'} onClick={() => pick('usd')}>$</button>
        </span>
      )} />

      <label className={styles.find}>
        <svg className={styles.ic} viewBox="0 0 22 22" aria-hidden><circle cx="10" cy="10" r="6.5" /><path d="M15 15l4 4" /></svg>
        <input type="search" aria-label="종목 검색" placeholder="종목 검색" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {!hits && (
        <div className={styles.card}>
          <Link to="/stocks/research" className={styles.row}>
            <span className={styles.x}><b>리서치 보고서</b></span>
            <IconChev className={styles.ic} />
          </Link>
        </div>
      )}
      {waiting > 0 && !hits && (
        <div className={styles.card}>
          <Link to="/stocks/verdicts" className={styles.row}><span className={styles.x}><b>판정 대기 {waiting}건</b></span></Link>
        </div>
      )}
      {hits && (
        <div className={styles.card}>
          {hits.map((h) => (
            <Link key={h.symbol} to={`/stocks/${h.symbol}`} className={styles.row}>
              <span className={styles.tk}>{tile(h.symbol)}</span>
              <span className={styles.x}><b>{h.name}</b><span>{h.symbol}{h.held ? ' · 보유 중' : ''}</span></span>
            </Link>
          ))}
          {hits.length === 0 && (
            <Link to={`/stocks/find/ask?q=${encodeURIComponent(q.trim())}`} className={styles.row}>
              <span className={styles.x}><b>{`AI에게 "${q.trim()}" 찾아 달라고 하기`}</b></span>
            </Link>
          )}
        </div>
      )}

      {failed && !ov && <p className={styles.notice}>허브에 연결하지 못했어요</p>}
      {ov?.source === 'briefing' && (
        <p className={styles.notice}>토스에 연결하지 못했어요<span>{ov.date ? ` · ${ov.date} 브리핑 기준` : ''}</span></p>
      )}

      {toss && (
        <>
          <section className={styles.hero}>
            <div className={styles.k}>내 주식 평가금액</div>
            {toss.total.value[cur] != null && <div className={styles.v} data-testid="total">{money(toss.total.value[cur]!, cur, 0)}</div>}
            <div className={styles.sub}>
              {toss.total.value[other] != null ? money(toss.total.value[other]!, other, 0) : '못 받음'}
              {fx != null && ` · 1달러 ${Math.round(fx).toLocaleString('en-US')}원`}
            </div>
          </section>
          <div className={styles.two}>
            <div>
              <div className={styles.label}>총 손익 <em>원금 대비</em></div>
              {toss.total.pnl[cur] != null ? <div className={`${styles.n} ${tone(toss.total.pnl[cur])}`}>{signedMoney(toss.total.pnl[cur]!, cur, 0)}</div> : <div className={styles.n}>못 받음</div>}
              {toss.total.pnl.rate != null && <div className={`${styles.r} ${tone(toss.total.pnl.rate)}`}>{pct(toss.total.pnl.rate)}</div>}
            </div>
            <div>
              <div className={styles.label}>오늘</div>
              {toss.total.today[cur] != null ? <div className={`${styles.n} ${tone(toss.total.today[cur])}`}>{signedMoney(toss.total.today[cur]!, cur, 0)}</div> : <div className={styles.n}>못 받음</div>}
              {toss.total.today.rate != null && <div className={`${styles.r} ${tone(toss.total.today.rate)}`}>{pct(toss.total.today.rate)}</div>}
            </div>
          </div>
          <div className={styles.chart}>
            <LineChart
              values={(line?.points ?? []).map((p) => conv(p.close))}
              base={line?.base != null ? conv(line.base) : null}
              baseLabel={line?.base != null ? `원금 ${money(conv(line.base), lineCur, 0)}` : undefined}
            />
            <div className={styles.per}>
              {PERIODS.map(([p, label]) => (
                <button key={p} type="button" className={p === period ? styles.on : ''} aria-pressed={p === period} onClick={() => setPeriod(p)}>{label}</button>
              ))}
            </div>
          </div>
          <div className={styles.meta}><i />토스 기준 · {hhmm(toss.asOf)} · ~ 지금 수량 기준 그래프</div>
        </>
      )}

      {shown && (
        <div className={styles.say}>
          <Character color={color} size={30} />
          <p className={styles.bubble}>{remark(shown.watchlist_checks, Math.max(0, daysBetween(shown.date, localDate())))}</p>
        </div>
      )}

      {ov && ov.holdings.length > 0 && (
        <>
          <div className={styles.lab}>내 종목</div>
          <div className={styles.card}>
            {ov.holdings.map((h) => {
              const price = cur === 'krw' && h.price.krw != null ? money(h.price.krw, 'krw') : h.price.usd != null ? money(h.price.usd, 'usd') : null;
              return (
                <Link key={h.symbol} to={`/stocks/${h.symbol}`} className={styles.row}>
                  <span className={styles.tk}>{tile(h.symbol)}</span>
                  <span className={styles.x}>
                    <b>{h.symbol}</b>
                    <span>{h.quantity ?? '?'}주{h.avgCost != null ? ` · 평단 ${money(h.avgCost, 'usd', 2)}` : ''}</span>
                  </span>
                  <span className={styles.z}>
                    {price ? <b>{price}</b> : <b className={styles.unknown}>못 받음</b>}
                    {h.today.rate != null && <span className={`${styles.tg} ${h.today.rate >= 0 ? styles.tgUp : styles.tgDn}`}>{pct(h.today.rate)}</span>}
                    {h.total.rate != null && <span className={styles.t}>총 {pct(h.total.rate)}</span>}
                  </span>
                </Link>
              );
            })}
          </div>
        </>
      )}

      <div className={styles.more}>
        <Link to="/stocks/briefing" className={styles.q}>오늘 브리핑</Link>
      </div>
    </>
  );
}
