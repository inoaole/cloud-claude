import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nowJobs } from './now.js';

const NOW = 100 * 60e3;
const DEVICES = [{ id: 'hub', label: '작업 공간', character: { kind: 'acorn', color: 'natural' } }, { id: 'gpu', label: 'GPU 서버' }];
const S = (o) => ({ deviceId: 'hub', title: o.id, kind: 'agent', repo: null, status: 'idle', pending: null, pendingAt: null, turnStartedAt: null, turnEndedAt: null, ...o });

test('running first, then waiting oldest first, then done within 30 min newest first', () => {
  const sessions = [
    S({ id: 'Old', turnEndedAt: NOW - 31 * 60e3 }),
    S({ id: 'D', turnEndedAt: NOW - 10 * 60e3, lastResultOk: true }),
    S({ id: 'D2', turnEndedAt: NOW - 5 * 60e3, lastResultOk: false }),
    S({ id: 'W1', pending: 'x', pendingAt: 50 }),
    S({ id: 'R', status: 'running', turnStartedAt: 100 }),
    S({ id: 'W2', status: 'starting', pending: 'y', pendingAt: 40 }),
  ];
  const jobs = nowJobs({ sessions, devices: DEVICES, homeId: null, now: NOW });
  assert.deepEqual(jobs.map((j) => j.id), ['R', 'W2', 'W1', 'D2', 'D']);
  assert.deepEqual(jobs.map((j) => j.state), ['running', 'waiting', 'waiting', 'done', 'done']);
  assert.deepEqual(jobs.map((j) => j.since), [100, 40, 50, NOW - 5 * 60e3, NOW - 10 * 60e3]);
  assert.equal(jobs.at(-1).ok, true);
  assert.equal(jobs.at(-2).ok, false);
  assert.equal(jobs[0].ok, null);
});

test('a running session with something waiting is running (its follow-up goes with it)', () => {
  const jobs = nowJobs({ sessions: [S({ id: 'R', status: 'running', turnStartedAt: 1, pending: 'more', pendingAt: 2 })], devices: DEVICES, homeId: null, now: NOW });
  assert.deepEqual(jobs.map((j) => [j.id, j.state]), [['R', 'running']]);
});

test('kind, device name and character', () => {
  const sessions = [
    S({ id: 'h', status: 'running', turnStartedAt: 1 }),
    S({ id: 'k', kind: 'stock', title: 'NVDA 묻기', pending: 'q', pendingAt: 3 }),
    S({ id: 't', repo: 'o/r', pending: 'q', pendingAt: 4 }),
    S({ id: 'g', deviceId: 'gpu', status: 'running', turnStartedAt: 2 }),
    S({ id: 'x', deviceId: 'gone', status: 'running', turnStartedAt: 3 }),
  ];
  const jobs = Object.fromEntries(nowJobs({ sessions, devices: DEVICES, homeId: 'h', now: NOW }).map((j) => [j.id, j]));
  assert.deepEqual([jobs.h.kind, jobs.k.kind, jobs.t.kind, jobs.g.kind], ['home', 'stock', 'task', 'agent']);
  assert.deepEqual(jobs.t, { id: 't', title: 't', kind: 'task', deviceId: 'hub', deviceName: '작업 공간', character: { kind: 'acorn', color: 'natural' }, state: 'waiting', since: 4, ok: null });
  assert.deepEqual(jobs.g.character, { kind: 'cloud', color: 'steel' });
  assert.equal(jobs.x.deviceName, null);
  assert.equal(jobs.x.character, null);
});
