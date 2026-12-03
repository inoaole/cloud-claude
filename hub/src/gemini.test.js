import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as agent from './agent.js';

const step = (over) => ({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', ...over } });
const result = (over) => ({ event: 'result', result: { status: 'SUCCESS', response: 'Hello', duration_seconds: 1.5, ...over } });

test('Gemini: init marks the session ready', () => {
  assert.deepEqual(agent.createEventMapper('gemini')({ event: 'init', init: {} }), [{ type: 'status', state: 'ready' }]);
});

test('Gemini: incremental text is finalized once for transcript replay', () => {
  const map = agent.createEventMapper('gemini');
  assert.deepEqual(map(step({ state: 'ACTIVE', text_delta: 'Hel' })), [{ type: 'assistant_delta', text: 'Hel' }]);
  assert.deepEqual(map(step({ state: 'DONE', text_delta: 'lo' })), [{ type: 'assistant_delta', text: 'lo' }, { type: 'assistant', text: 'Hello' }]);
  assert.deepEqual(map(result()), [{ type: 'result', ok: true, ms: 1500, text: 'Hello' }]);
});

test('Gemini: DONE-only and result-only replies survive replay across turns', () => {
  const map = agent.createEventMapper('gemini');
  assert.deepEqual(map(step({ state: 'DONE', text_delta: 'Hello' })), [{ type: 'assistant', text: 'Hello' }]);
  map(result());
  assert.deepEqual(map(result({ response: 'Second', duration_seconds: 2.1, num_turns: 2 })), [
    { type: 'assistant', text: 'Second' }, { type: 'result', ok: true, ms: 600, text: 'Second' },
  ]);
});

test('Gemini: result errors close the turn and expose the failure', () => {
  assert.deepEqual(agent.createEventMapper('gemini')(result({ status: 'ERROR', response: '', error: 'quota exhausted' })), [
    { type: 'result', ok: false, ms: 1500, text: 'quota exhausted' },
  ]);
});

test('Gemini: tool ACTIVE/DONE events keep one ID and the actual input/output', () => {
  const map = agent.createEventMapper('gemini');
  const tool = (over) => step({ step_index: 2, step_type: 'tool', tool_name: 'read_file', ...over });
  assert.deepEqual(map(tool({ state: 'ACTIVE', tool_info: { parameters: { Path: '/tmp/probe.txt' } } })), [
    { type: 'tool_use', id: 'agy-2', name: 'read_file', input: { Path: '/tmp/probe.txt' } },
  ]);
  assert.deepEqual(map(tool({ state: 'DONE', tool_info: { output: '1 lines, 15 bytes' } })), [
    { type: 'tool_result', id: 'agy-2', ok: true, output: '1 lines, 15 bytes' },
  ]);
  assert.deepEqual(map(tool({ state: 'DONE', tool_info: { output: 'duplicate' } })), []);
});

test('Gemini: DONE-only tool errors still open and close their chip', () => {
  const events = agent.createEventMapper('gemini')(step({ step_index: 4, step_type: 'tool', state: 'DONE', tool_name: 'read_file', tool_info: { parameters: {}, error: 'Denied' } }));
  assert.deepEqual(events, [
    { type: 'tool_use', id: 'agy-4', name: 'read_file', input: {} },
    { type: 'tool_result', id: 'agy-4', ok: false, output: 'Denied' },
  ]);
});

test('Gemini: interruption closes running tools and normalizes structured errors', () => {
  const map = agent.createEventMapper('gemini');
  map(step({ step_index: 2, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'sleep 1' } } }));
  assert.deepEqual(map(result({ status: 'INTERRUPTED', response: '', error: { message: 'Interrupted' } })), [
    { type: 'tool_result', id: 'agy-2', ok: false, output: 'Interrupted' },
    { type: 'result', ok: false, ms: 1500, text: 'Interrupted' },
  ]);
});

test('Gemini: malformed and unrelated events are ignored', () => {
  const map = agent.createEventMapper('gemini');
  for (const evt of [null, 'garbage', {}, { event: 'step_update' }, step({ state: 'DONE', step_type: 'checkpoint' })]) assert.deepEqual(map(evt), []);
});

test('a turn that ended on a refused action says so instead of finishing empty', () => {
  const map = agent.createEventMapper('gemini');
  const out = map({ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] } });
  assert.deepEqual(out.at(-1), {
    type: 'result',
    ok: false,
    ms: null,
    text: '막혔어요: 이 작업에서 허용되지 않은 동작(command)을 하려다 멈췄어요.',
  });
});

test('an ERROR tool step ends the tool as failed', () => {
  const map = agent.createEventMapper('gemini');
  const parameters = { ServerName: 'hub', ToolName: 'device_git', Arguments: { device: 'mini', path: '~/api' } };
  const tool = (over) => step({ step_index: 4, step_type: 'tool', tool_name: 'call_mcp_tool', ...over });
  assert.deepEqual(map(tool({ state: 'ACTIVE', tool_info: { name: 'call_mcp_tool', parameters } })),
    [{ type: 'tool_use', id: 'agy-4', name: 'call_mcp_tool', input: parameters }]);
  assert.deepEqual(map(tool({ state: 'ERROR', tool_info: { parameters, output: 'Could not reach mini', error: { type: 'TOOL_ERROR', message: 'Could not reach mini' } } })),
    [{ type: 'tool_result', id: 'agy-4', ok: false, output: 'Could not reach mini' }]);
  assert.equal(map(result()).filter((e) => e.type === 'tool_result').length, 0);
});

test('Blocked names the denied actions, deduped', () => {
  const map = agent.createEventMapper('gemini');
  const out = map({ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'read_file' }, { action: 'command' }, { action: 'read_file' }] } });
  assert.equal(out.at(-1).text, '막혔어요: 이 작업에서 허용되지 않은 동작(read_file, command)을 하려다 멈췄어요.');
  assert.equal(out.at(-1).ok, false);
  const none = agent.createEventMapper('gemini')({ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{}] } });
  assert.equal(none.at(-1).text, '막혔어요: 이 작업에서 허용되지 않은 동작(알 수 없음)을 하려다 멈췄어요.');
});
