import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, qosDecide, type QosClaim, type QosDecided, type QosShow, type QosSummary, type Verdict } from '../lib/api';
import styles from './VerdictCard.module.css';

export const VERDICT_KO: Record<string, string> = {
  supported: '맞음', wrong_direction: '방향 틀림', unsupported: '근거 없음', not_claim: '주장 아님',
};
const MODALITY_KO: Record<string, string> = { fact: '사실', forecast: '전망', opinion: '의견' };
const BUTTONS: Verdict[] = ['supported', 'wrong_direction', 'unsupported', 'not_claim'];
const HINT_KO: Record<Verdict, string> = {
  supported: '문장이 이 주장을 그대로 말함', wrong_direction: '같은 얘기지만 방향이 반대(늘어남↔줄어듦, 그렇다↔아니다)',
  unsupported: '문장에 이런 말이 없음', not_claim: '사실·전망·의견 어느 주장도 아님(머리말·법적 고지·질문·가정형 위험)',
};
export const ACTION_KO: Record<string, string> = {
  create_entity: '새 대상 추가', accept_claim: '주장 판정', retract_claim: '주장 철회',
  record_verification: '검증 기록', add_claim_candidate: '주장 후보', ingest_document: '문서 등록',
};
const RELATION_KO: Record<string, string> = {
  supplies: '에 공급한다', customer_of: '의 고객이다', competes_with: '와 경쟁한다', owns: '를 소유한다',
  regulates: '를 규제한다', raises_demand_for: '의 수요를 늘린다', raises_price_of: '의 가격을 올린다',
  lowers_price_of: '의 가격을 내린다', constrains_supply_of: '의 공급을 제약한다',
  expands_capacity_of: '의 생산능력을 늘린다', invests_in: '에 투자한다', other: '와 관계가 있다',
};
const KIND_KO: Record<string, string> = { Company: '기업', Product: '제품', Commodity: '품목', Agency: '기관', Concept: '개념' };
const STATE_KO: Record<string, string> = {
  proposed: '대기', approved: '승인됨', auto_approved: '자동 승인', applied: '반영됨', rejected: '거절됨',
  failed: '실패', audited_ok: '감사 통과', audited_bad: '감사 불합격',
};
const ko = (m: Record<string, string>, v: string) => m[v] ?? v;
export const actionKo = (a: string) => ko(ACTION_KO, a);
export const kindKo = (k: string) => ko(KIND_KO, k);

/** "NVIDIA → Memory의 수요를 늘린다"; an unknown relation keeps its raw name after a space. */
export const claimSentence = (subject: string, object: string, relation: string) =>
  `${subject} → ${object}${RELATION_KO[relation] ?? ` ${relation}`}`;

/** The list-row title: the claim sentence, the new entity, or the action label. */
export function itemTitle(action: string, s?: QosSummary) {
  if (s?.subject && s.object && s.relation) return claimSentence(s.subject, s.object, s.relation);
  if (action === 'create_entity' && s?.name) return `새 대상: ${s.name} (${kindKo(s.kind ?? '')})`;
  return actionKo(action);
}

/** Only https source links are rendered live (document_url comes from external data). */
const safeUrl = (u: string) => u.startsWith('https://');

const Row = ({ k, v }: { k: string; v: string }) => <div className={styles.row}><b>{k}</b><span>{v}</span></div>;

function ClaimView({ c, names }: { c: QosClaim; names?: Record<string, string> }) {
  const n = (id: string) => names?.[id] ?? id;
  return (
    <>
      <div className={styles.sentence}>
        {claimSentence(n(c.subject_id), n(c.object_id), c.relation)}
        <span className={styles.tag}>{ko(MODALITY_KO, c.modality)}</span>
        {c.direction === 'denies' && <span className={styles.tag}>부정</span>}
      </div>
      <div className={styles.h}>인용문</div>
      <div className={styles.quote}>{c.quote}</div>
      {c.excerpt != null && <><div className={styles.h}>발췌</div><div className={styles.excerpt}>{c.excerpt}</div></>}
      {safeUrl(c.document_url) && <a className={styles.link} href={c.document_url} target="_blank" rel="noreferrer">원문 보기</a>}
    </>
  );
}

