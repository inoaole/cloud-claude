// Provenance under a home answer (DESIGN.md: "Answers carry provenance"), built from the turn's own
// tool calls: only the hub's MCP tools count. agy reads a tool's schema file first; that is not a source.
type ToolLike = { kind: string; name?: string; input?: Record<string, unknown>; status?: string };

const FIXED: Record<string, string> = { timeline: '하루 기록', stocks: '주식 브리핑', devices: '기기 상태', tasks: '작업 목록' };
const ON_DEVICE: Record<string, string> = { device_ls: '폴더', device_read: '파일', device_git: 'git', device_processes: '프로세스' };

export function sourcesOf(blocks: ToolLike[]): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.kind !== 'tool' || b.name !== 'call_mcp_tool' || b.input?.ServerName !== 'hub') continue;
    const tool = String(b.input.ToolName ?? '');
    const device = String((b.input.Arguments as Record<string, unknown> | undefined)?.device ?? '');
    const label = (FIXED[tool] ?? (ON_DEVICE[tool] ? `${device} ${ON_DEVICE[tool]}` : tool)) + (b.status === 'failed' ? ' (못 봄)' : '');
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** The divider over a day's first turn, in local time. */
export function dayLabel(at: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (days === 0) return '오늘';
  if (days === 1) return '어제';
  const d = new Date(at);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}
