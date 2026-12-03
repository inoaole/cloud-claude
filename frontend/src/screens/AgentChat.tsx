import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { getPtyToken } from '../lib/api';
import { Composer } from '../components/Composer';
import { Chips } from '../components/Chips';
import type { Conn } from './DeviceConsole';
import styles from './AgentChat.module.css';
import { dayLabel, sourcesOf } from '../lib/sources';
import { ApprovalCard, type ApprovalCardData } from '../components/ApprovalCard';

// ── Turn-group model (design-review D5 + codex #1) ────────────────────────────
// Each user prompt = a Turn: the prompt + ordered blocks (assistant text / tool chips) +
// a status + a work summary. A turn's events target the LAST turn (the active one).
type ToolStatus = 'running' | 'done' | 'failed';
type Block =
  | { kind: 'assistant'; text: string; streaming: boolean }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown>; status: ToolStatus; output: string; expanded: boolean }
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
  | { type: 'TOOL_USE'; id: string; name: string; input: Record<string, unknown> }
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
        blocks: [...closeStreaming(t.blocks), { kind: 'tool', id: a.id, name: a.name, input: a.input, status: 'running', output: '', expanded: false }],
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
        errorText: a.ok ? undefined : (a.text || 'The turn failed. If this device just started, the AI may need re-authentication.'),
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
            next = reducer(next, { type: 'TOOL_USE', id: String(e.id), name: String(e.name), input: (e.input as Record<string, unknown>) ?? {} });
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
const approvalOnly = (t: Turn) => t.prompt === '' && t.blocks.length > 0 && t.blocks.every((b) => b.kind === 'approval');

// ── Tool presentation ─────────────────────────────────────────────────────────
const EDIT = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const READ = /^(Read|Glob|Grep|LS)$/;
function toolCategory(name: string): 'edit' | 'run' | 'read' | 'other' {
  if (EDIT.test(name)) return 'edit';
  if (name === 'Bash') return 'run';
  if (READ.test(name)) return 'read';
  return 'other';
}
function toolTarget(name: string, input: Record<string, unknown>): string {
  if (name === 'Bash') return String(input.command ?? '');
  const path = input.file_path ?? input.path ?? input.pattern;
  if (typeof path === 'string') return path.split('/').pop() || path;
  const first = Object.values(input)[0];
  return typeof first === 'string' ? first : '';
}
function summarize(blocks: Block[]) {
  let edited = 0, ran = 0, read = 0, failed = 0;
  for (const b of blocks) {
    if (b.kind !== 'tool') continue;
    if (b.status === 'failed') failed += 1;
    const cat = toolCategory(b.name);
    if (cat === 'edit') edited += 1; else if (cat === 'run') ran += 1; else if (cat === 'read') read += 1;
  }
  const parts = [];
  if (edited) parts.push(`Edited ${edited}`);
  if (ran) parts.push(`Ran ${ran}`);
  if (read) parts.push(`Read ${read}`);
  if (failed) parts.push(`Failed ${failed}`);
  return parts.join(' · ');
}

const rid = () => Math.random().toString(36).slice(2, 10);
const STARTERS = ['explain this repo', 'run the tests', 'what changed recently?', 'fix the failing test'];
const TERMINAL_STATUS_TEXT: Record<string, string> = {
  output_limit: 'This Agent session reached its output limit.',
  client_too_slow: 'This Agent session stopped because the connection could not keep up.',
  idle_timeout: 'This Agent session closed after 30 minutes of inactivity.',
};
const BUSY_TEXT = 'A task is already running in this chat.';
// A closed socket no longer means a dead Agent: the hub keeps it working and replays the chat.
const DEFAULT_CLOSE_TEXT = 'Connection closed. The Agent may still be working. Reopen this chat to catch up.';
const CLOSE_TEXT: Record<number, string> = {
  4006: 'The hub is at its Agent session limit. End a session you no longer need, then reopen this chat.',
};

/** Agent mode body — chat with claude on the device over /agent, in a specific session. */
/** The home screen's conversation (DESIGN.md Companion bubbles): mine pale blue on the right, the
    assistant's gray on the left, tool use as a quiet line between them. No starters, no footers. */