type EntityContext = { quote: string; claim: string; document_url: string };
/** Context an extraction-proposed entity carries; null unless all three fields are strings. */
const entityContext = (v: unknown): EntityContext | null => {
  const c = v as Record<string, unknown> | null;
  return c && typeof c === 'object' && typeof c.quote === 'string' && typeof c.claim === 'string' && typeof c.document_url === 'string'
    ? (c as unknown as EntityContext) : null;
};

/** One proposal. Blind ones hide the AI verifier's verdict until a verdict button is pressed. */
export function VerdictCard({ data }: { data: QosShow }) {
  const { proposal: p, claim, names } = data;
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
  const back = <Link className={styles.back} to="/stocks/verdicts">목록으로</Link>;
  const failure = err && <p className={styles.err} role="alert">{err}</p>;

  if (done) {
    return (
      <div className={styles.card}>
        {claim && <ClaimView c={claim} names={names} />}
        <div className={styles.h}>결과</div>
        {done.verifier_verdict != null && <Row k="검증 판정" v={VERDICT_KO[done.verifier_verdict] ?? done.verifier_verdict} />}
        {done.state != null && <Row k="상태" v={ko(STATE_KO, done.state)} />}
        {back}
      </div>
    );
  }

  if (data.blind) {
    const open = (data.stage === 'decide' || data.stage === 'audit') && claim?.excerpt != null;
    return (
      <div className={styles.card}>
        <p className={styles.ask}>이 문장이 원문에 실제로 있는 주장인지 판정하세요. AI의 판정은 누른 뒤에 보입니다.</p>
        {claim && <ClaimView c={claim} names={names} />}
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
            <ul className={styles.hints}>{BUTTONS.map((v) => <li key={v}><b>{VERDICT_KO[v]}</b> = {HINT_KO[v]}</li>)}</ul>
          </>
        )}
        {failure}
        {err && back}
      </div>
    );
  }

  const isEntity = p.action === 'create_entity';
  const str = (k: string) => (typeof data.params[k] === 'string' ? (data.params[k] as string) : '');
  const ctx = isEntity ? entityContext(data.params.context) : null;
  const ask = !isEntity ? '이 변경을 반영할지 정하세요.'
    : ctx ? '이 문장에 나온 대상을 그래프에 추가할지 정하세요. 추가하면 아래 주장을 다시 뽑을 수 있습니다. 이름이 있는 회사·기관·제품이면 추가, 일반적인 말이면 거절하세요.'
    : '그래프가 다룰 대상에 이것을 추가할지 정하세요.';
  return (
    <div className={styles.card}>
      <p className={styles.ask}>{ask}</p>
      <Row k="작업" v={actionKo(p.action)} />
      <Row k="상태" v={ko(STATE_KO, p.state)} />
      {isEntity ? (
        <>
          <Row k="이름" v={str('name')} />
          <Row k="종류" v={kindKo(str('kind'))} />
          <Row k="별칭" v={Array.isArray(data.params.aliases) ? data.params.aliases.join(', ') : ''} />
          {ctx && (
            <>
              <div className={styles.h}>나온 문장</div>
              <div className={styles.quote}>{ctx.quote}</div>
              <div className={styles.h}>이 대상이 생기면 들어갈 주장</div>
              <div>{ctx.claim}</div>
              {safeUrl(ctx.document_url) && <a className={styles.link} href={ctx.document_url} target="_blank" rel="noreferrer">원문 보기</a>}
            </>
          )}
        </>
      ) : (
        <>
          <div className={styles.h}>매개변수</div>
          {Object.entries(data.params).map(([k, v]) => <Row key={k} k={k} v={typeof v === 'string' ? v : JSON.stringify(v)} />)}
        </>
      )}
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
