import { useCallback, useEffect, useState } from 'react';
import { killAgentSession, listAgentSessions, type AgentSession } from '../lib/api';
import { useMe } from '../lib/me';
import styles from './AgentSessions.module.css';

const ago = (ms: number): string => {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  if (m < 1440) return `${Math.round(m / 60)}시간 전`;
  return `${Math.round(m / 1440)}일 전`;
};

/** 이전 대화: a device's conversations, newest first. Coding tasks live in the code tab, and the home
    assistant's conversation (on the hub) lives on home, not here. */
export function AgentSessions({ device, onOpen }: { device: string; onOpen: (s: AgentSession) => void }) {
  const [sessions, setSessions] = useState<AgentSession[] | null>(null);
  const { homeSessionId } = useMe();

  const refresh = useCallback(() => {
    listAgentSessions(device)
      .then((all) => setSessions(all.filter((s) => !s.repo && s.id !== homeSessionId).sort((a, b) => b.createdAt - a.createdAt)))
      .catch(() => setSessions([]));
  }, [device, homeSessionId]);

  useEffect(() => refresh(), [refresh]);

  const remove = async (id: string) => {
    setSessions((prev) => prev?.filter((s) => s.id !== id) ?? null); // optimistic
    try { await killAgentSession(id); } finally { refresh(); }
  };

  if (sessions?.length === 0) return <p className={styles.empty}>아직 나눈 대화가 없어요.</p>;
  return (
    <div className={styles.card}>
      {sessions?.map((s) => (
        <div key={s.id} className={styles.row}>
          <button type="button" className={styles.open} onClick={() => onOpen(s)}>
            <span className={styles.title}>{s.title}</span>
            <span className={styles.age}>{ago(s.createdAt)}</span>
          </button>
          <button type="button" className={styles.kill} onClick={() => remove(s.id)} aria-label={`${s.title} 지우기`}>지우기</button>
        </div>
      ))}
    </div>
  );
}
