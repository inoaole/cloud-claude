import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, qosDecide, type QosClaim, type QosDecided, type QosShow, type Verdict } from '../lib/api';
import styles from './VerdictCard.module.css';

export const VERDICT_KO: Record<string, string> = {
  supported: '맞음', wrong_direction: '방향 틀림', unsupported: '근거 없음', not_claim: '주장 아님',
};
const DIRECTION_KO: Record<string, string> = { asserts: '주장', denies: '부정' };
const MODALITY_KO: Record<string, string> = { fact: '사실', forecast: '전망', opinion: '의견' };
const BUTTONS: Verdict[] = ['supported', 'wrong_direction', 'unsupported', 'not_claim'];

const Row = ({ k, v }: { k: string; v: string }) => <div className={styles.row}><b>{k}</b><span>{v}</span></div>;

function ClaimView({ c }: { c: QosClaim }) {
  return (
    <>
      <Row k="주어" v={c.subject_id} />
      <Row k="관계" v={c.relation} />
      <Row k="목적어" v={c.object_id} />
      <Row k="방향" v={DIRECTION_KO[c.direction] ?? c.direction} />
      <Row k="종류" v={MODALITY_KO[c.modality] ?? c.modality} />
      <div className={styles.h}>인용문</div>
      <div className={styles.quote}>{c.quote}</div>
      {c.excerpt != null && <><div className={styles.h}>발췌</div><div className={styles.excerpt}>{c.excerpt}</div></>}
    </>
  );
}

/** One proposal. Blind ones hide the AI verifier's verdict until a verdict button is pressed. */
export function VerdictCard({ data }: { data: QosShow }) {
  const { proposal: p, claim } = data;
  const shownAt = useRef(performance.now()); // first render of the content
  const [busy, setBusy] = useState(false);
  const [severe, setSevere] = useState(false);
  const [reason, setReason] = useState('');
  const [done, setDone] = useState<QosDecided | null>(null);
  const [err, setErr] = useState('');

  const send = async (body: Parameters<typeof qosDecide>[1]) => {
    setBusy(true); setErr('');
    try { setDone(await qosDecide(p.id, body)); }
    catch (e) { setErr(e instanceof ApiError && e.status === 409 ? '이미 처리된 항목입니다' : '처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'); }
    finally { setBusy(false); }
  };
  const back = <Link className={styles.back} to="/verdicts">목록으로</Link>;
  const failure = err && <p className={styles.err} role="alert">{err}</p>;

  if (done) {
    return (
      <div className={styles.card}>
        {claim && <ClaimView c={claim} />}
        <div className={styles.h}>결과</div>
        {done.verifier_verdict != null && <Row k="검증 판정" v={VERDICT_KO[done.verifier_verdict] ?? done.verifier_verdict} />}
        {done.state != null && <Row k="상태" v={done.state} />}
        {back}
      </div>
    );
  }

  if (data.blind) {
    const open = (data.stage === 'decide' || data.stage === 'audit') && claim?.excerpt != null;
    return (
      <div className={styles.card}>
        {claim && <ClaimView c={claim} />}
        {claim?.verifier_verdict != null && <Row k="검증 판정" v={VERDICT_KO[claim.verifier_verdict] ?? claim.verifier_verdict} />}
        {claim && claim.excerpt == null && <p className={styles.note}>원문을 찾을 수 없어 판정할 수 없습니다</p>}
        {open && (
          <>
            <label className={styles.check}>
              <input type="checkbox" checked={severe} onChange={(e) => setSevere(e.target.checked)} /> 심각
            </label>
            <div className={styles.btns}>
              {BUTTONS.map((v) => (
                <button key={v} type="button" disabled={busy} className={`${styles.btn} ${v === 'supported' ? styles.primary : ''}`}
                  onClick={() => send({ verdict: v, seconds: Math.min(Math.round((performance.now() - shownAt.current) / 100) / 10, 86400), severe: v !== 'supported' && severe })}>
                  {VERDICT_KO[v]}
                </button>
              ))}
            </div>
          </>
        )}
        {failure}
        {err && back}
      </div>
    );
  }

  return (
    <div className={styles.card}>
      <Row k="작업" v={p.action} />
      <Row k="상태" v={p.state} />
      <div className={styles.h}>매개변수</div>
      {Object.entries(data.params).map(([k, v]) => <Row key={k} k={k} v={typeof v === 'string' ? v : JSON.stringify(v)} />)}
      <div className={styles.h}>근거</div>
      {data.evidence_ids.map((e) => <Row key={e} k="" v={e} />)}
      {data.stage === 'decide' && (
        <>
          <textarea className={styles.input} rows={2} placeholder="거절 이유" aria-label="거절 이유" value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className={styles.btns}>
            <button type="button" className={`${styles.btn} ${styles.primary}`} disabled={busy} onClick={() => send({ approve: true })}>승인</button>
            <button type="button" className={styles.btn} disabled={busy || !reason.trim()} onClick={() => send({ approve: false, reason: reason.trim() })}>거절</button>
          </div>
        </>
      )}
      {failure}
      {err && back}
    </div>
  );
}
