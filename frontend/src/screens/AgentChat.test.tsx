import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/api', () => ({
  createAgentSession: vi.fn().mockResolvedValue({ id: 'sess1' }),
  getPtyToken: vi.fn().mockResolvedValue('tok'),
  decideApproval: vi.fn(),
}));
import { useRef } from 'react';
import { usePinToVisualViewport } from '../lib/viewport';
import { AgentChat } from './AgentChat';

class FakeWS {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor() { setTimeout(() => this.onopen?.(), 0); }
  send(d: string) { this.sent.push(d); }
  close() {}
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
  emitClose(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}
let lastWs: FakeWS | null = null;
beforeEach(() => {
  lastWs = null;
  vi.stubGlobal('WebSocket', class extends FakeWS { constructor() { super(); lastWs = this; } });
});
afterEach(() => vi.unstubAllGlobals());

describe('AgentChat', () => {
  it('runs a turn: streams assistant text, shows a tool chip + result, closes with a summary', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="macbook-pro" label="MacBook Pro" onStatus={() => {}} />);
    const input = await screen.findByLabelText('Message');

    await user.type(input, 'fix the bug');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(JSON.parse(lastWs!.sent.at(-1)!)).toMatchObject({ type: 'user', text: 'fix the bug' });
    expect(screen.getByText('fix the bug')).toBeInTheDocument();

    await act(async () => {
      lastWs!.emit({ type: 'assistant_delta', text: 'Look' });
      lastWs!.emit({ type: 'assistant_delta', text: 'ing…' });
      lastWs!.emit({ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } });
      lastWs!.emit({ type: 'tool_result', id: 't1', ok: true, output: 'ok' });
      lastWs!.emit({ type: 'result', ok: true, ms: 2400 });
    });

    expect(screen.getByText('Looking…')).toBeInTheDocument();
    expect(screen.getByText('Bash')).toBeInTheDocument();
    expect(screen.getByText('npm test')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getByText('Ran 1')).toBeInTheDocument();
    expect(screen.getByText('~2.4s')).toBeInTheDocument();
  });

  it('surfaces the error text on a failed turn (e.g. claude not authenticated)', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="hub" label="hub" onStatus={() => {}} />);
    await user.type(await screen.findByLabelText('Message'), 'hi');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await act(async () => {
      lastWs!.emit({ type: 'result', ok: false, ms: 800, text: 'Failed to authenticate. API Error: 401' });
    });
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText(/Failed to authenticate/)).toBeInTheDocument();
  });

  it('shows Stop while running and sends a stop message', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await user.type(await screen.findByLabelText('Message'), 'go');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    const stopBtn = await screen.findByRole('button', { name: 'Stop' });
    await user.click(stopBtn);
    expect(JSON.parse(lastWs!.sent.at(-1)!)).toEqual({ type: 'stop' });
    expect(screen.getByText('Stopped')).toBeInTheDocument();
  });

  it('expands a tool chip to show input + output on tap', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await user.type(await screen.findByLabelText('Message'), 'go');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await act(async () => {
      lastWs!.emit({ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a/auth.ts' } });
      lastWs!.emit({ type: 'tool_result', id: 't1', ok: true, output: 'FILE BODY' });
    });
    // collapsed: target shows basename
    expect(screen.getByText('auth.ts')).toBeInTheDocument();
    await user.click(screen.getByText('Read'));
    expect(screen.getByText(/FILE BODY/)).toBeInTheDocument();
  });

  it.each([
    ['output_limit', 'This Agent session reached its output limit.'],
    ['client_too_slow', 'This Agent session stopped because the connection could not keep up.'],
    ['idle_timeout', 'This Agent session closed after 30 minutes of inactivity.'],
  ])('finalizes a running turn with fixed local copy for %s', async (state, localText) => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await user.type(await screen.findByLabelText('Message'), 'work');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await act(async () => lastWs!.emit({ type: 'status', state, text: 'untrusted server text' }));

    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText(localText)).toBeInTheDocument();
    expect(screen.queryByText('untrusted server text')).not.toBeInTheDocument();
    expect(screen.queryByText('claude is working…')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Message'), 'again');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('finalizes an active turn on process exit before socket close', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await user.type(await screen.findByLabelText('Message'), 'work');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await act(async () => lastWs!.emit({ type: 'exit', code: 1, text: 'untrusted' }));

    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('The Agent process exited.')).toBeInTheDocument();
    expect(screen.queryByText('claude is working…')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Message'), 'again');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('finalizes an active turn on socket close without overwriting a completed result', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await user.type(await screen.findByLabelText('Message'), 'first');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await act(async () => lastWs!.emit({ type: 'result', ok: true, ms: 1 }));
    await act(async () => lastWs!.emitClose());
    expect(screen.getByText('Done')).toBeInTheDocument();

    render(<AgentChat sessionId="s2" id="d" label="D" onStatus={() => {}} />);
    await user.type((await screen.findAllByLabelText('Message'))[1], 'second');
    await user.click(screen.getAllByRole('button', { name: 'Send' })[1]);
    await act(async () => lastWs!.emitClose());
    expect(screen.getByText(/The Agent may still be working\. Reopen this chat/)).toBeInTheDocument();
    expect(screen.queryByText('claude is working…')).not.toBeInTheDocument();
  });
});

