import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createSessionStore } from './sessions.js';
import { createMe } from './me.js';
import { homePrepare, HOME_PREAMBLE, requestFresh } from './home.js';

const CID = '09b81b83-45af-40de-b4fc-7de66a735b57';
const DAY1 = Date.parse('2026-12-03T01:00:00Z'); // 10:00 KST
const DAY2 = Date.parse('2026-12-04T00:30:00Z'); // 09:30 KST next day

function setup() {
  const db = openDb(':memory:');
  const store = createSessionStore(db);
  const me = createMe(db);
  me.update({ name: '모모' });
  const s = store.create({ deviceId: 'hub', title: '홈', provider: 'gemini', model: 'm' });
  let now = DAY1;
  const posted = [];
  const prepare = homePrepare({ me, store, tz: 'Asia/Seoul', now: () => now, post: (id, e) => posted.push([id, e]) });
  return { store, me, s, prepare, posted, at: (t) => { now = t; } };
}

test('first turn of a new day drops the conversation and adds the preamble', () => {
  const { store, me, s, prepare, at } = setup();
  me.setSetting('homeDay', '2026-12-03');
  store.update(s.id, { conversationId: CID });
  at(DAY2);
  const input = prepare(store.get(s.id), '오늘 뭐 있어?');
  assert.equal(store.get(s.id).conversationId, null);
  assert.equal(me.getSetting('homeDay'), '2026-12-04');
  assert.ok(input.startsWith('너는 "모모", 이 사람의 개인 비서다.'));
  assert.ok(input.endsWith('\n\n오늘 뭐 있어?'));
});

test('same day keeps the conversation and adds nothing', () => {
  const { store, me, s, prepare } = setup();
  me.setSetting('homeDay', '2026-12-03');
  store.update(s.id, { conversationId: CID });
  assert.equal(prepare(store.get(s.id), 'hi'), 'hi');
  assert.equal(store.get(s.id).conversationId, CID);
});

test('morning text is passed until a successful result follows it', () => {
  const { store, me, s, prepare } = setup();
  me.setSetting('homeDay', '2026-12-03');
  store.update(s.id, { conversationId: CID });
  const M = '좋은 아침이에요. 주식 브리핑은 아직 못 받았어요.';
  store.append(s.id, { type: 'morning', text: M, at: DAY1 - 1000 });
  store.append(s.id, { type: 'user', text: '왜?' }); // the worker stores the user event before prepare
  assert.equal(prepare(store.get(s.id), '왜?'), `[오늘 아침 네가 먼저 보낸 말]\n${M}\n\n왜?`);
  // The turn failed to start: agy never saw it, so the next turn passes it again.
  store.append(s.id, { type: 'result', ok: false, text: 'The task could not start on the device.' });
  store.append(s.id, { type: 'user', text: '다시' });
  assert.match(prepare(store.get(s.id), '다시'), /오늘 아침 네가 먼저 보낸 말/);
  store.append(s.id, { type: 'result', ok: true });
  store.append(s.id, { type: 'user', text: '그렇구나' });
  assert.equal(prepare(store.get(s.id), '그렇구나'), '그렇구나');
});

test('the preamble points at device_find for project locations', () => {
  assert.match(HOME_PREAMBLE('x'), /device_find/);
});

const ongoing = ({ store, me, s }, turnStartedAt = DAY1 - 60_000) => {
  me.setSetting('homeDay', '2026-12-03');
  store.update(s.id, { conversationId: CID, turnStartedAt });
};

test('the assistant asked: fresh, with its summary after the preamble, once', () => {
  const h = setup();
  ongoing(h);
  requestFresh(h.me, '주식 얘기 끝. 내일 NVDA 다시 보기로 함.');
  const input = h.prepare(h.store.get(h.s.id), '안녕');
  assert.equal(h.store.get(h.s.id).conversationId, null);
  assert.ok(input.startsWith('너는 "모모"'));
  assert.ok(input.includes('[지난 대화 요약]\n주식 얘기 끝. 내일 NVDA 다시 보기로 함.\n\n안녕'));
  assert.deepEqual(h.posted.map(([id, e]) => [id, e.type, e.text]), [[h.s.id, 'note', '새 대화를 시작했어요.']]);
  h.store.update(h.s.id, { conversationId: CID });
  assert.equal(h.prepare(h.store.get(h.s.id), '또'), '또'); // only once
});

test('the owner asked (no summary): fresh without a summary block', () => {
  const h = setup();
  ongoing(h);
  requestFresh(h.me);
  const input = h.prepare(h.store.get(h.s.id), '안녕');
  assert.equal(h.store.get(h.s.id).conversationId, null);
  assert.ok(!input.includes('[지난 대화 요약]'));
  assert.equal(h.posted.length, 1);
});

test('the summary is cut to 1000 characters', () => {
  const h = setup();
  requestFresh(h.me, 'ㄱ'.repeat(1500));
  assert.equal([...h.me.getSetting('homeFresh')].length, 1000);
});

test('after 40 turns in one conversation the next starts fresh, and the count starts over', () => {
  const h = setup();
  ongoing(h);
  for (let i = 0; i < 40; i += 1) assert.equal(h.prepare(h.store.get(h.s.id), 'x'), 'x');
  h.prepare(h.store.get(h.s.id), 'x');
  assert.equal(h.store.get(h.s.id).conversationId, null);
  h.store.update(h.s.id, { conversationId: CID });
  assert.equal(h.prepare(h.store.get(h.s.id), 'y'), 'y');
});

test('six idle hours start fresh; five do not; a first turn is not idle', () => {
  const h = setup();
  ongoing(h, DAY1 - 5 * 3600_000);
  assert.equal(h.prepare(h.store.get(h.s.id), 'x'), 'x');
  h.store.update(h.s.id, { turnStartedAt: DAY1 - 6 * 3600_000 - 1 });
  h.prepare(h.store.get(h.s.id), 'x');
  assert.equal(h.store.get(h.s.id).conversationId, null);
  const g = setup();
  g.me.setSetting('homeDay', '2026-12-03');
  g.prepare(g.store.get(g.s.id), 'first');
  assert.equal(g.posted.length, 0); // the very first conversation gets no "새 대화" line
});

test('Final: a summary survives a fresh turn that never got a conversation, and goes once one exists', () => {
  const h = setup();
  ongoing(h);
  requestFresh(h.me, '요약 한 줄');
  assert.ok(h.prepare(h.store.get(h.s.id), 'a').includes('[지난 대화 요약]\n요약 한 줄'));
  // The turn failed to start: still no conversation id. The next turn carries the summary again.
  assert.ok(h.prepare(h.store.get(h.s.id), 'b').includes('[지난 대화 요약]\n요약 한 줄'));
  h.store.update(h.s.id, { conversationId: CID }); // that one started
  assert.equal(h.prepare(h.store.get(h.s.id), 'c'), 'c');
});
