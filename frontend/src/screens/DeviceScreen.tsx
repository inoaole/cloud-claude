import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Character, DEFAULT_WORKER, type CharacterSpec } from '../components/Character';
import { Composer } from '../components/Composer';
import { IconBack, IconMore, IconTerm } from '../components/icons';
import { Sheet } from '../components/Sheet';
import { listAgentSessions, startDeviceChat, type AgentSession } from '../lib/api';
import { useMe } from '../lib/me';
import { AgentChat } from './AgentChat';
import { AgentSessions } from './AgentSessions';
import styles from './DeviceScreen.module.css';

const ended = (s: AgentSession) => s.status === 'exited' || s.status === 'error';

/** A device (spec 4.3): laid out like home, with the device's worker top-center. It continues the
    newest conversation that can still take a message; with none, the first message starts one. */
export function DeviceScreen({ id, label, character, initialSession, onTerminal }: {
  id: string; label: string; character?: CharacterSpec; initialSession: string | null; onTerminal: () => void;
}) {
  const navigate = useNavigate();
  const who = character ?? DEFAULT_WORKER;
  // undefined = still looking; null = an empty, new conversation.
  const [current, setCurrent] = useState<AgentSession | null | undefined>(undefined);
  const [sheet, setSheet] = useState<'none' | 'menu' | 'earlier'>('none');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const starting = useRef(false);
  const [failed, setFailed] = useState('');
  const { homeSessionId } = useMe();

  useEffect(() => {
    let alive = true;
    listAgentSessions(id)
      .then((all) => {
        if (!alive) return;
        // The hub's home conversation is the assistant's, not this device worker's.
        const mine = all.filter((s) => !s.repo && s.id !== homeSessionId).sort((a, b) => b.createdAt - a.createdAt);
        setCurrent(mine.find((s) => s.id === initialSession) ?? mine.find((s) => !ended(s)) ?? null);
      })
      .catch(() => { if (alive) setCurrent(null); });
    return () => { alive = false; };
  }, [id, initialSession, homeSessionId]);

  const start = async () => {
    const t = text.trim();
    if (!t || starting.current) return;
    starting.current = true;
    setFailed('');
    try {
      setCurrent(await startDeviceChat(id, t));
      setText('');
    } catch {
      setFailed('보내지 못했어요. 잠시 뒤에 다시 해 주세요.');
    } finally {
      starting.current = false;
    }
  };
  const onBusy = useCallback((b: boolean) => setBusy(b), []);

  return (
    <div className={styles.wrap}>
      <header className={styles.hdr}>
        <button type="button" className={styles.rb} aria-label="뒤로" onClick={() => navigate('/machines')}><IconBack /></button>
        <div className={styles.who}>
          <Character kind={who.kind} color={who.color} face={busy ? 'work' : 'smile'} size={64} />
          <span className={styles.nm}>{label}</span>
        </div>
        <button type="button" className={styles.rb} aria-label="더 보기" onClick={() => setSheet('menu')}><IconMore /></button>
      </header>
      <div className={styles.doing} aria-live="polite">{busy && <><i className={styles.dot} />일하는 중이에요</>}</div>
      <div className={styles.pills}>
        <button type="button" className={styles.pill} onClick={onTerminal}><IconTerm />터미널 열기</button>
        {current && ended(current) && (
          <button type="button" className={styles.pill} onClick={() => setCurrent(null)}>새 대화로 이어가기</button>
        )}
      </div>
      <div className={styles.body}>
        {current ? (
          <AgentChat key={current.id} id={id} sessionId={current.id} label={label} onStatus={() => {}} onBusy={onBusy} steps />
        ) : current === null ? (
          <div className={styles.fresh}>
            <div className={styles.list}>
              <p className={styles.hello}>무엇을 도와드릴까요?</p>
              {failed && <p className={styles.note}>{failed}</p>}
            </div>
            <Composer
              value={text} onChange={setText} onSubmit={start} ready
              placeholder="메시지" ariaLabel="메시지" sendLabel="보내기" stopLabel="멈추기"
            />
          </div>
        ) : null}
      </div>
      {sheet === 'menu' && (
        <Sheet onClose={() => setSheet('none')}>
          <div className={styles.menu}>
            <button type="button" className={styles.action} onClick={() => { setCurrent(null); setSheet('none'); }}>새 대화</button>
            <button type="button" className={styles.action} onClick={() => setSheet('earlier')}>이전 대화</button>
          </div>
        </Sheet>
      )}
      {sheet === 'earlier' && (
        <Sheet title="이전 대화" onClose={() => setSheet('none')}>
          <AgentSessions device={id} onOpen={(s) => { setCurrent(s); setSheet('none'); }} />
        </Sheet>
      )}
    </div>
  );
}
