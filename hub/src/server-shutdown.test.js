import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HUB_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function waitForListeningPort(child) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for Hub listening port')), 5_000);
    const onData = (chunk) => {
      stdout += chunk;
      const match = stdout.match(/\[hub\] listening on :(\d+)/);
      if (!match) return;
      clearTimeout(timeout);
      child.stdout.off('data', onData);
      const port = Number(match[1]);
      if (port > 0) resolve(port);
      else reject(new Error(`Hub reported invalid listening port: ${port}`));
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', onData);
  });
}

async function waitForHealth(port, child) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null || child.signalCode != null) {
      throw new Error('Hub exited before becoming healthy');
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) return;
    } catch {
      // The child may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for Hub health check');
}

test('repeated shutdown signals produce one normal Hub process exit', { timeout: 15_000 }, async () => {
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
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
  }
});
