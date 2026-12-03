import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { Character, type CharacterFace } from '../components/Character';
import { IconBell, IconMenu } from '../components/icons';
import { ApiError, getHomeSession, type AgentSession } from '../lib/api';
import { useMe } from '../lib/me';
import { AgentChat } from './AgentChat';
import type { Conn } from './DeviceConsole';
import styles from './Home.module.css';

const isNight = (d: Date) => d.getHours() >= 22 || d.getHours() < 6;
const NO_HUB = '허브 기기를 찾지 못했어요. devices.json을 확인해 주세요.';

/** Home is the conversation: the character with its name, one line on what it is doing, then the
    chat with the hub's agent. The composer sits in the dock above the tab pill. */
export function Home() {
  const { name, color } = useMe();
  const [session, setSession] = useState<AgentSession | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [conn, setConn] = useState<Conn>('connecting');
  const [attempt, setAttempt] = useState(0); // bumping it remounts the chat = a fresh connection

  useEffect(() => {
    let alive = true;
    getHomeSession()
      .then((s) => {
        if (!alive) return;
        setSession(s);
        if (s.status === 'running' && s.turnStartedAt) setStartedAt(s.turnStartedAt);
      })
      .catch((err) => { if (alive) setError(err instanceof ApiError && err.status === 503 ? NO_HUB : '홈 대화를 열지 못했어요. 허브에 연결되는지 확인해 주세요.'); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const onBusy = useCallback((b: boolean) => {
    setBusy(b);
    setStartedAt((prev) => (b ? prev ?? Date.now() : null));
  }, []);

  const night = isNight(new Date(now));
  const face: CharacterFace = busy ? 'work' : night ? 'sleep' : 'smile';
  const minutes = startedAt ? Math.max(1, Math.round((now - startedAt) / 60_000)) : 1;
  const doing = busy ? `일하는 중이에요 · ~${minutes}분` : night ? '지금은 쉬는 중이에요' : '';

  return (
    <AppShell fill>
      <header className={styles.hdr}>
        <Link to="/machines" className={styles.rb} aria-label="내 기기"><IconMenu /></Link>
        <div className={styles.who}>
          <Character face={face} color={color} size={64} label={name} />
          <span className={styles.nm}>{name}</span>
        </div>
        <Link to="/me#notifications" className={styles.rb} aria-label="알림"><IconBell /></Link>
      </header>
      <div className={styles.doing} aria-live="polite">
        {busy && <i className={styles.dot} />}
        {doing}
      </div>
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
          variant="home"
          onBusy={onBusy}
        />
      )}
    </AppShell>
  );
}
