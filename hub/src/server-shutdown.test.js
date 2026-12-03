import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HUB_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LISTEN_TIMEOUT_MS = 5_000;
const HEALTH_TIMEOUT_MS = 5_000;
const HEALTH_REQUEST_TIMEOUT_MS = 500;

function waitForListeningPort(child) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    const finish = (fn, value) => {
      clearTimeout(timeout);
      child.stdout.off('data', onData);
      child.off('exit', onExit);
      fn(value);
    };
    const onData = (chunk) => {
      stdout += chunk;
      const match = stdout.match(/\[hub\] listening on :(\d+)/);
      if (!match) return;
      const port = Number(match[1]);
      if (port > 0) finish(resolve, port);
      else finish(reject, new Error(`Hub reported invalid listening port: ${port}`));
    };
    const onExit = () => finish(reject, new Error('Hub exited before reporting its listening port'));
    const timeout = setTimeout(
      () => finish(reject, new Error('Timed out waiting for Hub listening port')),
      LISTEN_TIMEOUT_MS,
    );
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', onData);
    child.once('exit', onExit);
  });
}

async function waitForHealth(port, child, fetchFn = globalThis.fetch) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode != null || child.signalCode != null) {
      throw new Error('Hub exited before becoming healthy');
    }
    try {
      const response = await fetchFn(`http://127.0.0.1:${port}/healthz`, {
        signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
      });
      if (response.ok) return;
    } catch {
      // The child may still be starting, or this individual request may have timed out.
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for Hub health check');
}

test('each health request has an abort deadline below the health-loop budget', { timeout: 2_000 }, async () => {
  let requestSignal;
  const captureFetch = async (_url, options) => {
    requestSignal = options?.signal;
    return { ok: true };
  };

  await waitForHealth(1, { exitCode: null, signalCode: null }, captureFetch);
  assert.ok(requestSignal instanceof AbortSignal);
  const aborted = requestSignal.aborted || await new Promise((resolve) => {
    const guard = setTimeout(() => resolve(false), 1_000);
    requestSignal.addEventListener('abort', () => {
      clearTimeout(guard);
      resolve(true);
    }, { once: true });
  });
  assert.equal(aborted, true, 'per-request signal did not abort below the health-loop budget');
});

test('repeated shutdown signals produce one normal Hub process exit', { timeout: 25_000 }, async () => {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: HUB_DIR,
    env: {
      ...process.env,
      HUB_PORT: '0',
      HUB_PIN: '2468',
      SESSION_SECRET: 'shutdown-test-secret-32-bytes-long',
      DB_FILE: ':memory:',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  try {
    const port = await waitForListeningPort(child);
    await waitForHealth(port, child);
    child.kill('SIGTERM');
    child.kill('SIGINT');
    const [code, signal] = await once(child, 'exit');
    assert.deepEqual(
      { code, signal },
      { code: 0, signal: null },
      `expected graceful shutdown; stderr:\n${stderr}`,
    );
  } finally {
    if (child.exitCode == null && child.signalCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
});
