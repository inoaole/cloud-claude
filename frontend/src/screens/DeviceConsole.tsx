import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Segmented } from '../components/Segmented';
import { IconTerm } from '../components/icons';
import { AgentChat } from './AgentChat';
import { AgentSessions } from './AgentSessions';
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

/** Machines detail: pick a mode (DESIGN.md segmented control) and drive the device.
    Chat = command blocks (/run); Terminal = raw live pty (/pty). Full-screen (no tab bar). */
export function DeviceConsole() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const label = (location.state as { label?: string } | null)?.label ?? id;
  const screenRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>('agent');
  const [conn, setConn] = useState<Conn>('connecting');
  const [agentSessionId, setAgentSessionId] = useState<string | null>(
    // A push notification links straight to its chat: /machines/<id>?session=<sessionId>.
    () => new URLSearchParams(location.search).get('session'),
  );

  // Reset status when switching modes (each mode opens its own connection).
  useEffect(() => setConn('connecting'), [mode]);

  // Pin the screen to the visual viewport so the composer sits above the iOS keyboard.
  useEffect(() => {
    const vv = window.visualViewport;
    const apply = () => { if (vv && screenRef.current) screenRef.current.style.setProperty('--vvh', `${vv.height}px`); };
    vv?.addEventListener('resize', apply);
    vv?.addEventListener('scroll', apply);
    apply();
    return () => { vv?.removeEventListener('resize', apply); vv?.removeEventListener('scroll', apply); };
  }, []);

  return (
    <div className={styles.screen} ref={screenRef}>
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

      <div className={styles.body}>
        {mode === 'agent' && (agentSessionId
          ? <AgentChat key={`agent-${agentSessionId}`} id={id} sessionId={agentSessionId} label={label} onStatus={setConn} />
          : <AgentSessions device={id} onOpen={setAgentSessionId} />)}
        {/* In a task, the terminal opens in the task's folder (its own tmux session). */}
        {mode === 'terminal' && <Terminal key={`term-${id}-${agentSessionId ?? ''}`} id={id} task={agentSessionId ?? undefined} onStatus={setConn} />}
      </div>
    </div>
  );
}
