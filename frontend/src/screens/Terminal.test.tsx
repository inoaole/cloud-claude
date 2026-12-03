import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  FitAddonMock,
  fitInstances,
  getPtyTokenMock,
  termInstances,
  XtermMock,
} = vi.hoisted(() => {
  const termInstances: Array<{
    cols: number;
    rows: number;
    dispose: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    loadAddon: ReturnType<typeof vi.fn>;
    onData: ReturnType<typeof vi.fn>;
    open: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
    emitData: (data: string) => void;
  }> = [];
  const fitInstances: Array<{ fit: ReturnType<typeof vi.fn> }> = [];

  const XtermMock = vi.fn(function () {
    let dataHandler: ((data: string) => void) | undefined;
    const instance = {
      cols: 80,
      rows: 24,
      dispose: vi.fn(),
      focus: vi.fn(),
      loadAddon: vi.fn(),
      onData: vi.fn((handler: (data: string) => void) => {
        dataHandler = handler;
        return { dispose: vi.fn() };
      }),
      open: vi.fn(),
      write: vi.fn(),
      emitData: (data: string) => dataHandler?.(data),
    };
    termInstances.push(instance);
    return instance;
  });

  const FitAddonMock = vi.fn(function () {
    const instance = { fit: vi.fn() };
    fitInstances.push(instance);
    return instance;
  });

  return {
    FitAddonMock,
    fitInstances,
    getPtyTokenMock: vi.fn(),
    termInstances,
    XtermMock,
  };
});

vi.mock('@xterm/xterm', () => ({ Terminal: XtermMock }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: FitAddonMock }));
vi.mock('../lib/api', () => ({ getPtyToken: getPtyTokenMock }));

import { Terminal } from './Terminal';

type OpenHandler = (event: Event) => void;
type MessageHandler = (event: MessageEvent) => void;
type CloseHandler = (event: CloseEvent) => void;
type ErrorHandler = (event: Event) => void;

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readonly url: string;
  binaryType: BinaryType = 'blob';
  readyState = FakeWebSocket.CONNECTING;
  onopen: OpenHandler | null = null;
  onmessage: MessageHandler | null = null;
  onclose: CloseHandler | null = null;
  onerror: ErrorHandler | null = null;
  sent: Array<string | ArrayBufferLike | Blob | ArrayBufferView> = [];
  close = vi.fn(() => {
    this.readyState = FakeWebSocket.CLOSED;
  });

  constructor(url: string | URL) {
    this.url = String(url);
    sockets.push(this);
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
    this.sent.push(data);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  message(data: string | ArrayBuffer) {
    this.onmessage?.(new MessageEvent('message', { data }));
  }

  emitClose(code: number, reason = '') {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code, reason }));
  }

  error() {
    this.onerror?.(new Event('error'));
  }
}

let sockets: FakeWebSocket[] = [];

const flushPromises = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

const openSocket = (socket: FakeWebSocket) => {
  act(() => socket.open());
};

const closeSocket = (socket: FakeWebSocket, code: number, reason = '') => {
  act(() => socket.emitClose(code, reason));
};

