import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const configUrl = new URL('./config.js', import.meta.url).href;

function loadConfig(env = {}) {
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { config } from ${JSON.stringify(configUrl)}; process.stdout.write(JSON.stringify(config));`,
    ],
    {
      encoding: 'utf8',
      env: { DOTENV_CONFIG_PATH: '/dev/null', ...env },
    },
  );

  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test('uses the exact relay and PTY resource limit defaults', () => {
  const config = loadConfig();

  assert.deepEqual(config.relayLimits, {
    total: 4,
    pty: 2,
    shell: 2,
    agent: 2,
  });
  assert.deepEqual(config.ptyLimits, {
    graceMs: 45_000,
    connectMs: 15_000,
    idleMs: 30 * 60_000,
    blockedMs: 10_000,
    inputBytes: 65_536,
    outputBytes: 64 * 1024 * 1024,
    highWaterBytes: 256 * 1024,
    lowWaterBytes: 64 * 1024,
    scrollbackLines: 300,
  });
});

test('parses relay counts, PTY durations, and byte limits from the environment', () => {
  const config = loadConfig({
    DEVICE_MAX_LIVE_RELAYS: '7',
    PTY_MAX_SESSIONS: '3',
    SHELL_MAX_SESSIONS: '4',
    AGENT_MAX_SESSIONS: '5',
    PTY_GRACE: '46s',
    PTY_CONNECT_TIMEOUT: '16s',
    PTY_IDLE_TIMEOUT: '31m',
    PTY_BLOCKED_TIMEOUT: '11s',
    PTY_INPUT_BYTES: '70000',
    PTY_OUTPUT_BYTES: '70000000',
    PTY_HIGH_WATER_BYTES: '300000',
    PTY_LOW_WATER_BYTES: '70000',
    PTY_SCROLLBACK_LINES: '400',
  });

  assert.deepEqual(config.relayLimits, {
    total: 7,
    pty: 3,
    shell: 4,
    agent: 5,
  });
  assert.deepEqual(config.ptyLimits, {
    graceMs: 46_000,
    connectMs: 16_000,
    idleMs: 31 * 60_000,
    blockedMs: 11_000,
    inputBytes: 70_000,
    outputBytes: 70_000_000,
    highWaterBytes: 300_000,
    lowWaterBytes: 70_000,
    scrollbackLines: 400,
  });
});

test('invalid QOS values fail startup', () => {
  const run = (env) => spawnSync(process.execPath, ['--input-type=module', '--eval', `import ${JSON.stringify(configUrl)}`],
    { encoding: 'utf8', env: { DOTENV_CONFIG_PATH: '/dev/null', ...env } });
  for (const env of [{ QOS_USER: '-u' }, { QOS_PYTHON: 'python' }, { QOS_HOME: 'rel' }, { QOS_CONFIG_DIR: 'x' }, { QOS_TIMEOUT_MS: 'abc' }, { QOS_TIMEOUT_MS: '-5' }]) {
    const r = run(env);
    assert.notEqual(r.status, 0, JSON.stringify(env));
    assert.match(r.stderr, /QOS_/);
  }
  assert.equal(run({}).status, 0);
});
