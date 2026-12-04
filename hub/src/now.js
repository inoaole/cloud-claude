// 지금 하는 일 (0.18.0): what runs, what waits for its turn, and what ended in the last 30 minutes,
// for the app's bar above the tabs and its sheet. Pure: the route passes sessions and devices in.
import { characterOf } from './devices.js';

const DONE_MS = 30 * 60e3;
const ORDER = { running: 0, waiting: 1, done: 2 };

export function nowJobs({ sessions, devices, homeId, now }) {
  const jobs = [];
  for (const s of sessions) {
    let state = null;
    let since = null;
    if (s.status === 'running') { state = 'running'; since = s.turnStartedAt; }
    else if (s.pending != null) { state = 'waiting'; since = s.pendingAt; }
    else if (s.turnEndedAt != null && now - s.turnEndedAt <= DONE_MS) { state = 'done'; since = s.turnEndedAt; }
    if (!state) continue;
    const d = devices.find((x) => x.id === s.deviceId);
    jobs.push({
      id: s.id,
      title: s.title,
      kind: s.id === homeId ? 'home' : s.kind === 'stock' ? 'stock' : s.repo ? 'task' : 'agent',
      deviceId: s.deviceId,
      deviceName: d?.label ?? null,
      character: d ? characterOf(d) : null,
      state,
      since: since ?? now,
      ok: state === 'done' ? (s.lastResultOk ?? null) : null,
    });
  }
  // Running and done: newest first is irrelevant for running (one per slot); waiting: first come first.
  return jobs.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.state === 'done' ? b.since - a.since : a.since - b.since));
}
