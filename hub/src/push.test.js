import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createPusher, vapidSender } from './push.js';

const sub = (n, extra = {}) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: `p${n}`, auth: `a${n}` }, ...extra });
const fail = (statusCode) => Object.assign(new Error('push failed'), { statusCode });

function harness(sendImpl = async () => {}) {
  const db = openDb(':memory:');
  const sent = [];
  const audits = [];
  const pusher = createPusher({
    db,
    send: async (s, payload) => { sent.push({ endpoint: s.endpoint, payload }); return sendImpl(s); },
    audit: (event, meta) => audits.push({ event, meta }),
  });
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM push_subs').get().n;
  return { pusher, sent, audits, count };
}

test('subscribe stores one row per endpoint and replaces keys on resubscribe', async () => {
  const h = harness();
  h.pusher.subscribe(sub(1));
  h.pusher.subscribe(sub(1, { keys: { p256dh: 'new', auth: 'new' } }));
  assert.equal(h.count(), 1);
  await h.pusher.notify({ title: 't', body: 'b', url: '/' });
  assert.equal(h.sent.length, 1);
});

test('subscribe refuses http endpoints, oversized endpoints and missing keys', () => {
  const h = harness();
  assert.throws(() => h.pusher.subscribe(sub(1, { endpoint: 'http://push.example/1' })));
  assert.throws(() => h.pusher.subscribe(sub(1, { endpoint: `https://push.example/${'x'.repeat(2100)}` })));
  assert.throws(() => h.pusher.subscribe({ endpoint: 'https://push.example/1' }));
  assert.throws(() => h.pusher.subscribe(sub(1, { keys: { p256dh: 'x'.repeat(600), auth: 'a' } })));
  assert.throws(() => h.pusher.subscribe(null));
  assert.equal(h.count(), 0);
});

test('Review Focus 5: a 410 subscription is deleted and the others still get the push', async () => {
  const h = harness(async (s) => { if (s.endpoint.endsWith('/1')) throw fail(410); });
  h.pusher.subscribe(sub(1));
  h.pusher.subscribe(sub(2));
  await h.pusher.notify({ title: 't', body: 'b', url: '/' });
  assert.deepEqual(h.sent.map((s) => s.endpoint), ['https://push.example/1', 'https://push.example/2']);
  assert.equal(h.count(), 1);
});

test('a 500 from one push service is logged with its status only, nothing is deleted', async () => {
  const h = harness(async () => { throw fail(500); });
  h.pusher.subscribe(sub(1));
  await h.pusher.notify({ title: 't', body: 'b', url: '/' });
  assert.equal(h.count(), 1);
  assert.deepEqual(h.audits, [{ event: 'push_error', meta: { status: 500 } }]);
});

test('notify sends {title, body, url} as one JSON payload', async () => {
  const h = harness();
  h.pusher.subscribe(sub(1));
  await h.pusher.notify({ title: 'fix it', body: '작업이 끝났어요.', url: '/machines/hub?session=abc' });
  assert.deepEqual(JSON.parse(h.sent[0].payload), { title: 'fix it', body: '작업이 끝났어요.', url: '/machines/hub?session=abc' });
});

test('without a sender (no VAPID keys) notify is a quiet no-op', async () => {
  const pusher = createPusher({ db: openDb(':memory:'), send: null });
  pusher.subscribe(sub(1));
  await pusher.notify({ title: 't', body: 'b', url: '/' });
});

test('I6: malformed VAPID details turn push off with a warning instead of crashing', () => {
  const warns = [];
  const webpush = { setVapidDetails: () => { throw new Error('bad key'); }, sendNotification: () => {} };
  assert.equal(vapidSender(webpush, { publicKey: 'p', privateKey: 'k', subject: 's' }, (m) => warns.push(m)), null);
  assert.equal(warns.length, 1);
});

test('vapidSender: no keys → null; good keys → a sender', () => {
  const webpush = { setVapidDetails: () => {}, sendNotification: async () => 'sent' };
  assert.equal(vapidSender(webpush, { publicKey: '', privateKey: '' }, () => {}), null);
  assert.equal(typeof vapidSender(webpush, { publicKey: 'p', privateKey: 'k', subject: 's' }, () => {}), 'function');
});

