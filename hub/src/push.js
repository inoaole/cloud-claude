// Web push (stage 1): one kind of notification — a background task finished or failed.
// Subscriptions live in SQLite; a push service answering 404/410 means the phone dropped the
// subscription, so the row goes. Sending never throws into the caller.

/** A web-push sender, or null (push off) when keys are missing or rejected — never a boot crash. */
export function vapidSender(webpush, { publicKey, privateKey, subject }, warn = console.warn) {
  if (!publicKey || !privateKey) {
    warn('[push] VAPID keys are not set — task notifications are off.');
    return null;
  }
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
  } catch (err) {
    warn(`[push] VAPID details rejected (${err?.message || err}) — task notifications are off.`);
    return null;
  }
  return (subscription, payload) => webpush.sendNotification(subscription, payload, { TTL: 3600 });
}

const OK_STRING = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;

/**
 * @param send  (subscription, payloadString) → Promise — web-push's sendNotification, or null
 *              when no VAPID keys are configured (push off).
 */
export function createPusher({ db, send, audit = () => {} }) {
  const upsert = db.prepare(`INSERT INTO push_subs (endpoint, keys, created_at) VALUES (?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET keys = excluded.keys`);
  const all = db.prepare('SELECT endpoint, keys FROM push_subs');
  const drop = db.prepare('DELETE FROM push_subs WHERE endpoint = ?');

  return {
    subscribe(sub) {
      const endpoint = sub?.endpoint;
      const { p256dh, auth } = sub?.keys ?? {};
      if (!OK_STRING(endpoint, 2048) || !endpoint.startsWith('https://')) throw new Error('bad endpoint');
      if (!OK_STRING(p256dh, 512) || !OK_STRING(auth, 512)) throw new Error('bad keys');
      upsert.run(endpoint, JSON.stringify({ p256dh, auth }), Date.now());
    },
    async notify({ title, body, url }) {
      if (!send) return;
      const payload = JSON.stringify({ title, body, url });
      for (const row of all.all()) {
        try {
          await send({ endpoint: row.endpoint, keys: JSON.parse(row.keys) }, payload);
        } catch (err) {
          const status = err?.statusCode ?? null;
          if (status === 404 || status === 410) drop.run(row.endpoint);
          else audit('push_error', { status });
        }
      }
    },
  };
}
