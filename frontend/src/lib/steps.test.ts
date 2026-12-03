import { describe, expect, it } from 'vitest';
import { stepLabel } from './steps';

describe('stepLabel', () => {
  it.each([
    ['read_file', { Path: '/w/r/README.md' }, 'README.md 읽음'],
    ['Read', { file_path: 'src/a.ts' }, 'a.ts 읽음'],
    ['replace_file_content', { TargetFile: '/x/b.ts' }, 'b.ts 고침'],
    ['Edit', { file_path: 'c.ts' }, 'c.ts 고침'],
    ['write_to_file', { TargetFile: '/x/d.md' }, 'd.md 고침'],
    ['run_command', { CommandLine: 'npm test -- --watch=false --reporter=dot --silent' }, '명령 실행 · npm test -- --watch=false --reporter=dot…'],
    ['Bash', { command: 'ls' }, '명령 실행 · ls'],
    ['search_web', { query: 'x' }, '웹 검색 · x'],
    ['WebSearch', { query: 'y' }, '웹 검색 · y'],
    ['call_mcp_tool', { ToolName: 'devices' }, '허브 도구 · devices'],
    ['mystery', {}, 'mystery'],
    ['read_file', {}, '파일 읽음'],
  ])('%s %j → %s', (name, input, label) => {
    expect(stepLabel(name, input)).toBe(label);
  });
});
