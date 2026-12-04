import { type ReactNode, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { getPtyToken } from '../lib/api';
import { Composer } from '../components/Composer';
import { Character, DEFAULT_WORKER, type CharacterSpec } from '../components/Character';
import { jobWho, useNow } from '../components/NowBar';
import { josa } from '../lib/josa';
import { useMe } from '../lib/me';
import type { Conn } from './DeviceConsole';
import styles from './AgentChat.module.css';
import { dayLabel, sourcesOf } from '../lib/sources';
import { stepLabel } from '../lib/steps';
import { ApprovalCard, type ApprovalCardData } from '../components/ApprovalCard';

// ── Turn-group model (design-review D5 + codex #1) ────────────────────────────
// Each user prompt = a Turn: the prompt + ordered blocks (assistant text / tool chips) +
// a status + a work summary. A turn's events target the LAST turn (the active one).
type ToolStatus = 'running' | 'done' | 'failed';
type Block =
  | { kind: 'assistant'; text: string; streaming: boolean }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown>; status: ToolStatus; output: string; expanded: boolean; at?: number }
  | { kind: 'approval'; approval: ApprovalCardData };
interface Turn {
  id: string; prompt: string; blocks: Block[];
  status: 'running' | 'done' | 'stopped' | 'failed';
  startedAt: number; endedAt?: number; ms?: number | null; errorText?: string;
  /** When it was asked (or posted, for the morning message); absent in stage 2 transcripts. */
  at?: number;
}

/** One replayed event from the hub's session transcript (`{type:'history', events}`).
    Same shape as a live WS event, minus `assistant_delta`, which is not stored. */
type HistoryEvent = { type: string; [k: string]: unknown };

type Action =
  | { type: 'START'; id: string; prompt: string; now: number; at?: number }
  | { type: 'MORNING'; text: string; at: number }
  | { type: 'APPROVAL'; approval: ApprovalCardData; at: number }
  | { type: 'APPROVAL_UPDATE'; id: string; status: ApprovalCardData['status']; output: string | null }
  | { type: 'DELTA'; text: string }
  | { type: 'ASSISTANT'; text: string }
  | { type: 'TOOL_USE'; id: string; name: string; input: Record<string, unknown>; at?: number }
  | { type: 'TOOL_RESULT'; id: string; ok: boolean; output: string }
  | { type: 'CLOSE'; ok: boolean; ms: number | null; now: number; text?: string | null }
  | { type: 'STOP' }
  | { type: 'TOGGLE'; turnId: string; toolId: string }
  | { type: 'HYDRATE'; events: HistoryEvent[]; running: boolean; now: number };

const closeStreaming = (blocks: Block[]): Block[] =>
  blocks.map((b) => (b.kind === 'assistant' && b.streaming ? { ...b, streaming: false } : b));

/** A turn to hang orphaned events on. The hub replays `user` events so this is rare,
    but a mid-flight reattach can land assistant output before any prompt exists —
    and dropping it silently is what made the chat look empty. */
const orphanTurn = (now: number): Turn =>
  ({ id: rid(), prompt: '(earlier)', blocks: [], status: 'running', startedAt: now });

