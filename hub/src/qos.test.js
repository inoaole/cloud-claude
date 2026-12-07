import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQos, cockpitCommand, PROP_ID } from './qos.js';

const cfg = { user: 'briefing', python: '/py', home: '/h', configDir: '/c', timeoutMs: 20000 };
const ID = 'prop:01ARZ3NDEKTSV4RRFFQ69G5FAV';
const mk = (res = { code: 0, stdout: '{"ok":1}' }) => {
  const calls = [];
  return { calls, qos: createQos({ cfg, run: async (cmd, t) => { calls.push({ ...cmd, t }); return res; } }) };
};

test('cockpitCommand wraps args in argv-only sudo', () => {
  assert.deepEqual(cockpitCommand(cfg, ['inbox']), { file: 'sudo', args: ['-n', '-u', 'briefing', '-H', '/py', '-m', 'quant_bot.qos.cockpit', '--home', '/h', '--config-dir', '/c', 'inbox', '--json'] });
  assert.ok(PROP_ID.test(ID));
});

test('decide maps a verdict to an audit argv without a shell', async () => {
  const { calls, qos } = mk({ code: 0, stdout: '{"state":"applied","verifier_verdict":"supported"}' });
  const r = await qos.decide(ID, { verdict: 'wrong_direction', seconds: 9.5, severe: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { state: 'applied', verifier_verdict: 'supported' });
  assert.deepEqual(calls[0].args.slice(-9), ['audit', '--proposal', ID, '--verdict', 'wrong_direction', '--severe', '--seconds', '9.5', '--json']);
  assert.equal(calls[0].file, 'sudo');
  assert.equal(calls[0].t, 20000);
});

test('verdict without severe/seconds, approve and reject argv', async () => {
  const { calls, qos } = mk();
  await qos.decide(ID, { verdict: 'supported' });
  await qos.decide(ID, { approve: true });
  await qos.decide(ID, { approve: false, reason: '근거 부족' });
  await qos.show(ID); await qos.inbox();
  const tail = (i, n) => calls[i].args.slice(-n);
  assert.deepEqual(tail(0, 6), ['audit', '--proposal', ID, '--verdict', 'supported', '--json']);
  assert.deepEqual(tail(1, 3), ['approve', ID, '--json']);
  assert.deepEqual(tail(2, 4), ['reject', ID, '--reason=근거 부족', '--json']);
  assert.deepEqual(tail(3, 3), ['show', ID, '--json']);
  assert.deepEqual(tail(4, 2), ['inbox', '--json']);
});

test('bad input never reaches the cockpit', async () => {
  const { calls, qos } = mk();
  const cases = [
    [() => qos.decide('prop:x', { approve: true }), 'bad_id'],
    [() => qos.show('--evil'), 'bad_id'],
    [() => qos.decide(ID, { verdict: 'nope' }), 'bad_verdict'],
    [() => qos.decide(ID, { approve: false }), 'bad_reason'],
    [() => qos.decide(ID, { approve: false, reason: '' }), 'bad_reason'],
    [() => qos.decide(ID, { approve: false, reason: 'x'.repeat(501) }), 'bad_reason'],
    [() => qos.decide(ID, { approve: false, reason: 5 }), 'bad_reason'],
    [() => qos.decide(ID, { approve: false, reason: 'a\0b' }), 'bad_reason'],
    [() => qos.decide(ID, { verdict: 'supported', seconds: -1 }), 'bad_seconds'],
    [() => qos.decide(ID, { verdict: 'supported', seconds: 86401 }), 'bad_seconds'],
    [() => qos.decide(ID, { verdict: 'supported', seconds: NaN }), 'bad_seconds'],
    [() => qos.decide(ID, { verdict: 'supported', seconds: '9' }), 'bad_seconds'],
    [() => qos.decide(ID, { verdict: 'supported', severe: 'yes' }), 'bad_severe'],
    [() => qos.decide(ID, {}), 'bad_body'],
    [() => qos.decide(ID, undefined), 'bad_body'],
    [() => qos.decide(ID, { approve: 'yes' }), 'bad_body'],
    [() => qos.decide(ID, { verdict: 'supported', approve: true }), 'bad_body'],
  ];
  for (const [f, error] of cases) assert.deepEqual(await f(), { status: 400, body: { error } }, error);
  assert.equal(calls.length, 0);
});

test('exit codes map to HTTP', async () => {
  const go = async (code, stdout) => mk({ code, stdout }).qos.inbox();
  for (const [code, status] of [[0, 200], [2, 404], [3, 404], [4, 409], [5, 409], [6, 500]])
    assert.equal((await go(code, '{"error":"e"}')).status, status);
  assert.deepEqual(await go(4, '{"error":"refused"}'), { status: 409, body: { error: 'refused' } });
  for (const code of [1, -1, 124]) assert.deepEqual(await go(code, '{"error":"x"}'), { status: 502, body: { error: 'cockpit_failed' } });
  assert.deepEqual(await go(0, 'not json'), { status: 502, body: { error: 'cockpit_bad_output' } });
  assert.deepEqual(await go(4, 'Traceback'), { status: 502, body: { error: 'cockpit_bad_output' } });
});

test('a reason starting with a dash stays one argv element', async () => {
  const { calls, qos } = mk();
  await qos.decide(ID, { approve: false, reason: '-5% 손실' });
  assert.deepEqual(calls[0].args.slice(-3), [ID, '--reason=-5% 손실', '--json']);
});

test('a rejecting run becomes 502 cockpit_failed', async () => {
  const qos = createQos({ cfg, run: async () => { throw new Error('boom'); } });
  assert.deepEqual(await qos.inbox(), { status: 502, body: { error: 'cockpit_failed' } });
});
