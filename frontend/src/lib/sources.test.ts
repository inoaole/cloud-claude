import { describe, expect, it } from 'vitest';
import { dayLabel, sourcesOf } from './sources';

const mcp = (ToolName: string, args: Record<string, unknown> = {}, status = 'done', ServerName = 'hub') =>
  ({ kind: 'tool', name: 'call_mcp_tool', input: { ServerName, ToolName, Arguments: args }, status });

describe('sourcesOf', () => {
  it('labels hub tools in order without duplicates', () => {
    expect(sourcesOf([
      mcp('devices'),
      mcp('device_git', { device: 'mini', path: '~/api' }),
      mcp('devices'),
      { kind: 'assistant' },
      mcp('timeline'), mcp('stocks'), mcp('tasks'),
      mcp('device_ls', { device: 'mini' }), mcp('device_read', { device: 'mini' }), mcp('device_processes', { device: 'hub' }),
      mcp('later_tool'),
    ])).toEqual(['기기 상태', 'mini git', '하루 기록', '주식 브리핑', '작업 목록', 'mini 폴더', 'mini 파일', 'hub 프로세스', 'later_tool']);
  });

  it('marks a failed source', () => {
    expect(sourcesOf([mcp('device_git', { device: 'mini' }, 'failed')])).toEqual(['mini git (못 봄)']);
  });

  it('ignores read_file and other servers', () => {
    expect(sourcesOf([
      { kind: 'tool', name: 'read_file', input: { Path: '/x/git.json' }, status: 'done' },
      mcp('git_branch', {}, 'done', 'other'),
    ])).toEqual([]);
  });
});

describe('dayLabel', () => {
  it('says 오늘, 어제, then the date', () => {
    const now = new Date(2026, 11, 4, 9, 0).getTime();
    expect(dayLabel(new Date(2026, 11, 4, 0, 5).getTime(), now)).toBe('오늘');
    expect(dayLabel(new Date(2026, 11, 3, 23, 59).getTime(), now)).toBe('어제');
    expect(dayLabel(new Date(2026, 10, 30, 12, 0).getTime(), now)).toBe('11월 30일');
  });
});

describe('sourcesOf — unfinished tools', () => {
  it('a tool left running in a finished turn counts as (못 봄)', () => {
    expect(sourcesOf([{ kind: 'tool', name: 'call_mcp_tool', input: { ServerName: 'hub', ToolName: 'devices' }, status: 'running' }])).toEqual(['기기 상태 (못 봄)']);
  });
});