describe('AgentChat — resuming after leaving the app', () => {
  it("a workspace task's preparation notes show in its chat, replayed and live", async () => {
    render(<AgentChat sessionId="s1" id="workspace" label="작업 공간" onStatus={() => {}} />);
    await screen.findByLabelText('Message');
    act(() => { lastWs!.emit({ type: 'history', events: [{ type: 'note', text: '저장소를 받는 중이에요.', at: 1 }] }); });
    act(() => { lastWs!.emit({ type: 'note', text: '작업을 시작했어요.', at: 2 }); });
    expect(screen.getByText('저장소를 받는 중이에요.')).toBeInTheDocument();
    expect(screen.getByText('작업을 시작했어요.')).toBeInTheDocument();
  });

  it('rebuilds the chat from the hub transcript on reattach', async () => {
    // The bug: the transcript lived only in component state and the hub kept
    // nothing, so remounting showed an empty chat with no way to ask for history.
    render(<AgentChat sessionId="s1" id="macbook-pro" label="MacBook Pro" onStatus={() => {}} />);
    await screen.findByLabelText('Message');

    act(() => {
      lastWs!.emit({
        type: 'history',
        events: [
          { type: 'user', text: 'run the tests' },
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } },
          { type: 'tool_result', id: 't1', ok: true, output: '12 passed' },
          { type: 'assistant', text: 'All 12 tests pass.' },
          { type: 'result', ok: true, ms: 4200 },
        ],
      });
    });

    expect(screen.getByText('run the tests')).toBeInTheDocument();
    expect(screen.getByText('All 12 tests pass.')).toBeInTheDocument();
    expect(screen.getByText('Bash')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getByText('~4.2s')).toBeInTheDocument();
  });

  it('replays multiple turns in order', async () => {
    render(<AgentChat sessionId="s1" id="macbook-pro" label="MacBook Pro" onStatus={() => {}} />);
    await screen.findByLabelText('Message');

    act(() => {
      lastWs!.emit({
        type: 'history',
        events: [
          { type: 'user', text: 'first question' },
          { type: 'assistant', text: 'first answer' },
          { type: 'result', ok: true, ms: 1000 },
          { type: 'user', text: 'second question' },
          { type: 'assistant', text: 'second answer' },
          { type: 'result', ok: true, ms: 2000 },
        ],
      });
    });

    const first = screen.getByText('first answer');
    const second = screen.getByText('second answer');
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a turn still running when the app closed shows Stopped, not a live spinner', async () => {
    render(<AgentChat sessionId="s1" id="macbook-pro" label="MacBook Pro" onStatus={() => {}} />);
    await screen.findByLabelText('Message');

    act(() => {
      lastWs!.emit({
        type: 'history',
        events: [{ type: 'user', text: 'long job' }, { type: 'assistant', text: 'working on it' }],
        running: false,
      });
    });

    expect(screen.getByText('Stopped')).toBeInTheDocument();
    expect(screen.queryByText('AI is working…')).not.toBeInTheDocument();
  });

  it('history does not duplicate turns already on screen', async () => {
    // A live reconnect (socket dropped, component still mounted) replays the same
    // transcript. Folding it in again would double every turn.
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="macbook-pro" label="MacBook Pro" onStatus={() => {}} />);
    const input = await screen.findByLabelText('Message');

    await user.type(input, 'only once');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    act(() => {
      lastWs!.emit({ type: 'history', events: [{ type: 'user', text: 'only once' }] });
    });

    expect(screen.getAllByText('only once')).toHaveLength(1);
  });

  it('assistant output arriving with no turn yet is rendered, not dropped', async () => {
    // Every non-START action targeted turns[last]; with turns empty, map over [] threw
    // the event away. Mid-flight output after a reattach vanished silently.
    render(<AgentChat sessionId="s1" id="macbook-pro" label="MacBook Pro" onStatus={() => {}} />);
    await screen.findByLabelText('Message');

    act(() => { lastWs!.emit({ type: 'assistant', text: 'orphaned but visible' }); });

    expect(screen.getByText('orphaned but visible')).toBeInTheDocument();
  });
});

