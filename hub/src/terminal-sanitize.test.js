import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTerminalSanitizer } from './terminal-sanitize.js';

test('strips OSC 52 split across chunks and preserves CSI', () => {
  const s = createTerminalSanitizer();
  assert.equal(s.push('a\x1b]52;c;SGV'), 'a');
  assert.equal(s.push('sbG8=\x07b\x1b[31mred\x1b[0m'), 'b\x1b[31mred\x1b[0m');
});

test('strips ST-terminated OSC and holds a trailing high surrogate', () => {
  const s = createTerminalSanitizer();
  assert.equal(s.push('x\x1b]8;;https://bad'), 'x');
  assert.equal(s.push('\x1b\\y\uD83D'), 'y');
  assert.equal(s.push('\uDE00z'), '😀z');
});

test('bounds an unterminated OSC without swallowing later text forever', () => {
  const s = createTerminalSanitizer({ maxOscBytes: 4 });
  assert.equal(s.push('\x1b]52;abcdef'), '');
  assert.equal(s.push('still-osc\x07safe'), 'safe');
});
