// Toss Securities Open API, read-only (0.17.0, issue #42). The same key can place orders, so the hub
// only ever calls the read paths below: anything else throws before a request is made, and there is
// no POST but the token. Secrets and the token never appear in errors or logs.
export const TOSS_BASE = 'https://openapi.tossinvest.com';
export const TOSS_PATHS = Object.freeze([
  '/api/v1/prices', '/api/v1/candles', '/api/v1/stocks', '/api/v1/exchange-rate',
  '/api/v1/holdings', '/api/v1/accounts', '/api/v1/market-calendar/US',
]);
// Seconds a read is kept in memory.
const TTL = {
  '/api/v1/holdings': 20, '/api/v1/prices': 10, '/api/v1/exchange-rate': 600, '/api/v1/candles': 1800,
  '/api/v1/stocks': 86400, '/api/v1/accounts': 600, '/api/v1/market-calendar/US': 600,
};

/** Toss sends numbers as strings. Unknown stays unknown (null), never guessed. */
export function num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const codeOf = async (res) => {
  try { return String((await res.json())?.error?.code ?? ''); } catch { return ''; }
};

export function createToss({ clientId, clientSecret, account, fetch = globalThis.fetch, now = Date.now }) {
  let token = null;
  let tokenUntil = 0;
  const cache = new Map();

  let pending = null;
  // One token at a time: Toss revokes the previous token when it issues a new one (live, 2026-12-04:
  // two parallel first reads → `401 token-revoked`). Reads that start together wait for the same one.
  async function auth(renew = false) {
    if (!clientId || !clientSecret) throw new Error('toss_not_configured');
    if (!renew && token && now() < tokenUntil) return token;
    if (!pending) {
      pending = (async () => {
        const res = await fetch(`${TOSS_BASE}/oauth2/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }).toString(),
        });
        if (res.status !== 200) throw new Error(`toss_auth_${res.status}`);
        const body = await res.json();
        token = String(body.access_token);
        tokenUntil = now() + ((Number(body.expires_in) || 3600) - 60) * 1000;
        return token;
      })().finally(() => { pending = null; });
    }
    return pending;
  }

  async function get(path, params = {}, { account: withAccount = false } = {}) {
    if (!TOSS_PATHS.includes(path)) throw new Error('toss_path_not_allowed');
    const qs = new URLSearchParams(params).toString();
    const key = `${path}?${qs}`;
    const hit = cache.get(key);
    if (hit && now() < hit.until) return hit.value;
    const url = `${TOSS_BASE}${path}${qs ? `?${qs}` : ''}`;
    const send = async (renew) => fetch(url, { headers: {
      Authorization: `Bearer ${await auth(renew)}`, ...(withAccount ? { 'X-Tossinvest-Account': String(account) } : {}),
    } });
    let res = await send(false);
    // The briefing runner shares this key: its new token revokes ours. Renew once and retry.
    if (res.status === 401) res = await send(true);
    if (res.status === 429) {
      const wait = Math.min(5, Number(res.headers?.get?.('Retry-After')) || 1);
      await new Promise((r) => setTimeout(r, wait * 1000));
      res = await send(false);
    }
    if (res.status !== 200) throw new Error(`toss_http_${res.status}:${await codeOf(res)}`);
    const value = (await res.json())?.result ?? null;
    cache.set(key, { value, until: now() + (TTL[path] ?? 10) * 1000 });
    return value;
  }

  return { get };
}
