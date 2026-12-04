import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { Character, type CharacterFace } from '../components/Character';
import { IconBell, IconMenu } from '../components/icons';
import { NowSheet, useNow } from '../components/NowBar';
import { Sheet } from '../components/Sheet';
import { ApiError, freshHome, getHomeSession, listAllSessions, type AgentSession } from '../lib/api';
import { useMe } from '../lib/me';
import { AgentChat } from './AgentChat';
import type { Conn } from './DeviceConsole';
import styles from './Home.module.css';

const isNight = (d: Date) => d.getHours() >= 22 || d.getHours() < 6;
const NO_HUB = '허브 기기를 찾지 못했어요. devices.json을 확인해 주세요.';

type RunningTask = Pick<AgentSession, 'title' | 'turnStartedAt'>;

/** The line under the character: what runs right now, from the home chat and background tasks. */
export function doingLine({ homeBusy, tasks, now, night }: { homeBusy: boolean; tasks: RunningTask[]; now: number; night: boolean }) {
  if (homeBusy) return { text: '답을 찾는 중이에요', busy: true };
  if (tasks.length > 1) return { text: `작업 ${tasks.length}개 하는 중`, busy: true };
  if (tasks.length === 1) {
    const [t] = tasks;
    const mins = t.turnStartedAt ? ` · ~${Math.max(1, Math.round((now - t.turnStartedAt) / 60_000))}분` : '';
    return { text: `${t.title} 하는 중${mins}`, busy: true };
  }
  return { text: night ? '지금은 쉬는 중이에요' : '', busy: false };
}

/** Home is the conversation: the character with its name, one line on what it is doing, then the
    chat with the hub's agent. The composer sits in the dock above the tab pill. */
export function Home() {
  const { name, color } = useMe();
  const [session, setSession] = useState<AgentSession | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [nowOpen, setNowOpen] = useState(false);
  const jobs = useNow();
  const [all, setAll] = useState<AgentSession[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [conn, setConn] = useState<Conn>('connecting');
  const [attempt, setAttempt] = useState(0); // bumping it remounts the chat = a fresh connection

  useEffect(() => {
    let alive = true;
    getHomeSession()
      .then((s) => { if (alive) setSession(s); })
      .catch((err) => { if (alive) setError(err instanceof ApiError && err.status === 503 ? NO_HUB : '홈 대화를 열지 못했어요. 허브에 연결되는지 확인해 주세요.'); });
    return () => { alive = false; };
  }, []);

  // Background tasks, for the line and the face: on open, every 30 s, and when the app comes back.
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return; // coming back refreshes at once
      setNow(Date.now());
      listAllSessions().then((s) => { if (alive) setAll(s); }).catch(() => { /* keep the last list */ });
    };
    refresh();
    const t = setInterval(refresh, 30_000);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  const onBusy = useCallback((b: boolean) => setBusy(b), []);

  const night = isNight(new Date(now));
  // Until the home session is known it cannot be told apart from a task: count nothing yet.
  const tasks = session ? all.filter((s) => s.status === 'running' && s.id !== session.id) : [];
  const { text: doing, busy: working } = doingLine({ homeBusy: busy, tasks, now, night });
  const face: CharacterFace = working ? 'work' : night ? 'sleep' : 'smile';

  return (
    <AppShell fill>
      <header className={styles.hdr}>
        <Link to="/machines" className={styles.rb} aria-label="내 기기"><IconMenu /></Link>
        <button type="button" className={styles.who} aria-label={`${name} 메뉴`} onClick={() => setMenu(true)}>
          <Character face={face} color={color} size={64} label={name} />
          <span className={styles.nm}>{name}</span>
        </button>
        <Link to="/me#notifications" className={styles.rb} aria-label="알림"><IconBell /></Link>
      </header>
      {/* The doing line opens 지금 하는 일, as the bar above the tabs does on the other tabs. */}
      <button type="button" className={styles.doing} aria-live="polite" onClick={() => setNowOpen(true)}>
        {working && <i className={styles.dot} />}
        {doing}
      </button>
      {error && <p className={styles.error}>{error}</p>}
      {(conn === 'error' || conn === 'closed') && !error && (
        <p className={styles.error}>
          {conn === 'error' ? '허브에 연결하지 못했어요.' : '연결이 끊겼어요.'}{' '}
          <button type="button" className={styles.retry} onClick={() => { setConn('connecting'); setAttempt((n) => n + 1); }}>다시 연결</button>
        </p>
      )}
      {session && (
        <AgentChat
          key={attempt}
          id={session.deviceId}
          sessionId={session.id}
          label={name}
          onStatus={setConn}
          onBusy={onBusy}
        />
      )}
      {nowOpen && <NowSheet jobs={jobs} onClose={() => setNowOpen(false)} />}
      {menu && (
        <Sheet onClose={() => setMenu(false)}>
          {/* The hub starts the next turn as a fresh conversation; the chat on screen stays. */}
          <button type="button" className={styles.action} onClick={() => { setMenu(false); freshHome().catch(() => setError('새 대화를 시작하지 못했어요.')); }}>새 대화</button>
        </Sheet>
      )}
    </AppShell>
  );
}