describe('AgentChat — the agent keeps working in the background', () => {
  it('an in-flight turn resumes as running, not Stopped', async () => {
    // The child now survives a detach, so an open turn is usually still working.
    // Calling that Stopped would be a lie and would invite a prompt on top of it.
    render(<AgentChat sessionId="s1" id="macbook-pro" label="MacBook Pro" onStatus={() => {}} />);
    await screen.findByLabelText('Message');

    act(() => {
      lastWs!.emit({
        type: 'history',
        events: [{ type: 'user', text: 'long refactor' }, { type: 'assistant', text: 'starting…' }],
        running: true,
      });
    });

    expect(screen.getByText('AI is working…')).toBeInTheDocument();
    expect(screen.queryByText('Stopped')).not.toBeInTheDocument();
  });

  it('work done while away is visible on return, and the turn closes normally', async () => {
    render(<AgentChat sessionId="s1" id="macbook-pro" label="MacBook Pro" onStatus={() => {}} />);
    await screen.findByLabelText('Message');

    act(() => {
      lastWs!.emit({
        type: 'history',
        events: [
          { type: 'user', text: 'refactor the parser' },
          { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: '/src/parse.ts' } },
          { type: 'tool_result', id: 'e1', ok: true, output: 'ok' },
        ],
        running: true,
      });
    });
    expect(screen.getByText('Edit')).toBeInTheDocument();       // happened while away
    expect(screen.getByText('AI is working…')).toBeInTheDocument();

    act(() => { lastWs!.emit({ type: 'result', ok: true, ms: 61000 }); });
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getByText('~61.0s')).toBeInTheDocument();
  });

  it('a socket close on an empty chat says so without inventing a turn', async () => {
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await screen.findByPlaceholderText('Message AI…');
    await act(async () => lastWs!.emitClose());
    expect(screen.getByText(/The Agent may still be working\. Reopen this chat/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Connection closed')).toBeInTheDocument();
    expect(screen.queryByText('(earlier)')).not.toBeInTheDocument();
    expect(screen.queryByText('Failed')).not.toBeInTheDocument();
  });

  it('a session refused at the hub limit (4006) names the limit', async () => {
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await screen.findByPlaceholderText('Message AI…');
    await act(async () => lastWs!.emitClose(4006));
    expect(screen.getByText(/hub is at its Agent session limit/)).toBeInTheDocument();
  });

  it('a close after the Agent exited keeps the exit reason, not "may still be working"', async () => {
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await screen.findByPlaceholderText('Message AI…');
    await act(async () => lastWs!.emit({ type: 'exit', code: 0 }));
    await act(async () => lastWs!.emitClose(1000));
    expect(screen.getByText('The Agent process exited.')).toBeInTheDocument();
    expect(screen.queryByText(/may still be working/)).not.toBeInTheDocument();
  });
});

