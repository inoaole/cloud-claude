import { useEffect, useRef, useState } from 'react';
import { getDevices, listAgentSessions, type AgentSession, type Device } from '../lib/api';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { usePinToVisualViewport } from '../lib/viewport';
import { DeviceScreen } from './DeviceScreen';
import { TaskScreen } from './TaskScreen';
import { Terminal } from './Terminal';
import styles from './DeviceConsole.module.css';

export type Conn = 'connecting' | 'reconnecting' | 'connected' | 'closed' | 'error';


/** /machines/<id>[?session=<id>]: a task (a session with a repo) gets the task screen; anything else is
    the device. The screen is pinned to the visual viewport, and the terminal opens over it. */
export function DeviceConsole() {
  const { id = '' } = useParams();
  const location = useLocation();
  const sessionParam = new URLSearchParams(location.search).get('session');
  const label = (location.state as { label?: string } | null)?.label ?? id;
  const screenRef = useRef<HTMLDivElement>(null);
  const [device, setDevice] = useState<Device | null>(null);
  // undefined = still finding the session named in the link.
  const [session, setSession] = useState<AgentSession | null | undefined>(sessionParam ? undefined : null);
  const [terminal, setTerminal] = useState(false);

  useEffect(() => {
    let alive = true;
    getDevices().then((ds) => { if (alive) setDevice(ds.find((d) => d.id === id) ?? null); }).catch(() => {});
    return () => { alive = false; };
  }, [id]);
  useEffect(() => {
    if (!sessionParam) return undefined;
    let alive = true;
    listAgentSessions(id)
      .then((all) => { if (alive) setSession(all.find((s) => s.id === sessionParam) ?? null); })
      .catch(() => { if (alive) setSession(null); });
    return () => { alive = false; };
  }, [id, sessionParam]);

  // Pin the screen to the visual viewport so the composer sits above the iOS keyboard.
  usePinToVisualViewport(screenRef);

  const name = device?.label ?? label;
  // The workspace's conversations are coding tasks: without one named, its home is the code tab.
  // A link to a workspace task that is gone lands there too, not on an empty acorn.
  if (id === 'workspace' && (!sessionParam || session === null)) return <Navigate to="/code" replace />;
  return (
    <div className={styles.screen} ref={screenRef}>
      {terminal ? (
        <div className={styles.legacy}>
          <header className={styles.bar}>
            <div className={styles.mid}><span className={styles.title}>{name} 터미널</span></div>
            <button type="button" className={styles.close} onClick={() => setTerminal(false)}>닫기</button>
          </header>
          {/* In a task, the terminal opens in the task's folder (its own tmux session). */}
          <div className={styles.body}><Terminal id={id} task={session?.id} onStatus={() => {}} /></div>
        </div>
      ) : session === undefined ? (
        <p className={styles.hint}>불러오는 중이에요</p>
      ) : session?.repo ? (
        <TaskScreen session={session} device={device} onTerminal={() => setTerminal(true)} />
      ) : (
        <DeviceScreen id={id} label={name} character={device?.character} initialSession={session?.id ?? null} onTerminal={() => setTerminal(true)} />
      )}
    </div>
  );
}
