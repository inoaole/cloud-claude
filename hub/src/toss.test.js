import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToss, num, TOSS_PATHS } from './toss.js';

const SECRET = 'sekret-value-123';
function fake({ token = { access_token: 'tok-abc', expires_in: 3600 }, answer = () => ({ status: 200, body: { result: { ok: 1 } } }) } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/oauth2/token')) return { status: 200, ok: true, headers: new Map(), json: async () => token };
    const { status, body, headers = new Map() } = answer(String(url), init);
    return { status, ok: status === 200, headers, json: async () => body };
  };
  return { calls, fetch };
}

test('one token for two reads, a new one after it expires', async () => {
  let t = 0;
  const f = fake();
  const toss = createToss({ clientId: 'id', clientSecret: SECRET, account: '1', fetch: f.fetch, now: () => t });
  await toss.get('/api/v1/prices', { symbols: 'QQQ' });
  await toss.get('/api/v1/prices', { symbols: 'SOXL' });
  assert.equal(f.calls.filter((c) => c.url.endsWith('/oauth2/token')).length, 1);
  t = 3600_000;
  await toss.get('/api/v1/prices', { symbols: 'TQQQ' });
  assert.equal(f.calls.filter((c) => c.url.endsWith('/oauth2/token')).length, 2);
  const tokenCall = f.calls[0];
  assert.equal(tokenCall.init.method, 'POST');
  assert.match(String(tokenCall.init.body), /grant_type=client_credentials/);
});

test('the account header goes only with account reads', async () => {
  const f = fake();
  const toss = createToss({ clientId: 'id', clientSecret: SECRET, account: '7', fetch: f.fetch });
  await toss.get('/api/v1/prices', { symbols: 'QQQ' });
  await toss.get('/api/v1/holdings', {}, { account: true });
  const [, price, holdings] = f.calls;
  assert.equal(price.init.headers['X-Tossinvest-Account'], undefined);
  assert.equal(holdings.init.headers['X-Tossinvest-Account'], '7');
  assert.equal(holdings.init.headers.Authorization, 'Bearer tok-abc');
});

test('an order path is refused before anything is sent', async () => {
  const f = fake();
  const toss = createToss({ clientId: 'id', clientSecret: SECRET, account: '1', fetch: f.fetch });
  for (const p of ['/api/v1/orders', '/api/v1/conditional-orders', '/api/v1/buying-power', '/api/v1/prices/../orders']) {
    await assert.rejects(toss.get(p), /toss_path_not_allowed/, p);
  }
  assert.equal(f.calls.length, 0);
  assert.ok(!TOSS_PATHS.some((p) => /order|buying|sellable|commission/.test(p)));
});

test('a repeated read within its time is served from memory', async () => {
  const f = fake();
  const toss = createToss({ clientId: 'id', clientSecret: SECRET, account: '1', fetch: f.fetch, now: () => 0 });
  assert.deepEqual(await toss.get('/api/v1/exchange-rate', { baseCurrency: 'USD', quoteCurrency: 'KRW' }), { ok: 1 });
  await toss.get('/api/v1/exchange-rate', { baseCurrency: 'USD', quoteCurrency: 'KRW' });
  assert.equal(f.calls.filter((c) => c.url.includes('exchange-rate')).length, 1);
});

test('an error names the status and Toss code only, never the secret or token', async () => {
  const f = fake({ answer: () => ({ status: 400, body: { error: { code: 'invalid-request', message: `bad ${SECRET} tok-abc` } } }) });
  const toss = createToss({ clientId: 'id', clientSecret: SECRET, account: '1', fetch: f.fetch });
  await assert.rejects(toss.get('/api/v1/exchange-rate'), (e) => {
    assert.equal(e.message, 'toss_http_400:invalid-request');
    assert.ok(!String(e.stack).includes(SECRET) && !String(e.stack).includes('tok-abc'));
    return true;
  });
});

test('without credentials it says so', async () => {
  await assert.rejects(createToss({ clientId: '', clientSecret: '', account: '', fetch: fake().fetch }).get('/api/v1/prices'), /toss_not_configured/);
});

test('num reads Toss strings and keeps unknown unknown', () => {
  assert.equal(num('1.5'), 1.5);
  assert.equal(num(2), 2);
  for (const v of ['', null, undefined, 'abc']) assert.equal(num(v), null, String(v));
});

test('Fix: reads that start together share one token (a second token revokes the first)', async () => {
  const f = fake();
  const toss = createToss({ clientId: 'id', clientSecret: SECRET, account: '1', fetch: f.fetch });
  await Promise.all([toss.get('/api/v1/holdings', {}, { account: true }), toss.get('/api/v1/exchange-rate', { baseCurrency: 'USD' }), toss.get('/api/v1/prices', { symbols: 'QQQ' })]);
  assert.equal(f.calls.filter((c) => c.url.endsWith('/oauth2/token')).length, 1);
});

test('Fix: a revoked token (someone else got a new one) is renewed once and the read retried', async () => {
  let first = true;
  const f = fake({ answer: () => {
    if (first) { first = false; return { status: 401, body: { error: { code: 'token-revoked' } } }; }
    return { status: 200, body: { result: { ok: 2 } } };
  } });
  const toss = createToss({ clientId: 'id', clientSecret: SECRET, account: '1', fetch: f.fetch });
  assert.deepEqual(await toss.get('/api/v1/prices', { symbols: 'QQQ' }), { ok: 2 });
  assert.equal(f.calls.filter((c) => c.url.endsWith('/oauth2/token')).length, 2);
});

test('Fix: a second 401 is not retried forever', async () => {
  const f = fake({ answer: () => ({ status: 401, body: { error: { code: 'token-revoked' } } }) });
  const toss = createToss({ clientId: 'id', clientSecret: SECRET, account: '1', fetch: f.fetch });
  await assert.rejects(toss.get('/api/v1/prices', { symbols: 'QQQ' }), /toss_http_401:token-revoked/);
  assert.equal(f.calls.filter((c) => c.url.endsWith('/oauth2/token')).length, 2);
});
