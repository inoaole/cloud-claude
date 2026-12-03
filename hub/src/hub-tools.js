// The home assistant's tools (stage 3), served by mcp.js. All read-only: hub data (day timeline and
// note, stocks, devices, tasks) and four fixed looks at a device (device-query.js). A device that the
// tailnet says is away is answered "not reachable" at once, without an ssh attempt.
import { buildRollup, todayInTz } from './rollup.js';
import { getNote } from './notes.js';
import { requestFresh } from './home.js';
import { latestFor } from './market.js';
import { latestBriefing, lastBriefing } from './db.js';
import { queryCommand, findCommand, parseFind, DENIED_EXIT, NOT_FOUND_EXIT, NOT_A_FILE_EXIT } from './device-query.js';

const MAX_TEXT = 16000;
const cut = (s) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}… (cut)` : s);
const json = (v) => ({ text: cut(JSON.stringify(v)) });
const err = (text) => ({ text, isError: true });

const OBJ = (properties = {}, required = []) => ({ type: 'object', properties, required });
const DEVICE = { device: { type: 'string', description: 'Device id from the devices tool' } };
const PATH = { path: { type: 'string', description: 'Absolute path or ~/relative path on that device' } };

const checksOf = (b) => (Array.isArray(b?.watchlist_checks) ? b.watchlist_checks : []).map(
  ({ ticker, price, triggered, action, position }) => ({ ticker, price, triggered, action, position: position ?? null }));

/**
 * @param run      ({file,args}) → Promise<{code, stdout}>, never rejects (server.js runOnDevice)
 * @param probe    probeAll(devices, status) · readStatus: readTailnetStatus()
 */
export function createHubTools({ db, store, me, loadDevices, readStatus, probe, run, commandOpts, tz, now }) {
  /** Probe, then run `build(device)` on the device. `path` only names the target in error text. */
  async function onDevice(args, build, path) {
    const devices = (await loadDevices()).filter((d) => d.enabled !== false);
    const device = devices.find((d) => d.id === args.device);
    if (!device) return err(`Unknown device: ${args.device}. Call devices for the list.`);
    const label = `${device.label || device.id} (${device.id})`;
    const [state] = await probe([device], await readStatus());
    if (state?.status !== 'online') return err(`Could not reach ${label}: ${state?.detail || 'offline'}.`);
    let cmd;
    try { cmd = build(device); } catch (e) { return err(`Bad request: ${e.message}.`); }
    const r = await run(cmd);
    if (r.code === 255) return err(`Could not reach ${label} over ssh.`);
    if (r.code === DENIED_EXIT) return err('Refused: that path holds credentials.');
    if (r.code === NOT_FOUND_EXIT) return err(`Not found: ${path}.`);
    if (r.code === NOT_A_FILE_EXIT) return err(`Not a file: ${path}.`);
    if (r.code !== 0) return err(cut(`Failed (exit ${r.code})\n${r.stdout}`));
    return { text: r.stdout };
  }
  const query = (verb) => async (a) => {
    const r = await onDevice(a, (d) => queryCommand(d, verb, a.path, commandOpts), a.path);
    if (r.isError) return r;
    if (verb === 'read' && r.text.includes('\0')) return { text: 'Binary file, not shown.' };
    return { text: cut(r.text) };
  };

  return [
    {
      name: 'timeline',
      description: "The day's work log (commits by repo, coding sessions, collector status) and the day's one-line note.",
      inputSchema: OBJ({ date: { type: 'string', description: 'YYYY-MM-DD, default today' } }),
      call: async ({ date }) => {
        const day = date ?? todayInTz(now(), tz);
        let rollup;
        try { rollup = buildRollup(db, { date: day, tz, now: now() }); } catch (e) { return err(`Bad date: ${e.message}.`); }
        const { pulse, ...rest } = rollup;
        return json({ ...rest, note: getNote(db, day)?.text ?? null });
      },
    },
    {
      name: 'stocks',
      description: "Today's stock briefing: state (ready, pending, missing), status (failed = today's run failed, its data is not trustworthy), holdings with price, stop rule hit (triggered) and action.",
      inputSchema: OBJ(),
      call: async () => {
        const l = latestFor((d) => latestBriefing(db, d), now(), () => lastBriefing(db));
        return json({
          state: l.state,
          ...(l.briefing ? { date: l.briefing.date ?? null, status: l.briefing.status ?? null, checks: checksOf(l.briefing) } : {}),
          ...(l.last ? { last: { date: l.last.date ?? null, checks: checksOf(l.last) } } : {}),
        });
      },
    },
    {
      name: 'devices',
      description: 'The devices this hub can reach, with online or offline and why.',
      inputSchema: OBJ(),
      call: async () => {
        const rows = await probe(await loadDevices(), await readStatus());
        return json(rows.map(({ id, label, os, status, reason }) => ({ id, label, os, status, reason })));
      },
    },
    {
      name: 'tasks',
      description: 'Background coding tasks, newest first: title, device, running or idle, whether the last turn succeeded.',
      inputSchema: OBJ(),
      call: async () => {
        const home = me.get().homeSessionId;
        return json(store.list().filter((s) => s.id !== home && s.kind !== 'stock').slice(0, 20).map(
          ({ id, title, deviceId, status, lastResultOk, turnStartedAt }) => ({ id, title, deviceId, status, lastResultOk, turnStartedAt })));
      },
    },
    {
      name: 'device_ls',
      description: 'List a folder on a device (ls -la).',
      inputSchema: OBJ({ ...DEVICE, ...PATH }, ['device', 'path']),
      call: query('ls'),
    },
    {
      name: 'device_read',
      description: 'Read a text file on a device (first 64 KB).',
      inputSchema: OBJ({ ...DEVICE, ...PATH }, ['device', 'path']),
      call: query('read'),
    },
    {
      name: 'device_git',
      description: 'Git branch, changed files and last commit of a project folder on a device.',
      inputSchema: OBJ({ ...DEVICE, ...PATH }, ['device', 'path']),
      call: query('git'),
    },
    {
      name: 'device_processes',
      description: 'Running process names on a device, with pid and elapsed time.',
      inputSchema: OBJ(DEVICE, ['device']),
      call: query('ps'),
    },
    {
      name: 'device_find',
      description: 'Find git project folders on a device by (part of) the folder name. Use this before device_git or device_ls when you do not know where a project is.',
      inputSchema: OBJ({ ...DEVICE, name: { type: 'string', description: 'Part of the project folder name; empty lists all' } }, ['device']),
      call: async (a) => {
        const r = await onDevice(a, (d) => findCommand(d, commandOpts), '~');
        if (r.isError) return r;
        const want = String(a.name ?? '').toLowerCase();
        const hits = parseFind(r.text).filter((p) => p.split('/').pop().toLowerCase().includes(want));
        return hits.length ? { text: cut(hits.join('\n')) } : { text: `No git project named "${a.name ?? ''}" under ~ (5 levels deep).` };
      },
    },
    {
      name: 'fresh_start',
      description: 'Start a fresh conversation from the next message, keeping only this summary. Call it when a topic is done or the conversation got long. Write the summary in Korean, a few lines: what was decided and what is still open.',
      inputSchema: OBJ({ summary: { type: 'string', description: 'A few lines to carry into the next conversation' } }, ['summary']),
      call: async (a) => {
        requestFresh(me, a.summary);
        return { text: '다음 메시지부터 새 대화로 시작해요.' };
      },
    },
  ];
}
