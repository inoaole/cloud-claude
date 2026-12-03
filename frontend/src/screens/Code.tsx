import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { IconAlert, IconCheck, IconChev, IconLock, IconPlus, IconTerm } from '../components/icons';
import { TopBar } from '../components/TopBar';
import { getMe, listAllSessions, listApprovals, type AgentSession } from '../lib/api';
import styles from './Code.module.css';

const where = (s: AgentSession) => [s.repo ? s.repo.split('/')[1] : s.cwd?.split('/').filter(Boolean).pop(), s.deviceId].filter(Boolean).join(' · ');
const open = (s: AgentSession) => `/machines/${encodeURIComponent(s.deviceId)}?session=${encodeURIComponent(s.id)}`;

/** Four slots, green for added lines and gray for removed, like a diff stat. */
export function diffBars({ ins, del }: { ins: number; del: number }): ('add' | 'del')[] {
  const add = ins + del === 0 ? 0 : Math.round((4 * ins) / (ins + del));
  return [0, 1, 2, 3].map((i) => (i < add ? 'add' : 'del'));
}

const minutes = (s: AgentSession, now: number) => (s.turnStartedAt ? ` · ~${Math.max(1, Math.round((now - s.turnStartedAt) / 60_000))}분` : '');

function when(ms: number, now: number): string {
  const d = new Date(ms);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (same(d, yesterday)) return '어제';
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 코드: every task handed to any device (mockup "CODE"). A task waiting for a push approval comes
    first; running ones are cards with their last terminal lines; the rest are rows with the diff
    stat. A failed last result never looks done. */
export function Code() {
  const [all, setAll] = useState<AgentSession[] | null>(null);
  const [homeId, setHomeId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState<Set<string>>(new Set());
  // The home conversation is the assistant itself, not a handed-over task. Its id is fetched
  // with the list: it may have been created after the app loaded.
  const sessions = all && all.filter((s) => s.id !== homeId);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    const load = () => {
      // Nothing to see while the app is in the background; coming back reloads at once.
      if (document.visibilityState === 'hidden') return;
      setNow(Date.now());
      listApprovals('pending')
        .then((l) => { if (alive) setAsking(new Set(l.map((a) => a.sessionId))); })
        .catch(() => { if (alive) setAsking(new Set()); });
      getMe().then((m) => { if (alive) setHomeId(m.homeSessionId ?? null); }).catch(() => {});
      listAllSessions()
        .then((l) => { if (alive) { setAll(l); setFailed(false); } })
        .catch(() => { if (alive) setFailed(true); });
    };
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    load();
    const t = setInterval(load, 30_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  const ask = (sessions ?? []).filter((s) => asking.has(s.id));
  const running = (sessions ?? []).filter((s) => s.status === 'running' && !asking.has(s.id));
  const rest = (sessions ?? []).filter((s) => s.status !== 'running' && !asking.has(s.id));

  return (
    <>
      <TopBar title="코드" right={<Link to="/code/new" className={styles.add} aria-label="새 작업"><IconPlus /></Link>} />
      {failed && !sessions && <p className={styles.empty}>목록을 받지 못했어요.</p>}
      {failed && sessions && <p className={styles.empty}>목록을 새로 받지 못했어요. 아래는 마지막으로 받은 것이에요.</p>}
      {!failed && sessions?.length === 0 && <p className={styles.empty}>맡긴 일이 아직 없어요.</p>}

      {ask.length > 0 && (
        <section aria-label="확인이 필요해요">
          <h2 className={styles.lab}>확인이 필요해요</h2>
          {ask.map((s) => (
            <Link key={s.id} to={open(s)} className={`${styles.card} ${styles.ask}`}>
              <span className={styles.head}>
                <span className={styles.tile}><IconLock /></span>
                <span className={styles.x}><b>{s.title}</b><span>{where(s)}{minutes(s, now)}</span></span>
                <IconChev className={styles.cv} />
              </span>
              <span className={styles.pill}>올리기 전에 물어보고 있어요</span>
            </Link>
          ))}
        </section>
      )}

      {running.length > 0 && (
        <section aria-label="하는 중">
          <h2 className={styles.lab}>하는 중</h2>
          {running.map((s) => (
            <Link key={s.id} to={open(s)} className={`${styles.card} ${styles.job}`}>
              <span className={styles.head}>
                <span className={styles.tile}><IconTerm /></span>
                <span className={styles.x}>
                  <b>{s.title}</b>
                  <span>{where(s)}{minutes(s, now)}</span>
                </span>
                <IconChev className={styles.cv} />
              </span>
              {s.preview && s.preview.length > 0 && (
                <span className={styles.term} data-testid="term">
                  {s.preview.map((l, i) => <span key={i} className={styles.tl}>{l}</span>)}
                </span>
              )}
            </Link>
          ))}
        </section>
      )}

      {rest.length > 0 && (
        <section aria-label="끝난 일">
          <h2 className={styles.lab}>끝난 일</h2>
          <div className={`${styles.card} ${styles.rows}`}>
            {rest.map((s) => (
              <Link key={s.id} to={open(s)} className={styles.row}>
                {s.lastResultOk === true && <span className={styles.ck} data-mark="ok"><IconCheck /></span>}
                {s.lastResultOk === false && <span className={`${styles.ck} ${styles.bad}`} data-mark="failed"><IconAlert /></span>}
                {s.lastResultOk == null && <span className={`${styles.ck} ${styles.none}`} data-mark="none" />}
                <span className={styles.x}>
                  <b>{s.title}</b>
                  <span>
                    {where(s)}
                    {s.lastResultOk === false && <> · <em className={styles.failed}>실패했어요</em></>}
                    {s.diff && s.diff.files > 0 && (
                      <> · 파일 {s.diff.files}개<i className={styles.df} aria-label={`+${s.diff.ins} −${s.diff.del}`}>
                        {diffBars(s.diff).map((b, i) => <i key={i} data-bar={b} className={b === 'add' ? styles.add1 : styles.del1} />)}
                      </i></>
                    )}
                  </span>
                </span>
                <span className={styles.v}>{when(s.turnStartedAt ?? s.createdAt, now)}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