function reducer(turns: Turn[], a: Action): Turn[] {
  // Every non-START action targets the LAST turn. With no turns yet, `map` over an
  // empty array quietly discarded the event — so replayed and buffered output
  // vanished instead of rendering.
  // CLOSE and STOP end a turn; with no turn there is nothing to end, and inventing one
  // just to mark it failed put a phantom "(earlier) · Failed" in every empty chat that closed.
  const base = turns.length === 0 && !['START', 'MORNING', 'APPROVAL', 'APPROVAL_UPDATE', 'HYDRATE', 'TOGGLE', 'CLOSE', 'STOP'].includes(a.type)
    ? [orphanTurn(Date.now())]
    : turns;
  const lastIdx = base.length - 1;
  const upd = (fn: (t: Turn) => Turn) => base.map((t, i) => (i === lastIdx ? fn(t) : t));
  turns = base;
  switch (a.type) {
    case 'START':
      return [...turns, { id: a.id, prompt: a.prompt, blocks: [], status: 'running', startedAt: a.now, at: a.at }];
    case 'MORNING': {
      // The hub's own message, a turn with no prompt. It never lands inside a running turn.
      const turn: Turn = { id: rid(), prompt: '', blocks: [{ kind: 'assistant', text: a.text, streaming: false }], status: 'done', startedAt: a.at, at: a.at };
      const last = turns[turns.length - 1];
      return last?.status === 'running' ? [...turns.slice(0, -1), turn, last] : [...turns, turn];
    }
    case 'APPROVAL': {
      // The hub asks before pushing: a card of its own, like the morning message.
      const turn: Turn = { id: rid(), prompt: '', blocks: [{ kind: 'approval', approval: a.approval }], status: 'done', startedAt: a.at, at: a.at };
      const last = turns[turns.length - 1];
      return last?.status === 'running' ? [...turns.slice(0, -1), turn, last] : [...turns, turn];
    }
    case 'APPROVAL_UPDATE':
      return turns.map((t) => (!t.blocks.some((b) => b.kind === 'approval' && b.approval.id === a.id) ? t : {
        ...t,
        blocks: t.blocks.map((b) => (b.kind === 'approval' && b.approval.id === a.id
          ? { ...b, approval: { ...b.approval, status: a.status, output: a.output } } : b)),
      }));
    case 'DELTA':
      return upd((t) => {
        const last = t.blocks[t.blocks.length - 1];
        if (last?.kind === 'assistant' && last.streaming) {
          return { ...t, blocks: [...t.blocks.slice(0, -1), { ...last, text: last.text + a.text }] };
        }
        return { ...t, blocks: [...t.blocks, { kind: 'assistant', text: a.text, streaming: true }] };
      });
    case 'ASSISTANT':
      return upd((t) => {
        const last = t.blocks[t.blocks.length - 1];
        if (last?.kind === 'assistant' && last.streaming) {
          return { ...t, blocks: [...t.blocks.slice(0, -1), { ...last, text: a.text, streaming: false }] };
        }
        return a.text ? { ...t, blocks: [...t.blocks, { kind: 'assistant', text: a.text, streaming: false }] } : t;
      });
    case 'TOOL_USE':
      return upd((t) => ({
        ...t,
        blocks: [...closeStreaming(t.blocks), { kind: 'tool', id: a.id, name: a.name, input: a.input, status: 'running', output: '', expanded: false, at: a.at }],
      }));
    case 'TOOL_RESULT':
      return upd((t) => ({
        ...t,
        blocks: t.blocks.map((b) => (b.kind === 'tool' && b.id === a.id ? { ...b, status: a.ok ? 'done' : 'failed', output: a.output } : b)),
      }));
    case 'CLOSE':
      return upd((t) => t.status !== 'running' ? t : ({
        ...t,
        status: a.ok ? 'done' : 'failed',
        ms: a.ms, endedAt: a.now, blocks: closeStreaming(t.blocks),
        errorText: a.ok ? undefined : (a.text || '이번 일을 끝내지 못했어요. 기기가 막 켜졌다면 다시 로그인이 필요할 수 있어요.'),
      }));
    case 'STOP':
      return upd((t) => (t.status === 'running' ? { ...t, status: 'stopped' } : t));
    case 'TOGGLE':
      return turns.map((t) => (t.id !== a.turnId ? t : {
        ...t, blocks: t.blocks.map((b) => (b.kind === 'tool' && b.id === a.toolId ? { ...b, expanded: !b.expanded } : b)),
      }));
    case 'HYDRATE': {
      // The hub's transcript is the truth: it has what happened while this screen was away,
      // so it replaces the turns on screen (replacing, not appending, is what avoids duplicates).
      let next: Turn[] = [];
      for (const e of a.events) {
        switch (e.type) {
          case 'user':
            next = reducer(next, { type: 'START', id: rid(), prompt: String(e.text ?? ''), now: a.now, at: typeof e.at === 'number' ? e.at : undefined });
            break;
          case 'morning':
          case 'note': // a workspace task's preparation steps, said by the hub
            next = reducer(next, { type: 'MORNING', text: String(e.text ?? ''), at: Number(e.at) || a.now });
            break;
          case 'approval':
            next = reducer(next, approvalAction(e, a.now));
            break;
          case 'approval_update':
            next = reducer(next, { type: 'APPROVAL_UPDATE', id: String(e.id), status: e.status as ApprovalCardData['status'], output: e.output == null ? null : String(e.output) });
            break;
          case 'assistant':
            next = reducer(next, { type: 'ASSISTANT', text: String(e.text ?? '') });
            break;
          case 'tool_use':
            next = reducer(next, { type: 'TOOL_USE', id: String(e.id), name: String(e.name), input: (e.input as Record<string, unknown>) ?? {}, at: typeof e.at === 'number' ? e.at : undefined });
            break;
          case 'tool_result':
            next = reducer(next, { type: 'TOOL_RESULT', id: String(e.id), ok: Boolean(e.ok), output: String(e.output ?? '') });
            break;
          case 'result':
            next = reducer(next, { type: 'CLOSE', ok: Boolean(e.ok), ms: (e.ms as number) ?? null, text: e.ok ? null : String(e.text ?? ''), now: a.now });
            break;
          default:
            break; // thinking / status / exit carry nothing to rebuild
        }
      }
      // An open turn is only "stopped" if the hub says nothing is in flight. The child
      // now survives a detach, so the usual case is that it really is still working —
      // marking that Stopped would be a lie, and would invite a second prompt on top.
      if (a.running) return next;
      return next.map((t, i) => (i === next.length - 1 && t.status === 'running'
        ? { ...t, status: 'stopped', blocks: closeStreaming(t.blocks) } : t));
    }
    default:
      return turns;
  }
}

