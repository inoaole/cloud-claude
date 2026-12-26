// Completed research only. The publisher has no read access, the PIN session no write access.
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import express from 'express';
import { bearer, tokenMatches } from './bearer-auth.js';

const path = '/api/research/reports';
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const seconds = (v) => Number.isSafeInteger(v) && v > 0 && v <= 253402300799; // through 9999, not ms
const fields = (obj, names) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === names.length && names.every((key) => Object.hasOwn(obj, key));

function validSource(e, at) {
  if (!fields(e, ['id', 'root', 'url', 'locator', 'published'])
      || ![e.id, e.root, e.url, e.locator].every(text) || !seconds(e.published) || e.published > at
      || !/^https:\/\/[^\s/\\]/i.test(e.url)) return false;
  const url = new URL(e.url); // invalid URLs fail the whole report
  return url.protocol === 'https:' && !url.username && !url.password;
}

function validReport(r) {
  if (!fields(r, ['id', 'revision', 'previous', 'at', 'kind', 'title', 'summary', 'next', 'sections'])) return false;
  return text(r.id) && /^[a-z0-9_-]{1,64}$/.test(r.id)
    && Number.isSafeInteger(r.revision) && r.revision > 0
    && r.previous === (r.revision === 1 ? null : r.revision - 1)
    && seconds(r.at) && ['daily', 'deep', 'quarter', 'correction'].includes(r.kind)
    && [r.title, r.summary, r.next].every(text)
    && Array.isArray(r.sections) && r.sections.length > 0 && r.sections.every((s) =>
      fields(s, ['label', 'text', 'evidence']) && text(s.label) && text(s.text)
      && Array.isArray(s.evidence) && s.evidence.length > 0 && s.evidence.every((e) => validSource(e, r.at)));
}

/** Mount before the global JSON parser so the digest covers the publisher's original UTF-8 bytes. */
export function mountResearch(app, { db, requireAuth, token, notify, audit }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS research (
      id TEXT NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL,
      digest TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (id, rev)
    );
  `);
  const same = db.prepare('SELECT digest FROM research WHERE id = ? AND rev = ?');
  const latest = db.prepare('SELECT body FROM research WHERE id = ? ORDER BY rev DESC LIMIT 1');
  const maxRev = db.prepare('SELECT MAX(rev) AS rev FROM research WHERE id = ?');
  const insert = db.prepare('INSERT INTO research (id, rev, at, digest, body) VALUES (?, ?, ?, ?, ?)');
  const list = db.prepare(`
    SELECT body
    FROM research JOIN (SELECT id, MAX(rev) AS rev FROM research GROUP BY id) USING (id, rev)
    ORDER BY at DESC, id LIMIT 50
  `);

  // Delivery may be out of order. Keep older editions for replay checks, but never notify for them.
  const save = db.transaction(({ id, revision, at }, digest, raw) => {
    const existing = same.get(id, revision);
    if (existing) return existing.digest === digest ? 'duplicate' : 'conflict';
    const current = maxRev.get(id).rev;
    insert.run(id, revision, at, digest, raw);
    return current != null && current > revision ? 'older' : 'new';
  });

  function requirePublisher(req, res, next) {
    if (!token || !tokenMatches(bearer(req.get('Authorization')), token)) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    next();
  }

  const rawJson = express.raw({ type: 'application/json', limit: '256kb', inflate: false });
  app.post(path, requirePublisher, rawJson, (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'expected_json' });
    const digest = createHash('sha256').update(req.body).digest('hex');
    if (digest !== req.get('X-Report-SHA256')) return res.status(400).json({ error: 'bad_digest' });
    if (!isUtf8(req.body)) return res.status(400).json({ error: 'bad_encoding' });
    const raw = req.body.toString('utf8');
    let report;
    try {
      report = JSON.parse(raw);
      if (!validReport(report)) return res.status(400).json({ error: 'bad_report' });
    } catch {
      return res.status(400).json({ error: 'bad_report' });
    }

    const state = save.immediate(report, digest, raw);
    if (state === 'conflict') return res.status(409).json({ error: 'revision_conflict' });
    const { id, revision } = report;
    // Only the committed edition is acknowledged. Push is best effort and contains no report text.
    if (state === 'new') {
      Promise.resolve().then(() => notify({
        title: '리서치', body: '새 보고서가 도착했어요', url: `/stocks/research/${id}`,
      })).catch(() => audit('research_push_failed', { id }));
    }
    res.json({ stored: state !== 'duplicate', id, revision, digest });
  });

  app.get(path, requireAuth, (_req, res) => {
    // Use the same parser as validation and detail. SQLite's json_extract picks the first duplicate key.
    const items = [];
    for (const { body } of list.iterate()) {
      const { id, revision, at, title, summary } = JSON.parse(body);
      items.push({ id, revision, at, title, summary });
    }
    res.set('Cache-Control', 'private, no-store').json({ items });
  });
  app.get(path + '/:id', requireAuth, (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const row = latest.get(req.params.id);
    if (!row) return res.status(404).json({ error: 'unknown_report' });
    res.json(JSON.parse(row.body));
  });
}
