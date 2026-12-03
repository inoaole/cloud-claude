import { useEffect, useRef, useState } from 'react';
import { getDevices, listAgentSessions, type AgentSession, type Device } from '../lib/api';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Segmented } from '../components/Segmented';
import { IconTerm } from '../components/icons';
import { usePinToVisualViewport } from '../lib/viewport';
import { AgentChat } from './AgentChat';
import { AgentSessions } from './AgentSessions';
import { TaskScreen } from './TaskScreen';
import { Terminal } from './Terminal';
import styles from './DeviceConsole.module.css';

export type Conn = 'connecting' | 'reconnecting' | 'connected' | 'closed' | 'error';
type Mode = 'agent' | 'terminal';

const STATUS: Record<Conn, string> = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  connected: 'Connected',
  closed: 'Disconnected',
  error: "Couldn't connect",
};

/** A device that is not a task: pick Agent or Terminal (replaced by the device screen in Task 6). */
function LegacyDevice({ id, label, initialSession }: { id: string; label: string; initialSession: string | null }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('agent');
  const [conn, setConn] = useState<Conn>('connecting');
  const [agentSessionId, setAgentSessionId] = useState<string | null>(initialSession);

  // Reset status when switching modes (each mode opens its own connection).
  useEffect(() => setConn('connecting'), [mode]);

  return (
    <div className={styles.legacy}>
      <header className={styles.bar}>
        <button
          type="button"
          className={styles.back}
          aria-label="Back"
          onClick={() => { if (mode === 'agent' && agentSessionId) setAgentSessionId(null); else navigate('/machines'); }}
        >‹</button>
        <div className={styles.mid}>
          <span className={styles.title}>{label}</span>
          <span className={`${styles.status} ${styles[conn]}`} role="status" aria-live="polite">
            {STATUS[conn]}
          </span>
        </div>
        <Segmented
          options={[{ value: 'agent', label: 'Agent' }, { value: 'terminal', label: 'Terminal' }]}
          value={mode}
          onChange={(m) => setMode(m as Mode)}
        />
      </header>

      {mode === 'agent' && agentSessionId && (
        <div className={styles.pills}>
          <button type="button" className={styles.pill} onClick={() => setMode('terminal')}><IconTerm />터미널 열기</button>
        </div>
      )}

      <div className={`${styles.body} ${mode === 'agent' ? styles.chatPad : ''}`}>
        {mode === 'agent' && (agentSessionId
          ? <AgentChat key={`agent-${agentSessionId}`} id={id} sessionId={agentSessionId} label={label} onStatus={setConn} />
          : <AgentSessions device={id} onOpen={setAgentSessionId} />)}
        {/* In a task, the terminal opens in the task's folder (its own tmux session). */}
        {mode === 'terminal' && <Terminal key={`term-${id}-${agentSessionId ?? ''}`} id={id} task={agentSessionId ?? undefined} onStatus={setConn} />}
      </div>
    </div>
  );
}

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
        <LegacyDevice id={id} label={name} initialSession={session?.id ?? null} />
      )}
    </div>
  );
}
