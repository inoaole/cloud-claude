// QOS cockpit bridge. Runs the quant-bot cockpit as the briefing user (argv-only sudo, no shell) and turns
// its JSON + exit code into an HTTP status/body. Pure: `run(cmd, timeoutMs)` is injected and never rejects.
export const PROP_ID = /^prop:[0-9A-HJKMNP-TV-Z]{26}$/;
export const VERDICTS = ['supported', 'wrong_direction', 'unsupported', 'not_claim'];
const STATUS = { 0: 200, 2: 404, 3: 404, 4: 409, 5: 409, 6: 500 };

export const cockpitCommand = (cfg, args) => ({
  file: 'sudo',
  args: ['-n', '-u', cfg.user, '-H',
    // execFile's timeout only signals sudo, which does not relay it: bound the cockpit itself.
    '/usr/bin/timeout', '-k', '5', String(Math.ceil(cfg.timeoutMs / 1000)),
    // -I: `python -m` would otherwise put the caller's cwd on sys.path.
    cfg.python, '-I', '-m', 'quant_bot.qos.cockpit',
    '--home', cfg.home, '--config-dir', cfg.configDir, ...args, '--json'],
});

const bad = (error) => ({ status: 400, body: { error } });

export function createQos({ run, cfg }) {
  async function call(args) {
    let r;
    try { r = await run(cockpitCommand(cfg, args), cfg.timeoutMs); } catch { r = { code: -1, stdout: '' }; }
    const status = STATUS[r.code];
    if (!status) return { status: 502, body: { error: 'cockpit_failed' } };
    let body;
    try { body = JSON.parse(r.stdout); } catch { body = null; }
    if (body === null || typeof body !== 'object') return { status: 502, body: { error: 'cockpit_bad_output' } };
    return { status, body };
  }
  const checkId = (id) => (typeof id === 'string' && PROP_ID.test(id) ? null : bad('bad_id'));

  return {
    inbox: () => call(['inbox']),
    show: (id) => checkId(id) ?? call(['show', id]),
    decide(id, body) {
      const e = checkId(id); if (e) return e;
      const b = body && typeof body === 'object' ? body : {};
      const hasV = b.verdict !== undefined, hasA = b.approve !== undefined;
      if (hasV === hasA) return bad('bad_body'); // neither, or both
      if (hasV) {
        if (!VERDICTS.includes(b.verdict)) return bad('bad_verdict');
        if (b.severe !== undefined && typeof b.severe !== 'boolean') return bad('bad_severe');
        const s = b.seconds;
        if (s !== undefined && !(typeof s === 'number' && Number.isFinite(s) && s >= 0 && s <= 86400)) return bad('bad_seconds');
        return call(['audit', '--proposal', id, '--verdict', b.verdict,
          ...(b.severe ? ['--severe'] : []), ...(s !== undefined ? ['--seconds', String(s)] : [])]);
      }
      if (b.approve === true) return call(['approve', id]);
      if (b.approve !== false) return bad('bad_body');
      const r = b.reason;
      if (typeof r !== 'string' || r.length < 1 || r.length > 500 || r.includes('\0')) return bad('bad_reason');
      return call(['reject', id, `--reason=${r}`]);
    },
  };
}

const idsOf = (inbox) => [...(inbox?.pending ?? []), ...(inbox?.audit ?? [])].map((x) => x.id);
export const newItemIds = (prevIds, inbox) => idsOf(inbox).filter((id) => !prevIds.includes(id));

// One poll: notify when unseen items wait, then remember the current ids (ids that left the inbox are forgotten).
// With nothing stored (first run) everything pending counts as new.
export async function pollOnce({ qos, getIds, setIds, notify, audit }) {
  const r = await qos.inbox();
  if (r.status !== 200) return audit('qos_poll_failed', { status: r.status, error: r.body?.error });
  const all = idsOf(r.body);
  const fresh = newItemIds(getIds(), r.body);
  if (fresh.length) await notify({ title: '판정 대기', body: `새 항목 ${fresh.length}건, 모두 ${all.length}건`, url: '/stocks/verdicts' });
  setIds(all);
}
