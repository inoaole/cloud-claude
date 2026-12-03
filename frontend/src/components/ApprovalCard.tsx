import { useState } from 'react';
import { IconPush } from './icons';
import { decideApproval, type ApprovalStatus } from '../lib/api';
import styles from './ApprovalCard.module.css';

/** What the chat knows about an approval (the hub's `approval` event plus its latest update). */
export interface ApprovalCardData {
  id: string; repo: string; branch: string; device: string; command: string;
  status: ApprovalStatus; output: string | null;
}

const DONE: ApprovalStatus[] = ['done', 'failed', 'denied', 'expired'];
const firstLine = (t: string | null) => (t ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';

function line(status: ApprovalStatus, output: string | null): string {
  switch (status) {
    case 'running': return '올리는 중이에요';
    case 'done': return '올렸어요';
    case 'denied': return '거절했어요';
    case 'expired': return '새 결과가 있어서 이 요청은 닫혔어요';
    case 'failed': return firstLine(output) ? `못 올렸어요: ${firstLine(output)}` : '못 올렸어요';
    default: return '';
  }
}

/** Mockup approval card: what it will do, the exact command, gray 거절 and blue 허용. The same card
    shows in home and in the task's chat; the hub's updates (approval_update) win once final. */
export function ApprovalCard({ approval }: { approval: ApprovalCardData }) {
  const [sent, setSent] = useState<'allow' | 'deny' | null>(null);
  const [answer, setAnswer] = useState<{ status: ApprovalStatus; output: string | null } | null>(null);
  const [failed, setFailed] = useState(false);

  const final = DONE.includes(approval.status);
  const status: ApprovalStatus = final ? approval.status
    : answer?.status ?? (sent === 'allow' ? 'running' : sent === 'deny' ? 'denied' : approval.status);
  const output = final ? approval.output : answer?.output ?? approval.output;

  const decide = (allow: boolean) => {
    setSent(allow ? 'allow' : 'deny');
    setFailed(false);
    decideApproval(approval.id, allow)
      .then((a) => setAnswer({ status: a.status, output: a.output }))
      .catch(() => { setSent(null); setFailed(true); });
  };

  return (
    <div className={styles.card} data-approval={approval.id}>
      <div className={styles.head}>
        <span className={styles.tile}><IconPush /></span>
        <div className={styles.x}><b>{approval.repo}에 올리기</b><span>{approval.branch} · {approval.device}</span></div>
      </div>
      <div className={styles.code}>{approval.command}</div>
      {status === 'pending' ? (
        <>
          <p className={styles.hint}>{failed ? '보내지 못했어요. 다시 눌러 주세요.' : '올리면 되돌릴 수 없어요.'}</p>
          <div className={styles.btns}>
            <button type="button" className={styles.deny} onClick={() => decide(false)}>거절</button>
            <button type="button" className={styles.allow} onClick={() => decide(true)}>허용</button>
          </div>
        </>
      ) : <p className={styles.state} data-status={status}>{line(status, output)}</p>}
    </div>
  );
}
