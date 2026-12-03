import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleMcp } from './mcp.js';

const tools = [
  { name: 'echo', description: 'Echo', inputSchema: { type: 'object' }, call: async (a) => ({ text: `hi ${a.x}` }) },
  { name: 'boom', description: 'Throws', inputSchema: { type: 'object' }, call: async () => { throw new Error('kaput'); } },
];
const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });

test('initialize echoes the protocol version', async () => {
  const r = await handleMcp(rpc('initialize', { protocolVersion: '2025-03-26' }), tools);
  assert.equal(r.id, 1);
  assert.equal(r.result.protocolVersion, '2025-03-26');
  assert.deepEqual(r.result.capabilities, { tools: {} });
  assert.equal(r.result.serverInfo.name, 'cloud-claude-hub');
});

test('a notification gets null', async () => {
  assert.equal(await handleMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools), null);
});

test('tools/list lists name, description, inputSchema only', async () => {
  const r = await handleMcp(rpc('tools/list'), tools);
  assert.deepEqual(r.result.tools[0], { name: 'echo', description: 'Echo', inputSchema: { type: 'object' } });
  assert.equal(r.result.tools.length, 2);
});

test('tools/call returns the tool text', async () => {
  const r = await handleMcp(rpc('tools/call', { name: 'echo', arguments: { x: 'there' } }), tools);
  assert.deepEqual(r.result, { content: [{ type: 'text', text: 'hi there' }], isError: false });
});

test('a throwing tool is an isError result, not a throw', async () => {
  const r = await handleMcp(rpc('tools/call', { name: 'boom', arguments: {} }), tools);
  assert.equal(r.result.isError, true);
  assert.equal(r.result.content[0].text, 'Tool failed: kaput');
});

test('unknown tool is an isError result', async () => {
  const r = await handleMcp(rpc('tools/call', { name: 'nope' }), tools);
  assert.equal(r.result.isError, true);
  assert.equal(r.result.content[0].text, 'Unknown tool: nope');
});

test('unknown method is -32601', async () => {
  const r = await handleMcp(rpc('resources/list'), tools);
  assert.equal(r.error.code, -32601);
  assert.equal(r.id, 1);
});

test('garbage is -32600', async () => {
  for (const bad of [null, 'x', 42, { id: 3 }]) {
    const r = await handleMcp(bad, tools);
    assert.equal(r.error.code, -32600);
    assert.equal(r.id, null);
  }
});
