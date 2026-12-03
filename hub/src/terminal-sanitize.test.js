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

test('repeated ESC cannot reconstruct an OSC introducer across chunks', () => {
  const s = createTerminalSanitizer();
  assert.equal(s.push('a\x1b\x1b'), 'a');
  assert.equal(s.push(']52;c;secret\x07b'), 'b');
});

test('strips C1 OSC split across chunks and preserves CSI', () => {
  const s = createTerminalSanitizer();
  assert.equal(s.push('a\u009d52;c;secret'), 'a');
  assert.equal(s.push('\u009cb\x1b[31mred\x1b[0m'), 'b\x1b[31mred\x1b[0m');
});

test('C1 OSC supersedes a pending ESC across chunks', () => {
  const s = createTerminalSanitizer();
  assert.equal(s.push('a\x1b'), 'a');
  assert.equal(s.push('\u009d52;c;secret\u009cb'), 'b');
});

test('C1 ST terminates a 7-bit OSC after a trailing ESC', () => {
  const s = createTerminalSanitizer();
  assert.equal(s.push('a\x1b]52;c;secret\x1b'), 'a');
  assert.equal(s.push('\u009cb'), 'b');
});

test('C1 ST terminates an oversized OSC', () => {
  const s = createTerminalSanitizer({ maxOscBytes: 4 });
  assert.equal(s.push('\x1b]52;abcdef'), '');
  assert.equal(s.push('still-osc\u009csafe'), 'safe');
});

test('C1 ST terminates an oversized OSC after a trailing ESC', () => {
  const s = createTerminalSanitizer({ maxOscBytes: 4 });
  assert.equal(s.push('\x1b]52;abcdef\x1b'), '');
  assert.equal(s.push('\u009csafe'), 'safe');
});

test('flush emits a pending ESC and resets state', () => {
  const s = createTerminalSanitizer();
  assert.equal(s.push('a\x1b'), 'a');
  assert.equal(s.flush(), '\x1b');
  assert.equal(s.push('b'), 'b');
});

test('flush emits a held high surrogate', () => {
  const s = createTerminalSanitizer();
  assert.equal(s.push('\uD83D'), '');
  assert.equal(s.flush(), '\uD83D');
});
