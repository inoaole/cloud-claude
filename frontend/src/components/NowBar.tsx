// 지금 하는 일 (0.18.0, mockup 2026-12-04-agent-queue-mockup.html): a bar above the tab pill while
// anything runs or waits for its turn, and the sheet it opens. Home opens the same sheet from its doing line.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getNow, type NowJob } from '../lib/api';
import { useMe } from '../lib/me';
import { Character, DEFAULT_WORKER, type CharacterFace } from './Character';
import { Sheet } from './Sheet';
import styles from './NowBar.module.css';

const POLL_MS = 15_000;
const KIND_NAME = { acorn: '도토리', cloud: '구름', bean: '콩' } as const;
const FACE: Record<NowJob['state'], CharacterFace> = { running: 'work', waiting: 'sleep', done: 'smile' };

/** /api/now while the page is visible: every 15 s, and at once when the app comes back. */
export function useNow(): NowJob[] {
  const [jobs, setJobs] = useState<NowJob[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      getNow().then((j) => { if (alive) setJobs(j); }).catch(() => { /* keep the last list */ });
    };
    load();
    const t = setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', load); };
  }, []);
  return jobs;
}

export function jobHref(job: NowJob): string {
  if (job.kind === 'home') return '/';
  if (job.kind === 'stock') return job.title === '종목 찾기' ? '/stocks/find/ask' : `/stocks/${encodeURIComponent(job.title.replace(/ 묻기$/, ''))}/ask`;
  return `/machines/${encodeURIComponent(job.deviceId)}?session=${encodeURIComponent(job.id)}`;
}

/** Who does it: the assistant for home and asks, the worker's character name otherwise. */
export function jobWho(job: NowJob, me: { name: string }): string {
  if (job.kind === 'home' || job.kind === 'stock') return me.name;
  const kind = (job.character ?? DEFAULT_WORKER).kind;
  return kind === 'sprout' ? me.name : KIND_NAME[kind];
}

const minutes = (since: number) => Math.max(0, Math.floor((Date.now() - since) / 60e3));
const forMinutes = (since: number) => { const m = minutes(since); return m < 1 ? '방금 시작' : `${m}분째`; };

function JobFace({ job, size }: { job: NowJob; size: number }) {
  const { color } = useMe();
  const assistant = job.kind === 'home' || job.kind === 'stock';
  const c = assistant ? { kind: 'sprout' as const, color } : job.character ?? DEFAULT_WORKER;
  return <Character kind={c.kind} color={c.color} face={FACE[job.state]} size={size} />;
}

export function NowSheet({ jobs, onClose }: { jobs: NowJob[]; onClose: () => void }) {
  const me = useMe();
  const live = jobs.filter((j) => j.state !== 'done');
  const groups: [string | null, NowJob[]][] = [
    [null, live.filter((j) => j.kind !== 'agent')],
    ['기기', live.filter((j) => j.kind === 'agent')],
    ['방금 끝남', jobs.filter((j) => j.state === 'done')],
  ];
  const sub = (j: NowJob) => [jobWho(j, me), j.state === 'done' ? `${minutes(j.since)}분 전` : j.deviceName,
    j.state === 'running' ? forMinutes(j.since) : null].filter(Boolean).join(' · ');
  return (
    <Sheet title="지금 하는 일" onClose={onClose}>
      <p className={styles.shs}>작업 공간은 한 번에 하나씩, 끝나면 다음 일을 바로 시작해요</p>
      {live.length === 0 && jobs.length === 0 && <p className={styles.empty}>지금 하는 일이 없어요</p>}
      {groups.map(([label, list]) => list.length > 0 && (
        <section key={label ?? 'ws'}>
          {label && <h3 className={styles.lab}>{label}</h3>}
          {list.map((j) => (
            <Link key={j.id} to={jobHref(j)} className={styles.job} onClick={onClose}>
              <span className={styles.av}><JobFace job={j} size={38} /></span>
              <span className={styles.x}><b>{j.title}</b><span>{sub(j)}</span></span>
              <span className={`${styles.st} ${styles[j.state]}`}>
                {j.state === 'running' && <i />}
                {j.state === 'running' ? '하는 중' : j.state === 'waiting' ? '다음 차례' : '끝남'}
              </span>
            </Link>
          ))}
        </section>
      ))}
    </Sheet>
  );
}

/** Above the tab pill. Nothing runs or waits → nothing shows. */
export function NowBar() {
  const me = useMe();
  const jobs = useNow();
  const [open, setOpen] = useState(false);
  const running = jobs.find((j) => j.state === 'running');
  const next = jobs.find((j) => j.state === 'waiting');
  const lead = running ?? next;
  return (
    <>
      {lead && (
        <button type="button" className={styles.bar} onClick={() => setOpen(true)}>
          <span className={styles.faces}>
            <span className={styles.big}><JobFace job={lead} size={32} />{running && <i className={styles.live} />}</span>
            {running && next && <span className={styles.small}><JobFace job={next} size={24} /></span>}
          </span>
          <span className={styles.x}>
            <b>{running ? `${running.title} 하는 중` : `${lead.title} 기다리는 중`}</b>
            <span>
              {running
                ? [jobWho(running, me), forMinutes(running.since), next ? `다음 차례 ${next.title}` : null].filter(Boolean).join(' · ')
                : `${jobWho(lead, me)} · 앞 일이 끝나면 바로 시작해요`}
            </span>
          </span>
          <svg className={styles.ic} viewBox="0 0 22 22" aria-hidden><path d="M6 13.5 11 8.5l5 5" /></svg>
        </button>
      )}
      {open && <NowSheet jobs={jobs} onClose={() => setOpen(false)} />}
    </>
  );
}
