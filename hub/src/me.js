// The assistant's name and color (chosen on 나) and the home conversation's session id.
// Kept in the `settings` key/value table so they survive a hub restart.
// Same five as the app's Character (frontend/src/components/Character.tsx).
const COLORS = ['butter', 'sky', 'mint', 'peach', 'lilac'];
const DEFAULTS = { name: '자비스', color: 'butter' };

export function createMe(db) {
  const read = db.prepare('SELECT value FROM settings WHERE key = ?');
  const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const del = db.prepare('DELETE FROM settings WHERE key = ?');
  const get = (key) => read.get(key)?.value ?? null;
  return {
    get: () => ({ name: get('name') ?? DEFAULTS.name, color: get('color') ?? DEFAULTS.color, homeSessionId: get('homeSessionId') }),
    /** Throws Error('bad_name' | 'bad_color'); nothing is written when either is bad. */
    update({ name, color } = {}) {
      let trimmed;
      if (name !== undefined) {
        trimmed = typeof name === 'string' ? name.trim() : '';
        const chars = [...trimmed].length;
        if (chars < 1 || chars > 12 || /[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error('bad_name');
      }
      if (color !== undefined && !COLORS.includes(color)) throw new Error('bad_color');
      if (trimmed !== undefined) write.run('name', trimmed);
      if (color !== undefined) write.run('color', color);
    },
    setHomeSessionId: (id) => write.run('homeSessionId', id),
    getSetting: get,
    setSetting: (key, value) => write.run(key, String(value)),
    clearSetting: (key) => del.run(key),
  };
}

/** The home conversation: one Gemini session on the hub device, created on first use and
    re-created if it was deleted. */
export function ensureHomeSession({ me, store, devices, config }) {
  // Not the workspace (a hub device that runs as another user): the assistant is the hub's own agy.
  const hub = devices.find((d) => d.role === 'hub' && !d.runAs && d.enabled !== false);
  if (!hub) return { error: 'no_hub_device' };
  const remembered = me.get().homeSessionId;
  const existing = remembered ? store.get(remembered) : null;
  // Reused only while it still lives on the current hub device (renamed or replaced → new one).
  if (existing && existing.deviceId === hub.id) {
    return { session: existing.model === config.homeModel ? existing : store.update(existing.id, { model: config.homeModel }) };
  }
  const session = store.create({ deviceId: hub.id, title: '홈', provider: 'gemini', model: config.homeModel });
  me.setHomeSessionId(session.id);
  return { session };
}