/** A hub `approval` event → the card it starts as (pending until an update says otherwise). */
function approvalAction(e: HistoryEvent, now: number): Action {
  return {
    type: 'APPROVAL',
    at: Number(e.at) || now,
    approval: {
      id: String(e.id), repo: String(e.repo ?? ''), branch: String(e.branch ?? ''), device: String(e.device ?? ''),
      command: String(e.command ?? ''), status: 'pending', output: null,
    },
  };
}
const rid = () => Math.random().toString(36).slice(2, 10);
const TERMINAL_STATUS_TEXT: Record<string, string> = {
  output_limit: '이 대화가 출력 한도에 닿았어요.',
  client_too_slow: '연결이 따라오지 못해서 이 대화를 멈췄어요.',
  idle_timeout: '30분 동안 아무 일이 없어서 이 대화를 닫았어요.',
};
// A closed socket no longer means a dead Agent: the hub keeps it working and replays the chat.
const DEFAULT_CLOSE_TEXT = '연결이 끊겼어요. 작업은 계속될 수 있어요. 다시 열면 이어서 보여 드려요.';
const CLOSE_TEXT: Record<number, string> = {
  4006: '허브의 대화 수가 가득 찼어요. 안 쓰는 대화를 지우고 다시 열어 주세요.',
};

const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** A turn's tool calls as one card of Korean lines (spec 4.1); tap a line for its output. */
function StepsCard({ tools, onToggle }: { tools: Extract<Block, { kind: 'tool' }>[]; onToggle: (toolId: string) => void }) {
  return (
    <div className={styles.steps}>
      {tools.map((b) => (
        <div key={b.id} className={styles.step}>
          <button type="button" className={styles.stepHead} onClick={() => onToggle(b.id)} aria-expanded={b.expanded}>
            <span className={`${styles.mark} ${b.status === 'done' ? styles.markOk : ''}`} aria-hidden />
            <span className={styles.stepLabel}>{stepLabel(b.name, b.input)}</span>
            {b.at != null && <em className={styles.stepAt}>{hhmm(b.at)}</em>}
          </button>
          {b.expanded && <pre className={styles.stepOut}>{(b.output || '출력 없음').split('\n').slice(0, 20).join('\n')}</pre>}
        </div>
      ))}
    </div>
  );
}

/** The conversation (DESIGN.md Companion bubbles): mine pale blue on the right, the speaker's gray on
    the left. Home shows what the assistant looked at as a source line; tasks and devices show their
    steps as a card, and an avatar beside the speaker. */
