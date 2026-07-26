import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRelayLimiter } from './relay-limits.js';

test('enforces per-mode and total limits and releases once', () => {
  const limiter = createRelayLimiter({ total: 2, pty: 1, shell: 2, agent: 2 });

  const releasePty = limiter.acquire('pty');
  assert.equal(typeof releasePty, 'function');
  assert.equal(limiter.acquire('pty'), null);

  const releaseShell = limiter.acquire('shell');
  assert.equal(typeof releaseShell, 'function');
  assert.equal(limiter.acquire('agent'), null);
  assert.deepEqual(limiter.counts(), { total: 2, pty: 1, shell: 1, agent: 0 });

  releasePty();
  releasePty();
  assert.equal(typeof limiter.acquire('agent'), 'function');
  assert.deepEqual(limiter.counts(), { total: 2, pty: 0, shell: 1, agent: 1 });

  releaseShell();
});

test('rejects unknown relay modes without changing counts', () => {
  const limiter = createRelayLimiter({ total: 4, pty: 2, shell: 2, agent: 2 });

  assert.throws(() => limiter.acquire('unknown'), /bad relay mode/);
  assert.throws(() => limiter.acquire('total'), /bad relay mode/);
  assert.deepEqual(limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });
});

for (const mode of ['toString', 'constructor', '__proto__']) {
  test(`rejects inherited relay mode ${mode} without consuming capacity`, () => {
    const limiter = createRelayLimiter({ total: 1, pty: 1, shell: 1, agent: 1 });

    assert.throws(() => limiter.acquire(mode), /bad relay mode/);
    assert.deepEqual(limiter.counts(), { total: 0, pty: 0, shell: 0, agent: 0 });

    const releasePty = limiter.acquire('pty');
    assert.equal(typeof releasePty, 'function');
    releasePty();
  });
}
