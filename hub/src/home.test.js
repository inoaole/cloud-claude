import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createSessionStore } from './sessions.js';
import { createMe } from './me.js';
import { homePrepare, HOME_PREAMBLE } from './home.js';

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
  const prepare = homePrepare({ me, store, tz: 'Asia/Seoul', now: () => now });
  return { store, me, s, prepare, at: (t) => { now = t; } };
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
