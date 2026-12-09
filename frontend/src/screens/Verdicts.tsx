import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Cell } from '../components/Cell';
import { Group } from '../components/Group';
import { IconBack } from '../components/icons';
import { Screen } from '../components/Screen';
import { TopBar } from '../components/TopBar';
import { VerdictCard, actionKo, itemTitle } from '../components/VerdictCard';
import { qosInbox, qosShow, type QosInbox, type QosShow } from '../lib/api';
import bar from './StockScreen.module.css';
import styles from './Verdicts.module.css';

/** 판정: what waits in QOS. Blind items and audit samples open the same card. */
export function Verdicts() {
  const navigate = useNavigate();
  const [inbox, setInbox] = useState<QosInbox | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { qosInbox().then(setInbox, () => setFailed(true)); }, []);
  const open = (id: string) => () => navigate(`/stocks/verdicts/${encodeURIComponent(id)}`);

  return (
    <div className={styles.scroll}>
      <TopBar title="판정" right={inbox?.halted ? <span className={styles.halt}>정지됨</span> : undefined} />
      {failed && <p className={styles.hint}>불러오지 못했습니다</p>}
      {!inbox && !failed && <p className={styles.hint}>불러오는 중…</p>}
      {inbox && (
        <>
          <Group header="판정 대기">
            <p className={styles.sub}>AI가 뽑은 주장이나 변경 제안이 내 결정을 기다립니다</p>
            {inbox.pending.length === 0 && <Cell title="대기 중인 항목이 없습니다" />}
            {inbox.pending.map((x) => <Cell key={x.id} title={itemTitle(x.action, x.summary)} subtitle={`${actionKo(x.action)}${x.blind ? ' · 눈가림' : ''}`} onClick={open(x.id)} />)}
          </Group>
          <Group header="감사 표본">
            <p className={styles.sub}>이미 반영된 것 중 다시 확인할 표본입니다</p>
            {inbox.audit.length === 0 && <Cell title="표본이 없습니다" />}
            {inbox.audit.map((x) => <Cell key={x.id} title={itemTitle(x.action, x.summary)} subtitle={`${actionKo(x.action)} · 눈가림`} onClick={open(x.id)} />)}
          </Group>
        </>
      )}
    </div>
  );
}

export function VerdictDetail() {
  const { id = '' } = useParams();
  const [data, setData] = useState<QosShow | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { qosShow(id).then(setData, () => setFailed(true)); }, [id]);
  return (
    <Screen>
      <header className={bar.bar}>
        <Link to="/stocks/verdicts" aria-label="뒤로" className={bar.rb}><IconBack /></Link>
        <div className={bar.mid}><b>판정</b></div>
        <span className={bar.rbGap} />
      </header>
      <div className={styles.scroll}>
        {failed && <p className={styles.hint}>불러오지 못했습니다</p>}
        {data && <VerdictCard data={data} />}
      </div>
    </Screen>
  );
}
