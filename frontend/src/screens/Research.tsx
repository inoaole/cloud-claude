import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { IconBack, IconChev } from '../components/icons';
import { TopBar } from '../components/TopBar';
import { apiFetch } from '../lib/api';
import styles from './Research.module.css';

const inbox = '/stocks/research';
const kinds = { daily: '일간', deep: '심층', quarter: '분기 검토', correction: '정정' };
type Header = { id: string; at: number; revision: number; title: string; summary: string };
type Source = { id: string; root: string; locator: string; url: string; published: number };
type Report = Header & {
  kind: keyof typeof kinds;
  previous: number | null;
  sections: { label: string; text: string; evidence: Source[] }[];
  next: string;
};
type Result = { items: Header[] } | Report | 'loading' | 'failed' | 'missing';

// A broken response must not look like a report with no findings or an empty inbox.
function validHeader(item: Header) {
  return typeof item?.id === 'string' && /^[a-z0-9_-]{1,64}$/.test(item.id)
    && typeof item.title === 'string' && typeof item.summary === 'string'
    && Number.isSafeInteger(item.revision) && item.revision > 0;
}

function validReport(report: Report, id: string) {
  return validHeader(report) && report.id === id && typeof report.next === 'string'
    && Array.isArray(report.sections) && report.sections.length > 0 && report.sections.every((section) =>
      typeof section?.label === 'string' && typeof section.text === 'string'
      && Array.isArray(section.evidence) && section.evidence.length > 0 && section.evidence.every((source) =>
        typeof source?.root === 'string' && typeof source.locator === 'string'));
}

const kst = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function Published({ at }: { at: number }) {
  const date = new Date(at * 1000);
  if (!at || !Number.isFinite(date.getTime())) return <span>발행 시각 미상</span>;
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  const age = minutes < 0 ? '발행 시각 확인 필요' : minutes === 0 ? '방금'
    : minutes < 60 ? `~${minutes}분 전`
      : minutes < 1440 ? `~${Math.floor(minutes / 60)}시간 전` : `~${Math.floor(minutes / 1440)}일 전`;
  return <time dateTime={date.toISOString()}>{kst.format(date)} KST · {age}</time>;
}

function Citation({ source }: { source: Source }) {
  const { root, locator, published } = source;
  let url: URL | undefined;
  try {
    const target = new URL(source.url);
    if (/^https:\/\//i.test(source.url) && target.protocol === 'https:' && !target.username && !target.password) url = target;
  } catch { /* Keep the attribution even if the source link is broken. */ }
  return (
    <li className={styles.source}>
      {url ? (
        <a href={url.href} target="_blank" rel="noopener noreferrer">
          <span>{root} · {locator}</span>
          <small><span>{url.hostname}</span><Published at={published} /></small>
        </a>
      ) : (
        <div>
          {root} · {locator}
          <small>원문 링크를 확인할 수 없어요</small>
        </div>
      )}
    </li>
  );
}

function ReportView({ report }: { report: Report }) {
  return (
    <article className={styles.card}>
      <header className={styles.intro}>
        <div className={styles.meta}>
          {Object.hasOwn(kinds, report.kind) && <b>{kinds[report.kind]}</b>}
          <span>{report.revision}판</span>
          <Published at={report.at} />
        </div>
        <h2>{report.title}</h2>
        <p>{report.summary}</p>
      </header>
      {report.sections.map((section, i) => (
        <section className={styles.section} key={i}>
          <h3>{section.label}</h3>
          <p>{section.text}</p>
          <ul aria-label="출처">
            {section.evidence.map((source, j) => <Citation key={j} source={source} />)}
          </ul>
        </section>
      ))}
      <section className={styles.section}>
        <h3>다음 확인</h3>
        <p>{report.next}</p>
      </section>
    </article>
  );
}

function ReportList({ items }: { items: Header[] }) {
  if (!items.length) return <p role="status" className={styles.message}>아직 발행된 보고서가 없어요</p>;
  return (
    <ul className={styles.card}>
      {items.map((item) => (
        <li key={item.id}>
          <Link className={styles.row} to={`${inbox}/${encodeURIComponent(item.id)}`}>
            <div>
              <span className={styles.meta}><Published at={item.at} /><span>{item.revision}판</span></span>
              <h2>{item.title}</h2>
              <p>{item.summary}</p>
            </div>
            <IconChev />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Contents({ id }: { id?: string }) {
  const [data, setData] = useState<Result>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let request: AbortController;
    const load = async () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      try {
        const res = await apiFetch('/api/research/reports' + (id ? '/' + encodeURIComponent(id) : ''), {
          cache: 'no-store', signal,
        });
        if (!res.ok) {
          if (!signal.aborted) setData(id && res.status === 404 ? 'missing' : 'failed');
          return;
        }
        const result = await res.json();
        const valid = id ? validReport(result, id) : Array.isArray(result?.items) && result.items.every(validHeader);
        if (!signal.aborted) setData(valid ? result : 'failed');
      } catch {
        if (!signal.aborted) setData('failed');
      }
    };
    const resume = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    document.addEventListener('visibilitychange', resume);
    return () => { request.abort(); document.removeEventListener('visibilitychange', resume); };
  }, [id, attempt]);

  if (data === 'loading') return <p role="status" className={styles.message}>보고서를 불러오는 중이에요</p>;
  if (data === 'missing') return <p role="status" className={styles.message}>보고서를 찾을 수 없어요</p>;
  if (data === 'failed') return (
    <div role="alert" className={styles.message}>
      보고서를 불러오지 못했어요
      <button type="button" onClick={() => { setData('loading'); setAttempt((n) => n + 1); }}>다시 시도</button>
    </div>
  );
  return 'items' in data ? <ReportList items={data.items} /> : <ReportView report={data} />;
}

export function Research() {
  const { id } = useParams();
  return (
    <div className={styles.page}>
      <TopBar title="리서치" right={(
        <Link to={id ? inbox : '/stocks'} className={styles.back}>
          <IconBack width={17} height={17} />{id ? '목록으로' : '주식으로'}
        </Link>
      )} />
      <Contents key={id ?? ''} id={id} />
    </div>
  );
}