function HomeTranscript({ turns, closedText }: { turns: Turn[]; closedText: string }) {
  // The assistant only has hub tools: what it looked at shows once, as the answer's source line.
  const now = Date.now();
  let shownDay = '';
  return (
    <>
      {turns.length === 0 && <div className={styles.day}>오늘</div>}
      {turns.length === 0 && <p className={styles.bubA} data-who="assistant">무엇을 도와드릴까요?</p>}
      {turns.map((t) => {
        const day = t.at != null ? dayLabel(t.at, now) : '';
        const divider = day && day !== shownDay;
        if (day) shownDay = day;
        const sources = sourcesOf(t.blocks);
        return (
          <section key={t.id} className={styles.homeTurn}>
            {divider && <div className={styles.day}>{day}</div>}
            {t.prompt !== '(earlier)' && t.prompt !== '' && <p className={styles.bubMe} data-who="me">{t.prompt}</p>}
            {t.blocks.map((b, i) => (b.kind === 'assistant'
              ? <p key={i} className={styles.bubA} data-who="assistant">{b.text}{b.streaming && <span className={styles.caret} />}</p>
              : b.kind === 'approval' ? <ApprovalCard key={b.approval.id} approval={b.approval} /> : null))}
            {sources.length > 0 && t.status !== 'running' && <p className={styles.sources}>출처 · {sources.join(' · ')}</p>}
            {t.status === 'running' && !t.blocks.some((b) => b.kind === 'assistant' && b.streaming) && (
              <p className={`${styles.bubA} ${styles.typing}`} data-who="assistant" aria-label="일하는 중">···</p>
            )}
            {t.status === 'failed' && <p className={styles.note}>실패했어요{t.errorText ? ` · ${t.errorText}` : ''}</p>}
            {t.status === 'stopped' && <p className={styles.note}>멈췄어요</p>}
          </section>
        );
      })}
      {closedText && turns.length > 0 && <p className={styles.note}>{closedText}</p>}
    </>
  );
}