describe('AgentChat — coming back to the app', () => {
  const becomeVisible = async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  };

  it('reopens the socket when the page becomes visible after a close', async () => {
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await screen.findByPlaceholderText('Message AI…');
    const first = lastWs;
    await act(async () => first!.emitClose(1006));
    await becomeVisible();
    expect(lastWs).not.toBe(first);
  });

  it('two visibility events while reconnecting open one socket', async () => {
    let made = 0;
    vi.stubGlobal('WebSocket', class extends FakeWS { constructor() { super(); made += 1; lastWs = this; } });
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await screen.findByPlaceholderText('Message AI…');
    await act(async () => lastWs!.emitClose(1006));
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(made).toBe(2);
  });

  it('replaces a socket that still looks open when the page becomes visible (iOS keeps dead ones OPEN)', async () => {
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await screen.findByPlaceholderText('Message AI…');
    const first = lastWs!;
    await becomeVisible();
    expect(lastWs).not.toBe(first);
    expect(first.onclose).toBeNull(); // the old socket's late close must not mark the chat closed
  });

  it('history on a reconnect replaces stale turns instead of being ignored', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await user.type(await screen.findByLabelText('Message'), 'go');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await act(async () => lastWs!.emitClose(1006));
    await becomeVisible();
    await act(async () => lastWs!.emit({
      type: 'history',
      running: false,
      events: [{ type: 'user', text: 'go' }, { type: 'assistant', text: 'done while away' }, { type: 'result', ok: true, ms: 5 }],
    }));
    expect(screen.getAllByText('go')).toHaveLength(1);
    expect(screen.getByText('done while away')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.queryByText(/may still be working/)).not.toBeInTheDocument();
  });

  it('a busy status ends the refused prompt and says a task is already running', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await user.type(await screen.findByLabelText('Message'), 'again');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await act(async () => lastWs!.emit({ type: 'status', state: 'busy' }));
    expect(screen.getByText('A task is already running in this chat.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });
});

describe('AgentChat — home variant', () => {
  it('my message is a pale blue bubble on the right, the reply a gray one on the left', async () => {
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="hub" label="hub" onStatus={() => {}} variant="home" />);
    await user.type(await screen.findByLabelText('메시지'), '안녕');
    await user.click(screen.getByRole('button', { name: '보내기' }));
    await act(async () => lastWs!.emit({ type: 'assistant', text: '반가워요' }));
    expect(screen.getByText('안녕').closest('[data-who]')).toHaveAttribute('data-who', 'me');
    expect(screen.getByText('반가워요').closest('[data-who]')).toHaveAttribute('data-who', 'assistant');
  });

  it('an empty home chat greets first', async () => {
    render(<AgentChat sessionId="s1" id="hub" label="hub" onStatus={() => {}} variant="home" />);
    expect(await screen.findByText('무엇을 도와드릴까요?')).toBeInTheDocument();
  });

  it('reports busy to the screen around it', async () => {
    const onBusy = vi.fn();
    const user = userEvent.setup();
    render(<AgentChat sessionId="s1" id="hub" label="hub" onStatus={() => {}} variant="home" onBusy={onBusy} />);
    await user.type(await screen.findByLabelText('메시지'), 'go');
    await user.click(screen.getByRole('button', { name: '보내기' }));
    expect(onBusy).toHaveBeenLastCalledWith(true);
    await act(async () => lastWs!.emit({ type: 'result', ok: true, ms: 5 }));
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  const homeWith = async (events: unknown[]) => {
    render(<AgentChat sessionId="s1" id="hub" label="hub" onStatus={() => {}} variant="home" />);
    await screen.findByLabelText('메시지');
    await act(async () => lastWs!.emit({ type: 'history', events, running: false }));
  };
  const git = { ServerName: 'hub', ToolName: 'device_git', Arguments: { device: 'mini', path: '~/api' } };

  it('shows 출처 under a hub-tool answer and no tool line', async () => {
    await homeWith([
      { type: 'user', text: '무슨 브랜치야', at: Date.now() },
      { type: 'tool_use', id: 'agy-2', name: 'read_file', input: { Path: '/h/.gemini/antigravity-cli/mcp/hub/device_git.json' } },
      { type: 'tool_result', id: 'agy-2', ok: true, output: '{}' },
      { type: 'tool_use', id: 'agy-4', name: 'call_mcp_tool', input: git },
      { type: 'tool_result', id: 'agy-4', ok: true, output: '## main' },
      { type: 'assistant', text: 'main 브랜치예요.' },
      { type: 'result', ok: true, ms: 9000 },
    ]);
    expect(screen.getByText('출처 · mini git')).toBeInTheDocument();
    expect(screen.queryByText(/call_mcp_tool|read_file/)).not.toBeInTheDocument();
  });

  it('an answer without hub tools gets no source line', async () => {
    await homeWith([{ type: 'user', text: '안녕', at: Date.now() }, { type: 'assistant', text: '안녕하세요.' }, { type: 'result', ok: true, ms: 1 }]);
    expect(screen.queryByText(/출처/)).not.toBeInTheDocument();
  });

  it('a morning event renders as an assistant bubble without a prompt', async () => {
    await homeWith([{ type: 'morning', text: '좋은 아침이에요.', at: Date.now() }]);
    expect(screen.getByText('좋은 아침이에요.').closest('[data-who]')).toHaveAttribute('data-who', 'assistant');
    expect(document.querySelectorAll('[data-who="me"]').length).toBe(0);
    expect(screen.queryByLabelText('일하는 중')).not.toBeInTheDocument();
    expect(screen.queryByText('무엇을 도와드릴까요?')).not.toBeInTheDocument();
  });

  it('a morning message arriving live shows at once', async () => {
    await homeWith([]);
    await act(async () => lastWs!.emit({ type: 'morning', text: '좋은 아침이에요.', at: Date.now() }));
    expect(screen.getByText('좋은 아침이에요.')).toBeInTheDocument();
  });

  it('old events without at render without a divider', async () => {
    await homeWith([{ type: 'user', text: '예전 질문' }, { type: 'assistant', text: '예전 답' }, { type: 'result', ok: true, ms: 1 }]);
    expect(screen.getByText('예전 질문')).toBeInTheDocument();
    expect(screen.queryByText('오늘')).not.toBeInTheDocument();
  });

  it('turns on two days get 어제 and 오늘 dividers', async () => {
    const now = Date.now();
    await homeWith([
      { type: 'user', text: '어제 질문', at: now - 86_400_000 }, { type: 'assistant', text: 'a' }, { type: 'result', ok: true, ms: 1 },
      { type: 'user', text: '오늘 질문', at: now }, { type: 'assistant', text: 'b' }, { type: 'result', ok: true, ms: 1 },
      { type: 'user', text: '또 질문', at: now }, { type: 'assistant', text: 'c' }, { type: 'result', ok: true, ms: 1 },
    ]);
    expect(screen.getAllByText('어제')).toHaveLength(1);
    expect(screen.getAllByText('오늘')).toHaveLength(1);
  });
});

describe('AgentChat — final review fixes', () => {
  it('C1: a parent re-render with a new onStatus does not reopen the socket', async () => {
    const { rerender } = render(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await screen.findByPlaceholderText('Message AI…');
    const first = lastWs;
    rerender(<AgentChat sessionId="s1" id="d" label="D" onStatus={() => {}} />);
    await act(async () => {});
    expect(lastWs).toBe(first);
  });
});

describe('AgentChat — approvals', () => {
  const approval = { type: 'approval', id: 'ap1', repo: 'api-server', branch: 'fix/login', device: 'mac', command: 'git push origin fix/login', at: Date.now() };

  it('an approval event renders a card in the home chat; approval_update changes its status', async () => {
    render(<AgentChat sessionId="s1" id="hub" label="hub" onStatus={() => {}} variant="home" />);
    await screen.findByLabelText('메시지');
    await act(async () => lastWs!.emit({ type: 'history', events: [], running: false }));
    await act(async () => lastWs!.emit(approval));
    expect(screen.getByText('api-server에 올리기')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '허용' })).toBeInTheDocument();
    await act(async () => lastWs!.emit({ type: 'approval_update', id: 'ap1', status: 'done', output: null }));
    expect(screen.getByText('올렸어요')).toBeInTheDocument();
  });

  it('a task chat shows the card too, without a You header', async () => {
    render(<AgentChat sessionId="s1" id="mac" label="mac" onStatus={() => {}} />);
    await screen.findByLabelText('Message');
    await act(async () => lastWs!.emit({ type: 'history', events: [
      { type: 'user', text: 'fix it' }, { type: 'assistant', text: '고쳤어요.' }, { type: 'result', ok: true, ms: 5 }, approval,
    ], running: false }));
    expect(screen.getByText('api-server에 올리기')).toBeInTheDocument();
    expect(screen.getAllByText('You')).toHaveLength(1);
  });

  it('hydrate folds approval_update into the card', async () => {
    render(<AgentChat sessionId="s1" id="hub" label="hub" onStatus={() => {}} variant="home" />);
    await screen.findByLabelText('메시지');
    await act(async () => lastWs!.emit({ type: 'history', events: [approval, { type: 'approval_update', id: 'ap1', status: 'denied', output: null }], running: false }));
    expect(screen.getByText('거절했어요')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '허용' })).not.toBeInTheDocument();
  });
});