describe('Terminal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    termInstances.length = 0;
    fitInstances.length = 0;
    XtermMock.mockClear();
    getPtyTokenMock.mockReset();
    getPtyTokenMock.mockResolvedValue('token');
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gets a fresh token and reconnects without recreating xterm', async () => {
    const onStatus = vi.fn();
    getPtyTokenMock.mockResolvedValueOnce('t1').mockResolvedValueOnce('t2');
    render(<Terminal id="hub & home" onStatus={onStatus} />);
    await flushPromises();

    openSocket(sockets[0]);
    closeSocket(sockets[0], 1006);
    expect(onStatus).toHaveBeenLastCalledWith('reconnecting');

    await act(async () => vi.advanceTimersByTimeAsync(1000));

    expect(sockets[1].url).toContain('device=hub%20%26%20home');
    expect(sockets[1].url).toContain('token=t2');
    expect(getPtyTokenMock).toHaveBeenCalledTimes(2);
    expect(XtermMock).toHaveBeenCalledTimes(1);
  });

  it('uses exact 1, 2, and 4 second delays, then stops automatically', async () => {
    const onStatus = vi.fn();
    render(<Terminal id="hub" onStatus={onStatus} />);
    await flushPromises();
    openSocket(sockets[0]);
    closeSocket(sockets[0], 1006);

    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(sockets).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(sockets).toHaveLength(2);

    closeSocket(sockets[1], 1006);
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(sockets).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(sockets).toHaveLength(3);

    closeSocket(sockets[2], 1012);
    await act(async () => vi.advanceTimersByTimeAsync(3999));
    expect(sockets).toHaveLength(3);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(sockets).toHaveLength(4);

    closeSocket(sockets[3], 1006);
    await act(async () => vi.advanceTimersByTimeAsync(8000));
    expect(sockets).toHaveLength(4);
    expect(onStatus).toHaveBeenLastCalledWith('closed');
    expect(screen.getByRole('button', { name: 'Retry terminal connection' })).toBeInTheDocument();
  });

  it('retries a service restart close code', async () => {
    render(<Terminal id="hub" onStatus={() => {}} />);
    await flushPromises();

    closeSocket(sockets[0], 1012);
    await act(async () => vi.advanceTimersByTimeAsync(1000));

    expect(sockets).toHaveLength(2);
  });

  it.each([1000, 4001, 4002, 4003, 4005, 4006, 1009])(
    'does not automatically retry close code %s',
    async (code) => {
      render(<Terminal id="hub" onStatus={() => {}} />);
      await flushPromises();

      closeSocket(sockets[0], code);
      await act(async () => vi.advanceTimersByTimeAsync(8000));

      expect(sockets).toHaveLength(1);
    },
  );

  it.each([
    [4001, 'Terminal was replaced by another tab.'],
    [4002, 'Terminal closed after an idle timeout.'],
    [4003, 'Terminal output limit reached.'],
    [4005, 'Terminal client was too slow.'],
    [4006, 'Terminal hub is overloaded. Try again shortly.'],
    [1009, 'Terminal input was too large.'],
  ])('shows fixed local copy for close code %s', async (code, copy) => {
    render(<Terminal id="hub" onStatus={() => {}} />);
    await flushPromises();

    closeSocket(sockets[0], code, '<img src=x onerror=alert(1)> hostile');

    expect(screen.getByText(copy)).toBeInTheDocument();
    expect(screen.queryByText(/hostile/)).not.toBeInTheDocument();
  });

  it('manually retries with a fresh token after automatic attempts are exhausted', async () => {
    getPtyTokenMock
      .mockResolvedValueOnce('initial')
      .mockResolvedValueOnce('auto-1')
      .mockResolvedValueOnce('auto-2')
      .mockResolvedValueOnce('auto-3')
      .mockResolvedValueOnce('manual');
    render(<Terminal id="hub" onStatus={() => {}} />);
    await flushPromises();
    closeSocket(sockets[0], 1006);

    for (const delay of [1000, 2000, 4000]) {
      await act(async () => vi.advanceTimersByTimeAsync(delay));
      closeSocket(sockets.at(-1)!, 1006);
    }

    fireEvent.click(screen.getByRole('button', { name: 'Retry terminal connection' }));
    await flushPromises();

    expect(sockets).toHaveLength(5);
    expect(sockets[4].url).toContain('token=manual');
    expect(screen.queryByRole('button', { name: 'Retry terminal connection' })).not.toBeInTheDocument();
  });

  it('does not reconnect or update status after unmount', async () => {
    const onStatus = vi.fn();
    const view = render(<Terminal id="hub" onStatus={onStatus} />);
    await flushPromises();
    closeSocket(sockets[0], 1006);
    expect(onStatus).toHaveBeenLastCalledWith('reconnecting');

    view.unmount();
    onStatus.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(8000));
    closeSocket(sockets[0], 1006);

    expect(sockets).toHaveLength(1);
    expect(onStatus).not.toHaveBeenCalled();
    expect(termInstances[0].dispose).toHaveBeenCalledOnce();
  });

  it('ignores a token promise that resolves after unmount', async () => {
    let resolveToken!: (token: string) => void;
    getPtyTokenMock.mockReturnValue(new Promise((resolve) => {
      resolveToken = resolve;
    }));
    const onStatus = vi.fn();
    const view = render(<Terminal id="hub" onStatus={onStatus} />);

    view.unmount();
    resolveToken('late-token');
    await flushPromises();

    expect(sockets).toHaveLength(0);
    expect(onStatus).not.toHaveBeenCalled();
  });

  it('ignores handlers from a stale socket after replacement', async () => {
    const onStatus = vi.fn();
    render(<Terminal id="hub" onStatus={onStatus} />);
    await flushPromises();
    const stale = sockets[0];
    closeSocket(stale, 1006);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    const active = sockets[1];
    openSocket(active);
    onStatus.mockClear();
    termInstances[0].write.mockClear();

    openSocket(stale);
    stale.message('stale output');
    closeSocket(stale, 1006);
    await act(async () => vi.advanceTimersByTimeAsync(8000));

    expect(onStatus).not.toHaveBeenCalled();
    expect(termInstances[0].write).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(2);
  });

  it('preserves terminal output, input, focus, and resize behavior', async () => {
    render(<Terminal id="hub" onStatus={() => {}} />);
    await flushPromises();
    openSocket(sockets[0]);

    expect(sockets[0].binaryType).toBe('arraybuffer');
    expect(termInstances[0].focus).toHaveBeenCalledOnce();
    expect(JSON.parse(String(sockets[0].sent[0]))).toEqual({
      type: 'resize',
      cols: 80,
      rows: 24,
    });

    termInstances[0].emitData('ls\n');
    sockets[0].message('hello');
    sockets[0].message(new Uint8Array([65, 66]).buffer);

    expect(sockets[0].sent).toContain('ls\n');
    expect(termInstances[0].write).toHaveBeenNthCalledWith(1, 'hello');
    expect(termInstances[0].write).toHaveBeenNthCalledWith(2, new Uint8Array([65, 66]));

    fireEvent(window, new Event('resize'));
    expect(fitInstances[0].fit).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(sockets[0].sent.at(-1)))).toEqual({
      type: 'resize',
      cols: 80,
      rows: 24,
    });
  });
});

describe('Terminal — task', () => {
  beforeEach(() => {
    sockets = [];
    getPtyTokenMock.mockReset();
    getPtyTokenMock.mockResolvedValue('token');
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('passes task=<id> on the pty socket when given', async () => {
    render(<Terminal id="mac" task="abcdefgh" onStatus={() => {}} />);
    await flushPromises();
    await flushPromises();
    expect(sockets[0].url).toMatch(/[?&]task=abcdefgh(&|$)/);
  });
});
