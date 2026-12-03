import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { IconAlert, IconCheck, IconChev, IconPlus, IconTerm } from '../components/icons';
import { TopBar } from '../components/TopBar';
import { getMe, listAllSessions, type AgentSession } from '../lib/api';
import styles from './Code.module.css';

const where = (s: AgentSession) => [s.cwd?.split('/').filter(Boolean).pop(), s.deviceId].filter(Boolean).join(' · ');
const open = (s: AgentSession) => `/machines/${encodeURIComponent(s.deviceId)}?session=${encodeURIComponent(s.id)}`;

function when(ms: number, now: number): string {
  const d = new Date(ms);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (same(d, yesterday)) return '어제';
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 코드: every task handed to any device (mockup "CODE"). Running ones are cards; the rest are
    rows. A failed last result never looks done. Approvals and terminal previews come in stage 4. */
export function Code() {
  const [all, setAll] = useState<AgentSession[] | null>(null);
  const [homeId, setHomeId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // The home conversation is the assistant itself, not a handed-over task. Its id is fetched
  // with the list: it may have been created after the app loaded.
  const sessions = all && all.filter((s) => s.id !== homeId);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    const load = () => {
      getMe().then((m) => { if (alive) setHomeId(m.homeSessionId ?? null); }).catch(() => {});
      listAllSessions()
        .then((l) => { if (alive) { setAll(l); setFailed(false); } })
        .catch(() => { if (alive) setFailed(true); });
    };
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    load();
    const t = setInterval(() => { setNow(Date.now()); load(); }, 30_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  const running = (sessions ?? []).filter((s) => s.status === 'running');
  const rest = (sessions ?? []).filter((s) => s.status !== 'running');

  return (
    <>
      <TopBar title="코드" right={<Link to="/machines" className={styles.add} aria-label="새 작업"><IconPlus /></Link>} />
      {failed && !sessions && <p className={styles.empty}>목록을 받지 못했어요.</p>}
      {failed && sessions && <p className={styles.empty}>목록을 새로 받지 못했어요. 아래는 마지막으로 받은 것이에요.</p>}
      {!failed && sessions?.length === 0 && <p className={styles.empty}>맡긴 일이 아직 없어요.</p>}

      {running.length > 0 && (
        <section aria-label="하는 중">
          <h2 className={styles.lab}>하는 중</h2>
          {running.map((s) => (
            <Link key={s.id} to={open(s)} className={`${styles.card} ${styles.job}`}>
              <span className={styles.tile}><IconTerm /></span>
              <span className={styles.x}>
                <b>{s.title}</b>
                <span>{where(s)}{s.turnStartedAt ? ` · ~${Math.max(1, Math.round((now - s.turnStartedAt) / 60_000))}분` : ''}</span>
              </span>
              <IconChev className={styles.cv} />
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
                  <span>{where(s)}{s.lastResultOk === false && <> · <em className={styles.failed}>실패했어요</em></>}</span>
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
