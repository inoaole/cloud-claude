import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Composer } from '../components/Composer';
import { IconBack } from '../components/icons';
import { Screen } from '../components/Screen';
import { askStock, listAllSessions, type AgentSession } from '../lib/api';
import { parseAnswer, type Answer } from '../lib/answer';
import { useMe } from '../lib/me';
import { AgentChat } from './AgentChat';
import bar from './StockScreen.module.css';
import styles from './AskScreen.module.css';


/** The answer card (mockup screen 4): the conclusion, numbered reasons, news that opens the original. */
function AnswerCard({ a }: { a: Answer }) {
  return (
    <div className={styles.card}>
      <p className={styles.lead}>{a.lead}</p>
      {a.reasons.length > 0 && <div className={styles.h}>이유</div>}
      {a.reasons.map((r, i) => <div key={i} className={styles.why}><b>{i + 1}</b><span>{r}</span></div>)}
      {a.news.length > 0 && <div className={styles.h}>관련 뉴스</div>}
      {a.news.map((n) => (
        <a key={n.url} className={styles.nw} href={n.url} target="_blank" rel="noopener noreferrer">
          <span className={styles.tile} aria-hidden>
            <svg viewBox="0 0 22 22"><rect x="3.5" y="4" width="15" height="14" rx="3" /><path d="M7 8.5h8M7 11.5h8M7 14.5h5" /></svg>
          </span>
          <span className={styles.x}><b>{n.title}</b><span>{[n.source, n.at].filter(Boolean).join(' · ')}</span></span>
        </a>
      ))}
      {a.symbol && <Link className={styles.open} to={`/stocks/${a.symbol}`}>{a.symbol} 보기</Link>}
      <p className={styles.foot}>~ 뉴스 {a.news.length}건과 토스 시세로 요약했어요.</p>
    </div>
  );
}

const card = (text: string) => {
  const { card: a } = parseAnswer(text);
  return a ? <AnswerCard a={a} /> : null;
};

/** "AI에게 묻기" about one stock, or `find` (a ticker from a company name). The first question comes
    with the navigation; later ones are typed in the chat. One conversation per stock, no second agent. */
export function AskScreen() {
  const { symbol = '' } = useParams();
  const sym = symbol === 'find' ? 'find' : symbol.toUpperCase();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { color } = useMe();
  const q = params.get('q');
  const opening = (location.state as { text?: string } | null)?.text
    ?? (sym === 'find' && q ? `"${q}"의 미국 종목 코드를 찾아 줘.` : '');
  const title = sym === 'find' ? '종목 찾기' : `${sym} 묻기`;
  const [session, setSession] = useState<AgentSession | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const asked = useRef(false);
  const inFlight = useRef(false); // a double tap sends one ask

  const ask = async (t: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError('');
    try {
      setSession(await askStock(sym, t));
      setText('');
    } catch (e) {
      setError('물어보지 못했어요. 잠시 뒤에 다시 해 주세요.');
    } finally {
      inFlight.current = false;
    }
  };
  useEffect(() => {
    if (asked.current || !opening) return;
    asked.current = true; // once, also under StrictMode's double effect
    // Back or reload must not ask again: drop the question from the history entry (Final review I1).
    navigate(location.pathname, { replace: true, state: null });
    void ask(opening);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening]);

  // Opened with no question (지금 하는 일's link, or back later): show this stock's conversation.
  useEffect(() => {
    if (opening) return undefined;
    let alive = true;
    listAllSessions('stock').then((all) => {
      const mine = all.filter((s) => s.title === title && s.status !== 'error').sort((a, b) => b.createdAt - a.createdAt)[0];
      if (alive && mine) setSession((cur) => cur ?? mine);
    }).catch(() => { /* a fresh ask, as before */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title]);

  return (
    <Screen>
      <header className={bar.bar}>
        <button type="button" className={bar.rb} aria-label="뒤로" onClick={() => navigate(-1)}><IconBack /></button>
        <div className={bar.mid}><b>{title}</b><span>뉴스와 토스 시세를 봐요</span></div>
        <span className={bar.rbGap} />
      </header>
      {error && <p className={styles.note}>{error}</p>}
      <div className={styles.body}>
        {session ? (
          <AgentChat
            key={session.id} id={session.deviceId} sessionId={session.id} label={title} onStatus={() => {}}
            avatar={{ kind: 'sprout', color }} steps placeholder={`${sym === 'find' ? '찾을 회사' : sym}에 대해 더 묻기`}
            renderAssistant={card}
          />
        ) : (
          <div className={styles.fresh}>
            <div />
            <Composer value={text} onChange={setText} onSubmit={() => { if (text.trim()) void ask(text.trim()); }} ready
              placeholder={sym === 'find' ? '찾을 회사 이름' : `${sym}에 대해 묻기`} ariaLabel="질문" sendLabel="묻기" />
          </div>
        )}
      </div>
    </Screen>
  );
}
