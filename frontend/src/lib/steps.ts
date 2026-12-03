/** One Korean line per tool call, for the steps card (spec 4.1). agy and Claude name things differently. */
const PATH_KEYS = ['Path', 'TargetFile', 'AbsolutePath', 'file_path', 'path'];
const EDIT = /write|replace|edit|create_file/i;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const base = (p: string) => p.split('/').filter(Boolean).at(-1) ?? '';
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function stepLabel(name: string, input: Record<string, unknown>): string {
  const file = base(str(PATH_KEYS.map((k) => input[k]).find((v) => typeof v === 'string'))) || '파일';
  if (name === 'read_file' || name === 'Read') return `${file} 읽음`;
  if (EDIT.test(name) || name === 'MultiEdit') return `${file} 고침`;
  if (name === 'run_command' || name === 'Bash') return `명령 실행 · ${cut(str(input.CommandLine) || str(input.command), 40)}`;
  if (name === 'search_web' || name === 'WebSearch') return `웹 검색 · ${str(input.query)}`;
  if (name === 'call_mcp_tool') return `허브 도구 · ${str(input.ToolName)}`;
  return name;
}