function Transcript({ turns, closedText, avatar, steps, onToggle, renderAssistant }: {
  turns: Turn[]; closedText: string; avatar?: CharacterSpec; steps: boolean;
  onToggle: (turnId: string, toolId: string) => void;
  renderAssistant?: (text: string) => ReactNode | null;
}) {
  const now = Date.now();
  let shownDay = '';
  const bubble = (key: string | number, text: string, streaming: boolean, face: 'smile' | 'work', first: boolean) => {
    const p = <p key={avatar ? undefined : key} className={styles.bubA} data-who="assistant">{text}{streaming && <span className={styles.caret} />}</p>;
    if (!avatar) return p;
    return (
      <div key={key} className={styles.says}>
        {first ? <Character kind={avatar.kind} color={avatar.color} face={face} size={30} /> : <span className={styles.avatarGap} />}
        {p}
      </div>
    );
  };
  return (
    <>
      {turns.length === 0 && <div className={styles.day}>오늘</div>}
      {turns.length === 0 && bubble('hello', '무엇을 도와드릴까요?', false, 'smile', true)}
      {turns.map((t) => {
        const day = t.at != null ? dayLabel(t.at, now) : '';
        const divider = day && day !== shownDay;
        if (day) shownDay = day;
        const sources = steps ? [] : sourcesOf(t.blocks);
        const tools = t.blocks.filter((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool');
        const face = t.status === 'running' ? 'work' : 'smile';
        let spoke = false;
        return (
          <section key={t.id} className={styles.homeTurn}>
            {divider && <div className={styles.day}>{day}</div>}
            {t.prompt !== '(earlier)' && t.prompt !== '' && <p className={styles.bubMe} data-who="me">{t.prompt}</p>}
            {steps && tools.length > 0 && <StepsCard tools={tools} onToggle={(toolId) => onToggle(t.id, toolId)} />}
            {t.blocks.map((b, i) => {
              if (b.kind === 'approval') return <ApprovalCard key={b.approval.id} approval={b.approval} />;
              if (b.kind !== 'assistant') return null;
              const first = !spoke;
              spoke = true;
              // A finished answer may be drawn by the screen (the stock ask's card) instead of a bubble.
              const custom = b.streaming ? null : renderAssistant?.(b.text) ?? null;
              if (custom) {
                return (
                  <div key={i} className={styles.says}>
                    {avatar && (first ? <Character kind={avatar.kind} color={avatar.color} face={face} size={30} /> : <span className={styles.avatarGap} />)}
                    {custom}
                  </div>
                );
              }
              return bubble(i, b.text, b.streaming, face, first);
            })}
            {sources.length > 0 && t.status !== 'running' && <p className={styles.sources}>출처 · {sources.join(' · ')}</p>}
            {t.status === 'running' && !t.blocks.some((b) => b.kind === 'assistant' && b.streaming) && (
              <p className={`${styles.bubA} ${styles.typing}`} data-who="assistant" aria-label="일하는 중">···</p>
            )}
            {t.status === 'failed' && <p className={styles.note}>실패했어요{t.errorText ? ` · ${t.errorText}` : ''}</p>}
            {t.status === 'stopped' && <p className={styles.note}>멈췄어요</p>}
          </section>
        );
      })}
      {closedText && <p className={styles.note}>{closedText}</p>}
    </>
  );
}

/** Waiting for the workspace: who holds it, and a way to take the question back. */
function WaitCard({ deviceId, sessionId, onCancel }: { deviceId: string; sessionId: string; onCancel: () => void }) {
  const me = useMe();
  const job = useNow().find((j) => j.state === 'running' && j.deviceId === deviceId && j.id !== sessionId);
  const who = job ? jobWho(job, me) : '';
  const c = job && (job.kind === 'home' || job.kind === 'stock' ? { kind: 'sprout' as const, color: me.color } : job.character ?? DEFAULT_WORKER);
  return (
    <div className={styles.wait}>
      <div className={styles.waitRow}>
        {c && <span className={styles.waitFace}><Character kind={c.kind} color={c.color} face="work" size={28} /></span>}
        <b>{job ? `${who}${josa(who, '이/가')} ${job.title}${josa(job.title, '을/를')} 하고 있어요` : '앞 일이 끝나면 바로 시작해요'}</b>
      </div>
      <p>끝나면 바로 시작해요. 다시 보내지 않아도 돼요.</p>
      <button type="button" className={styles.waitCancel} onClick={onCancel}>취소</button>
    </div>
  );
}

export function AgentChat({ id, sessionId, onStatus, onBusy, avatar, steps = false, placeholder = '메시지', renderAssistant }: {
  id: string;
  sessionId: string;
  label: string;
  onStatus: (c: Conn) => void;
  /** The speaker's character beside its bubbles (tasks and devices; home has it in the header). */
  avatar?: CharacterSpec;
  /** Show each turn's tool calls as a steps card (tasks and devices) instead of a source line. */
  steps?: boolean;
  placeholder?: string;
  /** Draws a finished assistant answer itself (return null to keep the bubble). */
  renderAssistant?: (text: string) => ReactNode | null;
  /** Told whenever a turn starts or ends, for the home screen's "doing" line and face. */
  onBusy?: (busy: boolean) => void;
}) {
  const [turns, dispatch] = useReducer(reducer, []);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const onBusyRef = useRef(onBusy);
  onBusyRef.current = onBusy;
  useEffect(() => { onBusyRef.current?.(busy); }, [busy]);
  const [ready, setReady] = useState(false);
  const [closedText, setClosedText] = useState('');
  const wsRef = useRef<WebSocket | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const connectRef = useRef<() => void>(() => {});
  // A parent may pass a new onStatus on every render; reconnecting for that would replay history.
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  useEffect(() => {
    let disposed = false;
    let connecting = false; // a token is being fetched; wsRef is still empty

    const connect = async () => {
      if (connecting) return;
      connecting = true;
      onStatusRef.current('connecting'); setReady(false); setClosedText('');
      try {
        const token = await getPtyToken();
        if (disposed) return;
        const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
        const ws = new WebSocket(`${scheme}://${window.location.host}/agent?device=${encodeURIComponent(id)}&session=${sessionId}&token=${token}`);
        wsRef.current = ws;
        ws.onopen = () => { onStatusRef.current('connected'); setReady(true); };
        let ended = ''; // why the Agent itself stopped, if it said so before the socket closed
        const finalizeActive = (text: string) => {
          dispatch({ type: 'CLOSE', ok: false, ms: null, text, now: Date.now() });
          setBusy(false);
          setReady(false);
        };
        ws.onmessage = (ev) => {
          let m: { type: string; [k: string]: unknown };
          try { m = JSON.parse(ev.data); } catch { return; }
          switch (m.type) {
            case 'history': {
              // `running` = the agent kept working while the app was closed. Restore the
              // busy state too, or the composer would accept a prompt mid-turn.
              const live = Boolean(m.running);
              dispatch({ type: 'HYDRATE', events: (m.events as HistoryEvent[]) ?? [], running: live, now: Date.now() });
              setBusy(live);
              // 0.18.0: what was sent and waits for its turn (the hub starts it on its own).
              setPending(typeof m.pending === 'string' ? m.pending : null);
              break;
            }
            case 'assistant_delta': dispatch({ type: 'DELTA', text: String(m.text ?? '') }); break;
            case 'assistant': dispatch({ type: 'ASSISTANT', text: String(m.text ?? '') }); break;
            case 'morning':
            case 'note': dispatch({ type: 'MORNING', text: String(m.text ?? ''), at: Number(m.at) || Date.now() }); break;
            case 'approval': dispatch(approvalAction(m as HistoryEvent, Date.now())); break;
            case 'approval_update': dispatch({ type: 'APPROVAL_UPDATE', id: String(m.id), status: m.status as ApprovalCardData['status'], output: m.output == null ? null : String(m.output) }); break;
            case 'tool_use': dispatch({ type: 'TOOL_USE', id: String(m.id), name: String(m.name), input: (m.input as Record<string, unknown>) ?? {}, at: typeof m.at === 'number' ? m.at : undefined }); break;
            case 'tool_result': dispatch({ type: 'TOOL_RESULT', id: String(m.id), ok: Boolean(m.ok), output: String(m.output ?? '') }); break;
            case 'result': dispatch({ type: 'CLOSE', ok: Boolean(m.ok), ms: (m.ms as number) ?? null, text: m.ok ? null : String(m.text ?? ''), now: Date.now() }); setBusy(false); break;
            case 'status': {
              // (A hub before 0.18.0 sent state 'busy' to refuse; the hub now never refuses.)
              const text = TERMINAL_STATUS_TEXT[String(m.state ?? '')];
              if (text) { ended = text; finalizeActive(text); }
              break;
            }
            case 'exit': ended = '작업 프로그램이 끝났어요.'; finalizeActive(ended); break;
            case 'error': onStatusRef.current('error'); break;
            default: break;
          }
        };
        ws.onclose = (ev) => {
          if (!disposed) {
            wsRef.current = null;
            const text = ended || CLOSE_TEXT[ev.code] || DEFAULT_CLOSE_TEXT;
            setClosedText(text);
            finalizeActive(text);
            onStatusRef.current('closed');
          }
        };
        ws.onerror = () => { if (!disposed) onStatusRef.current('error'); };
      } catch {
        if (!disposed) onStatusRef.current('error');
      } finally {
        connecting = false;
      }
    };
    connectRef.current = () => { void connect(); };
    void connect();
    // Back from the background: always reopen. iOS often leaves a dead socket looking OPEN, and a
    // prompt sent on it would be lost; the hub answers a new socket with the full history.
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || disposed || connecting) return;
      const old = wsRef.current;
      if (old) {
        old.onopen = null; old.onmessage = null; old.onclose = null; old.onerror = null;
        try { old.close(); } catch { /* already gone */ }
        wsRef.current = null;
      }
      void connect();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisible);
      try { wsRef.current?.close(); } catch { /* noop */ }
    };
  }, [id, sessionId]);

  useEffect(() => { scrollRef.current?.scrollTo?.({ top: scrollRef.current.scrollHeight }); }, [turns]);

  // When the keyboard opens the list gets shorter from the bottom: a chat that was at its end stays there.
  const atBottom = useRef(true);
  const onListScroll = () => {
    const el = scrollRef.current;
    if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    // Next frame: the pinned screen's own resize listener (registered after this child's) must
    // shrink the list first, or the scroll is clamped to the old height.
    const keep = () => requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el && atBottom.current) el.scrollTo?.({ top: el.scrollHeight });
    });
    vv.addEventListener('resize', keep);
    return () => vv.removeEventListener('resize', keep);
  }, []);

  const send = useCallback((text: string) => {
    const t = text.trim();
    const ws = wsRef.current;
    if (!t || !ready || ws?.readyState !== WebSocket.OPEN) return;
    // While a turn runs the hub keeps it as pending and answers with the history that shows it.
    if (busy) { ws.send(JSON.stringify({ type: 'user', text: t })); return; }
    dispatch({ type: 'START', id: rid(), prompt: t, now: Date.now(), at: Date.now() });
    setBusy(true);
    ws.send(JSON.stringify({ type: 'user', text: t }));
  }, [busy, ready]);

  const onSend = () => { send(input); setInput(''); };
  const stop = () => { wsRef.current?.send(JSON.stringify({ type: 'stop' })); dispatch({ type: 'STOP' }); setBusy(false); };

  return (
    <div className={styles.chat}>
      <div className={styles.homeList} ref={scrollRef} onScroll={onListScroll}>
        <Transcript
          turns={turns} closedText={closedText} avatar={avatar} steps={steps} renderAssistant={renderAssistant}
          onToggle={(turnId, toolId) => dispatch({ type: 'TOGGLE', turnId, toolId })}
        />
        {pending && (
          <>
            <p className={`${styles.bubMe} ${styles.waiting}`} data-who="me">{pending}</p>
            {busy
              ? <p className={styles.waitTag}>이 답이 끝나면 이어서 물어볼게요</p>
              : <WaitCard deviceId={id} sessionId={sessionId} onCancel={() => wsRef.current?.send(JSON.stringify({ type: 'cancel' }))} />}
          </>
        )}
      </div>
      <Composer
        value={input} onChange={setInput} onSubmit={onSend}
        ready={ready} busy={busy} onStop={stop}
        placeholder={ready ? placeholder : closedText ? '연결이 끊겼어요' : '연결하는 중…'} ariaLabel="메시지"
        sendLabel="보내기" stopLabel="멈추기"
      />
    </div>
  );
}