export function AgentChat({ id, sessionId, label, onStatus, variant = 'console', onBusy }: {
  id: string;
  sessionId: string;
  label: string;
  onStatus: (c: Conn) => void;
  /** 'home' = Companion bubbles for the home screen; 'console' = the device console's view. */
  variant?: 'home' | 'console';
  /** Told whenever a turn starts or ends, for the home screen's "doing" line and face. */
  onBusy?: (busy: boolean) => void;
}) {
  const [turns, dispatch] = useReducer(reducer, []);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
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
              break;
            }
            case 'assistant_delta': dispatch({ type: 'DELTA', text: String(m.text ?? '') }); break;
            case 'assistant': dispatch({ type: 'ASSISTANT', text: String(m.text ?? '') }); break;
            case 'morning':
            case 'note': dispatch({ type: 'MORNING', text: String(m.text ?? ''), at: Number(m.at) || Date.now() }); break;
            case 'approval': dispatch(approvalAction(m as HistoryEvent, Date.now())); break;
            case 'approval_update': dispatch({ type: 'APPROVAL_UPDATE', id: String(m.id), status: m.status as ApprovalCardData['status'], output: m.output == null ? null : String(m.output) }); break;
            case 'tool_use': dispatch({ type: 'TOOL_USE', id: String(m.id), name: String(m.name), input: (m.input as Record<string, unknown>) ?? {} }); break;
            case 'tool_result': dispatch({ type: 'TOOL_RESULT', id: String(m.id), ok: Boolean(m.ok), output: String(m.output ?? '') }); break;
            case 'result': dispatch({ type: 'CLOSE', ok: Boolean(m.ok), ms: (m.ms as number) ?? null, text: m.ok ? null : String(m.text ?? ''), now: Date.now() }); setBusy(false); break;
            case 'status': {
              if (m.state === 'busy') {
                // The hub refused this prompt: end the optimistic turn with the reason.
                dispatch({ type: 'CLOSE', ok: false, ms: null, text: BUSY_TEXT, now: Date.now() });
                setBusy(false);
                break;
              }
              const text = TERMINAL_STATUS_TEXT[String(m.state ?? '')];
              if (text) { ended = text; finalizeActive(text); }
              break;
            }
            case 'exit': ended = 'The Agent process exited.'; finalizeActive(ended); break;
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
    if (!t || busy || !ready || ws?.readyState !== WebSocket.OPEN) return;
    dispatch({ type: 'START', id: rid(), prompt: t, now: Date.now(), at: Date.now() });
    setBusy(true);
    ws.send(JSON.stringify({ type: 'user', text: t }));
  }, [busy, ready]);

  const onSend = () => { send(input); setInput(''); };
  const stop = () => { wsRef.current?.send(JSON.stringify({ type: 'stop' })); dispatch({ type: 'STOP' }); setBusy(false); };

  return (
    <div className={`${styles.chat} ${variant === 'console' ? styles.console : ''}`}>
      <div className={variant === 'home' ? styles.homeList : styles.transcript} ref={scrollRef} onScroll={onListScroll}>
        {variant === 'home' ? <HomeTranscript turns={turns} closedText={closedText} /> : <>
        {turns.length === 0 && (
          <p className={styles.empty}>{closedText || `Chatting with your AI on ${label}. Ask it to explain, edit, run, or fix — you'll see every tool it uses.`}</p>
        )}
        {turns.map((t) => (approvalOnly(t) ? (
          <section key={t.id} className={styles.turn}>
            {t.blocks.map((b) => (b.kind === 'approval' ? <ApprovalCard key={b.approval.id} approval={b.approval} /> : null))}
          </section>
        ) : (
          <section key={t.id} className={styles.turn}>
            <header className={styles.prompt}><span className={styles.you}>You</span> {t.prompt}</header>
            <div className={styles.blocks}>
              {t.blocks.map((b, i) => b.kind === 'assistant'
                ? <p key={i} className={styles.assistant}>{b.text}{b.streaming && <span className={styles.caret} />}</p>
                : b.kind === 'approval' ? <ApprovalCard key={b.approval.id} approval={b.approval} /> : (
                  <div key={b.id} className={`${styles.tool} ${styles[`t_${toolCategory(b.name)}`]}`}>
                    <button type="button" className={styles.toolHead} onClick={() => dispatch({ type: 'TOGGLE', turnId: t.id, toolId: b.id })}>
                      <span className={styles.toolState}>{b.status === 'running' ? '⋯' : b.status === 'failed' ? '✗' : '✓'}</span>
                      <span className={styles.toolName}>{b.name}</span>
                      <span className={styles.toolTarget}>{toolTarget(b.name, b.input)}</span>
                    </button>
                    {b.expanded && (
                      <pre className={styles.toolBody}>{`$ ${JSON.stringify(b.input)}\n\n${b.output || '(no output)'}`}</pre>
                    )}
                  </div>
                ))}
            </div>
            {t.errorText && <p className={styles.errorText}>{t.errorText}</p>}
            <footer className={styles.turnFoot}>
              {t.status === 'running' ? <span className={styles.running}>AI is working…</span> : (
                <>
                  <span className={t.status === 'failed' ? styles.fail : t.status === 'stopped' ? styles.muted : styles.ok}>
                    {t.status === 'failed' ? 'Failed' : t.status === 'stopped' ? 'Stopped' : 'Done'}
                  </span>
                  {summarize(t.blocks) && <span className={styles.summary}>{summarize(t.blocks)}</span>}
                  {t.ms != null && <span className={styles.dur}>~{(t.ms / 1000).toFixed(1)}s</span>}
                </>
              )}
            </footer>
          </section>
        )))}
        </>}
      </div>

      {variant === 'console' && turns.length === 0 && ready && <Chips items={STARTERS} onPick={send} />}

      {variant === 'home' ? (
        <Composer
          value={input} onChange={setInput} onSubmit={onSend}
          ready={ready} busy={busy} onStop={stop}
          placeholder={ready ? '메시지' : closedText ? '연결이 끊겼어요' : '연결하는 중…'} ariaLabel="메시지"
          sendLabel="보내기" stopLabel="멈추기"
        />
      ) : (
        <Composer
          value={input} onChange={setInput} onSubmit={onSend}
          ready={ready} busy={busy} onStop={stop}
          placeholder={ready ? 'Message AI…' : closedText ? 'Connection closed' : 'Connecting…'} ariaLabel="Message"
        />
      )}
    </div>
  );
}
