import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { openDb } from './db.js';
import { mountResearch } from './research.js';
import { jsonErrorHandler } from './server-lifecycle.js';

const bearer = 'Bearer research-only';
const cookie = 'pin=ok';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function edition(revision = 1) {
  return {
    id: 'ssd', revision, previous: revision === 1 ? null : revision - 1, at: 1_700_000_000,
    kind: 'deep', title: '수요 추적', summary: '보류', next: '다음 실적 발표',
    sections: [{
      label: '수량', text: '출하량 확인\n'.repeat(500),
      evidence: [{ id: 's', root: 'SEC', url: 'https://example.org/filing', locator: 'p.1', published: 1_699_999_000 }],
    }],
  };
}

async function fixture(t, options = {}) {
  const db = openDb(':memory:');
  const app = express();
  const notices = [], audits = [];
  mountResearch(app, {
    db, token: 'research-only',
    requireAuth: (req, res, next) => req.headers.cookie === cookie ? next() : res.sendStatus(401),
    notify: async (notice) => notices.push(notice),
    audit: (...event) => audits.push(event),
    ...options,
  });
  app.use(express.json({ limit: '4kb' }));
  app.use(jsonErrorHandler());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); db.close(); });

  const url = 'http://127.0.0.1:' + server.address().port + '/api/research/reports';
  const read = (path = '', headers = { cookie }) => fetch(url + path, { headers });
  const send = (body, headers) => fetch(url, {
    method: 'POST', body,
    headers: {
      'Content-Type': 'application/json', Authorization: bearer,
      'X-Report-SHA256': sha256(body), ...headers,
    },
  });
  const post = (report, headers) => send(JSON.stringify(report), headers);
  return { read, send, post, notices, audits };
}

test('PIN reads and bearer writes are separate, even for the same browser', async (t) => {
  const { post, read } = await fixture(t);
  assert.equal((await post(edition(), { cookie, Authorization: '' })).status, 401);
  assert.equal((await post(edition(), { Authorization: 'Bearer wrong' })).status, 401);
  for (const path of ['', '/ssd']) {
    assert.equal((await read(path, { Authorization: bearer })).status, 401);
  }
  assert.deepEqual(await (await read()).json(), { items: [] });
  const missing = await read('/ssd');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'private, no-store');
});

test('an unconfigured publisher cannot write', async (t) => {
  const { post } = await fixture(t, { token: '' });
  assert.equal((await post(edition())).status, 401);
});

test('the digest covers the submitted bytes and an edition can never be overwritten', async (t) => {
  const { read, send, post, notices } = await fixture(t);
  const report = edition(2);
  const bytes = JSON.stringify(report, null, 2) + '\n';
  assert.ok(Buffer.byteLength(bytes) > 4096);
  const ack = { id: 'ssd', revision: 2, digest: sha256(bytes) };
  assert.deepEqual(await (await send(bytes)).json(), { ...ack, stored: true });
  assert.deepEqual(await (await send(bytes)).json(), { ...ack, stored: false });
  assert.equal((await post(report)).status, 409); // Even changing whitespace changes the digest.
  assert.equal((await post({ ...report, title: '교체' })).status, 409);
  const backfill = { ...edition(1), at: report.at + 1 };
  assert.equal((await (await post(backfill)).json()).stored, true);
  assert.equal((await (await post(backfill)).json()).stored, false);
  assert.equal((await post(edition(1))).status, 409);
  assert.deepEqual(notices, [{ title: '리서치', body: '새 보고서가 도착했어요', url: '/stocks/research/ssd' }]);
  const detail = await read('/ssd');
  assert.equal(detail.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await detail.json(), report);
  assert.equal((await post({ ...edition(3), kind: 'correction' })).status, 200);
  assert.equal(notices.length, 2);
  assert.equal((await (await read('/ssd')).json()).revision, 3);
});

test('the list returns only the newest edition per id, ordered by report time, without evidence', async (t) => {
  const { read, post } = await fixture(t);
  const { at, summary, title } = edition();
  await post({ ...edition(), at: at + 20 });
  await post(edition(2));
  await post({ ...edition(), id: 'auto', kind: 'quarter', at: at + 10 });
  const list = await read();
  assert.equal(list.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await list.json(), { items: [
    { id: 'auto', at: at + 10, title, summary, revision: 1 },
    { id: 'ssd', at, title, summary, revision: 2 },
  ] });
});

test('the list and detail use the validated values for duplicate JSON keys without changing the digest', async (t) => {
  const { read, send } = await fixture(t);
  const report = edition();
  const bytes = JSON.stringify(report).replace('{', '{"title":null,"summary":"old",');
  const { id, revision, at, title, summary } = report;
  assert.deepEqual(await (await send(bytes)).json(), { stored: true, id, revision, digest: sha256(bytes) });
  assert.deepEqual(await (await read('/ssd')).json(), report);
  assert.deepEqual(await (await read()).json(), { items: [{ id, revision, at, title, summary }] });
});

test('only bounded UTF-8 JSON with a matching SHA-256 is accepted', async (t) => {
  const { read, send, post } = await fixture(t);
  const bytes = Buffer.from(JSON.stringify(edition()));
  bytes[bytes.indexOf('수요')] = 0xff; // Replacement decoding would silently change the title.
  assert.equal((await send(bytes)).status, 400);
  assert.equal((await send('{')).status, 400);
  assert.equal((await post(edition(), { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(edition(), { 'X-Report-SHA256': '0'.repeat(64) })).status, 400);
  assert.equal((await post({ ...edition(), summary: 'x'.repeat(256 * 1024) })).status, 413);
  assert.deepEqual(await (await read()).json(), { items: [] });
});

test('incomplete reports, unexpected fields, invalid editions and unsafe evidence fail closed', async (t) => {
  const { post, notices } = await fixture(t);
  const r = edition();
  const section = r.sections[0];
  const source = section.evidence[0];
  for (const change of [
    { id: '../escape' }, { revision: 0 }, { revision: 2 }, { at: 0 }, { at: 1.5 },
    { kind: 'draft' }, { account: 1 }, { next: '  ' }, { sections: [] },
    { sections: [{ ...section, evidence: [] }] },
    { sections: [{ ...section, text: null }] },
  ]) {
    assert.equal((await post({ ...r, ...change })).status, 400);
  }
  for (const change of [
    { url: 'javascript:alert(1)' }, { url: 'https://user:secret@example.org' },
    { url: 'http://example.org' }, { url: 'invalid' }, { url: 'https:example.org' },
    { published: -1 }, { published: r.at + 1 }, { locator: '' }, { extra: 1 },
  ]) {
    assert.equal((await post({ ...r, sections: [{ ...section, evidence: [{ ...source, ...change }] }] })).status, 400);
  }
  assert.deepEqual(notices, []);
});

test('push failure is audited without exposing the report or invalidating its receipt', async (t) => {
  const { post, audits, read } = await fixture(t, { notify: async () => { throw Error('private'); } });
  assert.equal((await (await post(edition())).json()).stored, true);
  assert.equal((await (await post(edition())).json()).stored, false);
  assert.deepEqual(audits, [['research_push_failed', { id: 'ssd' }]]);
  assert.deepEqual(await (await read('/ssd')).json(), edition());
});
