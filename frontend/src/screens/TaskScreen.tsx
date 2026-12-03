import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DEFAULT_WORKER } from '../components/Character';
import { IconBack, IconMore, IconTerm } from '../components/icons';
import { Sheet } from '../components/Sheet';
import { ApiError, getChangedFiles, killAgentSession, type AgentSession, type ChangedFile, type Device } from '../lib/api';
import { AgentChat } from './AgentChat';
import { diffBars } from './Code';
import styles from './TaskScreen.module.css';

/** "~3분", "~2시간", "~4일" since the task was made. */
export function elapsed(since: number, now = Date.now()): string {
  const m = Math.max(1, Math.round((now - since) / 60_000));
  if (m < 60) return `~${m}분`;
  if (m < 60 * 24) return `~${Math.round(m / 60)}시간`;
  return `~${Math.round(m / 1440)}일`;
}

type Files = { phase: 'loading' } | { phase: 'gone' } | { phase: 'preparing' } | { phase: 'error' } | { phase: 'ready'; total: number; files: ChangedFile[] };

function FilesSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [state, setState] = useState<Files>({ phase: 'loading' });
  useEffect(() => {
    let alive = true;
    getChangedFiles(id)
      .then((r) => { if (alive) setState({ phase: 'ready', ...r }); })
      .catch((e) => {
        if (!alive) return;
        const status = e instanceof ApiError ? e.status : 0;
        setState({ phase: status === 410 ? 'gone' : status === 409 ? 'preparing' : 'error' });
      });
    return () => { alive = false; };
  }, [id]);
  return (
    <Sheet title="바뀐 파일" onClose={onClose}>
      {state.phase === 'loading' && <p className={styles.hint}>파일을 보는 중이에요</p>}
      {state.phase === 'gone' && <p className={styles.hint}>작업 폴더가 없어요.</p>}
      {state.phase === 'preparing' && <p className={styles.hint}>작업 폴더를 준비하는 중이에요.</p>}
      {state.phase === 'error' && <p className={styles.hint}>바뀐 파일을 가져오지 못했어요.</p>}
      {state.phase === 'ready' && (
        <div className={styles.card}>
          {state.files.length === 0 && <p className={styles.hint}>아직 바뀐 파일이 없어요.</p>}
          {state.files.map((f) => (
            <div key={f.path} className={styles.file}>
              <span className={styles.path}>{f.path}</span>
              <span className={styles.count}>{f.ins == null ? '바이너리' : `+${f.ins} −${f.del}`}</span>
              {f.ins != null && f.del != null && (
                <i className={styles.df}>{diffBars({ ins: f.ins, del: f.del }).map((b, i) => <i key={i} className={b === 'add' ? styles.add : styles.del} />)}</i>
              )}
            </div>
          ))}
          {state.total > state.files.length && <p className={styles.more}>외 {state.total - state.files.length}개</p>}
        </div>
      )}
    </Sheet>
  );
}

/** A coding task (mockup TASK DETAIL): what it is, its conversation with the steps it took, and the
    terminal and its changed files one tap away. */
export function TaskScreen({ session, device, onTerminal }: { session: AgentSession; device: Device | null; onTerminal: () => void }) {
  const navigate = useNavigate();
  const [sheet, setSheet] = useState<'none' | 'menu' | 'confirm' | 'files'>('none');
  const repoName = session.repo?.split('/').at(-1) ?? '';
  const remove = async () => {
    await killAgentSession(session.id);
    navigate('/code');
  };
  return (
    <div className={styles.wrap}>
      <header className={styles.bar}>
        <button type="button" className={styles.rb} aria-label="뒤로" onClick={() => navigate('/code')}><IconBack /></button>
        <div className={styles.mid}>
          <b className={styles.title}>{session.title}</b>
          <span className={styles.sub}>{[repoName, device?.label ?? session.deviceId, elapsed(session.createdAt)].join(' · ')}</span>
        </div>
        <button type="button" className={styles.rb} aria-label="더 보기" onClick={() => setSheet('menu')}><IconMore /></button>
      </header>
      <div className={styles.pills}>
        <button type="button" className={styles.pill} onClick={onTerminal}><IconTerm />터미널 열기</button>
        {/* Always there: a task opened right after 맡기기 has no folder yet, and is not re-fetched. */}
        <button type="button" className={styles.pill} onClick={() => setSheet('files')}>바뀐 파일 보기</button>
      </div>
      <div className={styles.body}>
        <AgentChat
          id={session.deviceId} sessionId={session.id} label={device?.label ?? session.deviceId} onStatus={() => {}}
          avatar={device?.character ?? DEFAULT_WORKER} steps placeholder="이 작업에 한마디"
        />
      </div>
      {sheet === 'menu' && (
        <Sheet onClose={() => setSheet('none')}>
          <button type="button" className={styles.action} onClick={() => setSheet('confirm')}>작업 지우기</button>
        </Sheet>
      )}
      {sheet === 'confirm' && (
        <Sheet title="작업 지우기" onClose={() => setSheet('none')}>
          <p className={styles.warn}>지우면 하던 일을 멈추고 작업 폴더도 지워요.</p>
          <div className={styles.btns}>
            <button type="button" className={styles.cancel} onClick={() => setSheet('none')}>취소</button>
            <button type="button" className={styles.danger} onClick={remove}>지우기</button>
          </div>
        </Sheet>
      )}
      {sheet === 'files' && <FilesSheet id={session.id} onClose={() => setSheet('none')} />}
    </div>
  );
}
