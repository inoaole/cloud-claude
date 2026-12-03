import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { IconBack } from '../components/icons';
import { TopBar } from '../components/TopBar';
import { ApiError, createTask, listProjects, type Project } from '../lib/api';
import styles from './NewTask.module.css';

const keyOf = (p: Project) => `${p.device}:${p.repo}`;

/** Why a task could not be handed over, in the user's words. */
function whyNot(e: unknown): string {
  const body = (e instanceof ApiError ? e.body : null) as { error?: string; output?: string } | null;
  if (body?.error === 'busy') return '작업 공간에서 다른 작업이 돌고 있어요. 끝나면 다시 맡겨 주세요.';
  if (body?.error === 'sync_failed') {
    const line = (body.output ?? '').split('\n').map((l) => l.trim()).find(Boolean);
    return `허브가 GitHub에서 repo를 받지 못했어요${line ? `: ${line}` : '.'}`;
  }
  if (body?.error === 'no_github_token') return '허브에 GitHub 토큰이 없어요.';
  return '맡기지 못했어요. 다시 해 주세요.';
}

/** 새 작업 (mockup CODE "+"): what to do, which project (its device comes with it), and what to ask
    about first. Only 올리기 can be switched; deleting and installing are always blocked (spec §6.4). */
export function NewTask() {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ projects: Project[] } | null>(null);
  const [findFailed, setFindFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [askPush, setAskPush] = useState(true);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    listProjects()
      .then((r) => { if (alive) setFound(r); })
      .catch((e) => {
        if (!alive) return;
        const code = e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined;
        setFindFailed(code === 'no_github_token' ? '허브에 GitHub 토큰이 없어요.'
          : code === 'no_workspace' ? '허브에 작업 공간이 없어요.' : '프로젝트를 찾지 못했어요.');
      });
    return () => { alive = false; };
  }, []);

  const project = found?.projects.find((p) => keyOf(p) === picked) ?? null;
  const ready = Boolean(text.trim() && project && !sending);

  const submit = async () => {
    if (!project || !text.trim()) return;
    setSending(true);
    setFailed(null);
    try {
      const s = await createTask({ device: project.device, repo: project.repo, text: text.trim(), askPush });
      navigate(`/machines/${encodeURIComponent(project.device)}?session=${encodeURIComponent(s.id)}`);
    } catch (e) {
      setFailed(whyNot(e));
      setSending(false);
    }
  };

  return (
    <>
      <TopBar title="새 작업" right={<Link to="/code" className={styles.back} aria-label="코드로 돌아가기"><IconBack /></Link>} />

      <textarea
        className={styles.text} aria-label="할 말" placeholder="무엇을 할까요"
        value={text} onChange={(e) => setText(e.target.value)} rows={4}
      />

      <h2 className={styles.lab}>프로젝트</h2>
      {!found && !findFailed && <p className={styles.note}>프로젝트 찾는 중이에요</p>}
      {findFailed && <p className={styles.note}>{findFailed}</p>}
      {found && found.projects.length === 0 && <p className={styles.note}>토큰으로 볼 수 있는 repo가 없어요.</p>}
      {found && found.projects.length > 0 && (
        <div className={`${styles.card} ${styles.list}`} role="radiogroup" aria-label="프로젝트">
          {found.projects.map((p) => (
            <label key={keyOf(p)} className={styles.row}>
              <input type="radio" name="project" className={styles.radio} checked={picked === keyOf(p)} onChange={() => setPicked(keyOf(p))} />
              <span className={styles.x}><b>{p.name}</b><span>{p.repo}</span></span>
            </label>
          ))}
        </div>
      )}

      <h2 className={styles.lab}>먼저 물어볼 동작</h2>
      <div className={`${styles.card} ${styles.list}`}>
        <label className={styles.row}>
          <span className={styles.x}><b>올리기</b><span>{askPush ? '올리기 전에 폰으로 물어봐요' : '물어보지 않고 올려요'}</span></span>
          <input type="checkbox" role="switch" aria-label="올리기" className={styles.switch} checked={askPush} onChange={(e) => setAskPush(e.target.checked)} />
        </label>
        <div className={styles.row}><span className={styles.x}><b>지우기</b></span><span className={styles.v}>항상 막아요</span></div>
        <div className={styles.row}><span className={styles.x}><b>설치하기</b></span><span className={styles.v}>항상 막아요</span></div>
      </div>

      {failed && <p className={styles.error}>{failed}</p>}
      <button type="button" className={styles.go} disabled={!ready} onClick={submit}>맡기기</button>
    </>
  );
}