describe('AgentChat — the keyboard', () => {
  class FakeVV extends EventTarget { height = 800; offsetTop = 0; }
  const setup = async (scrollTop: number) => {
    const vv = new FakeVV();
    vi.stubGlobal('visualViewport', vv);
    const { container } = render(<AgentChat sessionId="s1" id="workspace" label="작업 공간" onStatus={() => {}} />);
    await screen.findByLabelText('Message');
    const list = container.querySelector('[class*="transcript"]') as HTMLDivElement;
    Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 300, configurable: true });
    list.scrollTop = scrollTop;
    const scrollTo = vi.fn();
    list.scrollTo = scrollTo as unknown as typeof list.scrollTo;
    list.dispatchEvent(new Event('scroll'));
    vv.height = 450;
    act(() => { vv.dispatchEvent(new Event('resize')); });
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    return scrollTo;
  };
  it('a chat at the bottom stays at the bottom when the keyboard opens', async () => {
    expect(await setup(700)).toHaveBeenCalledWith({ top: 1000 });
  });
  it('a chat scrolled up is left where it is', async () => {
    expect(await setup(100)).not.toHaveBeenCalled();
  });
});

describe('AgentChat — the keyboard, inside a pinned screen', () => {
  class FakeVV extends EventTarget { height = 800; offsetTop = 0; }
  function Screen() {
    const ref = useRef<HTMLDivElement>(null);
    usePinToVisualViewport(ref);
    return <div data-testid="screen" ref={ref}><AgentChat sessionId="s1" id="workspace" label="작업 공간" onStatus={() => {}} /></div>;
  }
  it('scrolls to the bottom only after the screen has taken the new height', async () => {
    const vv = new FakeVV();
    vi.stubGlobal('visualViewport', vv);
    const { container, getByTestId } = render(<Screen />);
    await screen.findByLabelText('Message');
    const list = container.querySelector('[class*="transcript"]') as HTMLDivElement;
    const seen: string[] = [];
    list.scrollTo = (() => { seen.push(getByTestId('screen').style.getPropertyValue('--vvh')); }) as unknown as typeof list.scrollTo;
    vv.height = 450;
    act(() => { vv.dispatchEvent(new Event('resize')); });
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    expect(seen).toEqual(['450px']);
  });
});
