import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import { openDb } from './db.js';
import { createSessionStore } from './sessions.js';
import { createMe, ensureHomeSession } from './me.js';

const fresh = () => { const db = openDb(':memory:'); return { db, me: createMe(db), store: createSessionStore(db) }; };
const hub = { id: 'hub', role: 'hub', enabled: true };
const config = { agentModel: 'gemini-4-neon-high', homeModel: 'gemini-4-hydrogen-low' };

test('me: defaults to 자비스 and butter', () => {
  assert.deepEqual(fresh().me.get(), { name: '자비스', color: 'butter', homeSessionId: null });
});

test('me: trims the name and keeps it', () => {
  const { me } = fresh();
  me.update({ name: '  나비  ' });
  assert.equal(me.get().name, '나비');
  me.update({ color: 'lilac' });
  assert.deepEqual(me.get(), { name: '나비', color: 'lilac', homeSessionId: null });
});

test('Review Focus 4: me refuses an empty, 13-character or multi-line name and a color outside the five', () => {
  const { me } = fresh();
  for (const name of ['', '   ', 'x'.repeat(13), 'a\nb', 42]) assert.throws(() => me.update({ name }), /bad_name/);
  assert.throws(() => me.update({ color: 'red' }), /bad_color/);
  assert.equal(me.get().name, '자비스');
  me.update({ name: '가나다라마바사아자차카타' }); // 12 Korean characters is fine
  assert.equal(me.get().name.length, 12);
});

test('me: remembers the home session id across reopening the db file', () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'cc-me-')), 't.db');
  createMe(openDb(file)).setHomeSessionId('abcdefgh');
  assert.equal(createMe(openDb(file)).get().homeSessionId, 'abcdefgh');
});

test('Review Focus 3: ensureHomeSession creates a Gemini session on the hub device and remembers it', () => {
  const { me, store } = fresh();
  const r = ensureHomeSession({ me, store, devices: [{ id: 'mac' }, hub], config });
  assert.equal(r.session.deviceId, 'hub');
  assert.equal(r.session.provider, 'gemini');
  assert.equal(r.session.model, 'gemini-4-hydrogen-low');
  assert.equal(me.get().homeSessionId, r.session.id);
});

test('ensureHomeSession returns the remembered session while it exists, and a new one after it was deleted', () => {
  const { me, store } = fresh();
  const first = ensureHomeSession({ me, store, devices: [hub], config }).session;
  assert.equal(ensureHomeSession({ me, store, devices: [hub], config }).session.id, first.id);
  store.remove(first.id);
  const second = ensureHomeSession({ me, store, devices: [hub], config }).session;
  assert.notEqual(second.id, first.id);
  assert.equal(me.get().homeSessionId, second.id);
});

test('ensureHomeSession with no hub device in devices.json → { error: "no_hub_device" }', () => {
  const { me, store } = fresh();
  assert.deepEqual(ensureHomeSession({ me, store, devices: [{ id: 'mac' }, { ...hub, enabled: false }], config }), { error: 'no_hub_device' });
});

test('I3: a remembered home session on a device that is no longer the hub is replaced', () => {
  const { me, store } = fresh();
  const old = ensureHomeSession({ me, store, devices: [{ id: 'oldhub', role: 'hub' }], config }).session;
  const now = ensureHomeSession({ me, store, devices: [{ id: 'oldhub' }, hub], config }).session;
  assert.notEqual(now.id, old.id);
  assert.equal(now.deviceId, 'hub');
});

test('ensureHomeSession moves the home session to the home model', () => {
  const { me, store } = fresh();
  const old = store.create({ deviceId: 'hub', title: '홈', provider: 'gemini', model: 'gemini-4-neon-high' });
  me.setHomeSessionId(old.id);
  const r = ensureHomeSession({ me, store, devices: [hub], config });
  assert.equal(r.session.id, old.id);
  assert.equal(r.session.model, 'gemini-4-hydrogen-low');
  assert.equal(store.get(old.id).model, 'gemini-4-hydrogen-low');
});

test('settings survive and are per key', () => {
  const { me } = fresh();
  assert.equal(me.getSetting('homeDay'), null);
  me.setSetting('homeDay', '2026-12-03');
  assert.equal(me.getSetting('homeDay'), '2026-12-03');
});

test('the home session never lands on the workspace device', () => {
  const { me, store } = fresh();
  const r = ensureHomeSession({ me, store, devices: [{ id: 'workspace', role: 'hub', runAs: 'ccworker' }, hub], config });
  assert.equal(r.session.deviceId, 'hub');
});
