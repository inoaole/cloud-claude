import { useEffect, useRef, useState } from 'react';
import { Terminal as Xterm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { getPtyToken } from '../lib/api';
import type { Conn } from './DeviceConsole';
import styles from './Terminal.module.css';

const RETRY_DELAYS = [1000, 2000, 4000] as const;

const CLOSE_COPY: Readonly<Record<number, string>> = {
  4001: 'Terminal was replaced by another tab.',
  4002: 'Terminal closed after an idle timeout.',
  4003: 'Terminal output limit reached.',
  4005: 'Terminal client was too slow.',
  4006: 'Terminal hub is overloaded. Try again shortly.',
  1009: 'Terminal input was too large.',
};

const DEFAULT_CLOSE_COPY = 'Terminal disconnected.';

/** Terminal mode body — raw live pty over /pty (tmux). Header lives in DeviceConsole. */
/** `task` = an agent session id: that task's own terminal, opened in its folder (stage 4). */
export function Terminal({ id, task, onStatus }: { id: string; task?: string; onStatus: (c: Conn) => void }) {
  const mountRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<(() => void) | null>(null);
  const [closeCopy, setCloseCopy] = useState<string | null>(null);

  useEffect(() => {
    if (!mountRef.current) return;
    let disposed = false;
    let generation = 0;
    let attempt = 0;
    let retryTimer: number | undefined;
    const term = new Xterm({
      cursorBlink: true,
      fontSize: 14,
      fontFamily: '"SF Mono", ui-monospace, Menlo, monospace',
      theme: { background: '#000000', foreground: '#e6e6e6', cursor: '#0066cc' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(mountRef.current);
    fit.fit();

    let ws: WebSocket | null = null;
    const isCurrent = (socket: WebSocket, socketGeneration: number) => (
      !disposed && ws === socket && generation === socketGeneration
    );
    const detach = (socket: WebSocket) => {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      if (ws === socket) ws = null;
    };
    const sendResize = () => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    };
    const onResize = () => { try { fit.fit(); sendResize(); } catch { /* not ready */ } };
    window.visualViewport?.addEventListener('resize', onResize);
    window.addEventListener('resize', onResize);

    const finishClosed = (copy = DEFAULT_CLOSE_COPY) => {
      if (disposed) return;
      setCloseCopy(copy);
      onStatus('closed');
    };

    const scheduleRetry = () => {
      if (disposed) return;
      if (attempt >= RETRY_DELAYS.length) {
        finishClosed();
        return;
      }
      setCloseCopy(null);
      onStatus('reconnecting');
      const delay = RETRY_DELAYS[attempt];
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        attempt += 1;
        void connect(true);
      }, delay);
    };

    const connect = async (automaticRetry = false) => {
      const connectGeneration = ++generation;
      let token: string;
      try {
        token = await getPtyToken();
      } catch {
        if (disposed || generation !== connectGeneration) return;
        if (automaticRetry) scheduleRetry();
        else {
          setCloseCopy(DEFAULT_CLOSE_COPY);
          onStatus('error');
        }
        return;
      }
      if (disposed || generation !== connectGeneration) return;
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
      let next: WebSocket;
      try {
        next = new WebSocket(
          `${scheme}://${window.location.host}/pty?device=${encodeURIComponent(id)}${task ? `&task=${encodeURIComponent(task)}` : ''}&token=${encodeURIComponent(token)}`,
        );
      } catch {
        if (disposed || generation !== connectGeneration) return;
        if (automaticRetry) scheduleRetry();
        else {
          setCloseCopy(DEFAULT_CLOSE_COPY);
          onStatus('error');
        }
        return;
      }
      ws = next;
      next.binaryType = 'arraybuffer';
      next.onopen = () => {
        if (!isCurrent(next, connectGeneration)) return;
        attempt = 0;
        setCloseCopy(null);
        onStatus('connected');
        sendResize();
        term.focus();
      };
      next.onmessage = (ev) => {
        if (!isCurrent(next, connectGeneration)) return;
        term.write(typeof ev.data === 'string' ? ev.data : new Uint8Array(ev.data as ArrayBuffer));
      };
      next.onclose = (ev) => {
        if (!isCurrent(next, connectGeneration)) return;
        detach(next);
        generation += 1;
        if (ev.code === 1006 || ev.code === 1012) scheduleRetry();
        else finishClosed(CLOSE_COPY[ev.code] ?? DEFAULT_CLOSE_COPY);
      };
      next.onerror = () => {
        if (isCurrent(next, connectGeneration)) onStatus('error');
      };
    };

    const inputSubscription = term.onData((data) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(data);
    });

    retryRef.current = () => {
      if (disposed) return;
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      attempt = 0;
      setCloseCopy(null);
      onStatus('connecting');
      void connect();
    };

    void connect();

    return () => {
      disposed = true;
      generation += 1;
      retryRef.current = null;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      window.visualViewport?.removeEventListener('resize', onResize);
      window.removeEventListener('resize', onResize);
      inputSubscription.dispose();
      if (ws) {
        const active = ws;
        detach(active);
        try { active.close(); } catch { /* noop */ }
      }
      term.dispose();
    };
  }, [id, task, onStatus]);

  return (
    <div className={styles.shell}>
      <div className={styles.term} ref={mountRef} />
      {closeCopy && (
        <div className={styles.closed} role="status">
          <span>{closeCopy}</span>
          <button type="button" onClick={() => retryRef.current?.()} aria-label="Retry terminal connection">
            Retry
          </button>
        </div>
      )}
    </div>
  );
}
