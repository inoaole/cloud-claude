import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Character, DEFAULT_WORKER } from '../components/Character';
import { TopBar } from '../components/TopBar';
import { getDevices, listAgentSessions, type Device } from '../lib/api';
import styles from './Machines.module.css';

const WHY: Record<string, string> = {
  asleep: '잠자는 중',
  'ssh-closed': '원격 로그인이 꺼져 있어요',
  firewall: '방화벽에 막혔어요',
  'not-on-tailnet': '테일넷에 없어요',
  'no-address': '주소가 없어요',
};

function statusLine(d: Device, runningTasks: number): string {
  if (d.status === 'disabled') return '꺼 둠';
  if (d.status !== 'online') return `꺼짐 · ${WHY[d.reason ?? ''] ?? '연결할 수 없어요'}`;
  return d.id === 'workspace' && runningTasks > 0 ? `작업 ${runningTasks}개 도는 중` : '켜짐';
}

type State = { phase: 'loading' } | { phase: 'error' } | { phase: 'ready'; devices: Device[] };

/** 기기: every device with its worker. The workspace's work is in the code tab; others open their screen. */
export function Machines() {
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [running, setRunning] = useState(0);
  const navigate = useNavigate();

  const load = useCallback(() => {
    let alive = true;
    setState({ phase: 'loading' });
    getDevices()
      .then((devices) => { if (alive) setState({ phase: 'ready', devices }); })
      .catch(() => { if (alive) setState({ phase: 'error' }); });
    listAgentSessions('workspace')
      .then((all) => { if (alive) setRunning(all.filter((s) => s.repo && s.status === 'running').length); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => load(), [load]);

  const open = (d: Device) => {
    if (d.id === 'workspace') navigate('/code');
    else if (d.status === 'online') navigate(`/machines/${encodeURIComponent(d.id)}`, { state: { label: d.label } });
  };

  return (
    <>
      <TopBar title="기기" right={<button type="button" className={styles.pill} onClick={load}>다시 확인</button>} />
      {state.phase === 'loading' && <p className={styles.hint}>기기를 확인하는 중이에요</p>}
      {state.phase === 'error' && (
        <div className={styles.center}>
          <p className={styles.hint}>허브에 연결하지 못했어요</p>
          <button type="button" className={styles.pill} onClick={load}>다시 시도</button>
        </div>
      )}
      {state.phase === 'ready' && state.devices.length === 0 && <p className={styles.hint}>등록된 기기가 없어요</p>}
      {state.phase === 'ready' && state.devices.length > 0 && (
        <div className={styles.card}>
          {state.devices.map((d) => {
            const who = d.character ?? DEFAULT_WORKER;
            const live = d.status === 'online';
            return (
              <button
                key={d.id} type="button" className={styles.row} onClick={() => open(d)}
                disabled={!live && d.id !== 'workspace'}
              >
                <Character kind={who.kind} color={who.color} face={live ? 'smile' : 'sleep'} size={36} />
                <span className={styles.x}>
                  <b className={styles.name}>{d.label}</b>
                  <span className={styles.sub}>{statusLine(d, running)}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
