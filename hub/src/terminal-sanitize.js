export function createTerminalSanitizer({ maxOscBytes = 8192 } = {}) {
  let state = 'text';
  let oscBytes = 0;
  let surrogate = '';

  function push(input) {
    let chunk = surrogate + String(input ?? '');
    surrogate = '';
    if (chunk && /[\uD800-\uDBFF]/.test(chunk.at(-1))) {
      surrogate = chunk.at(-1);
      chunk = chunk.slice(0, -1);
    }
    let out = '';
    for (const ch of chunk) {
      if (state === 'text') {
        if (ch === '\x1b') state = 'esc';
        else if (ch === '\u009d') { state = 'osc'; oscBytes = 0; }
        else out += ch;
      } else if (state === 'esc') {
        if (ch === '\x1b') state = 'esc';
        else if (ch === ']' || ch === '\u009d') { state = 'osc'; oscBytes = 0; }
        else { out += `\x1b${ch}`; state = 'text'; }
      } else if (state === 'osc') {
        oscBytes += Buffer.byteLength(ch);
        if (ch === '\x07' || ch === '\u009c') state = 'text';
        else if (ch === '\x1b') state = 'oscEsc';
        else if (oscBytes > maxOscBytes) state = 'oscDrop';
      } else if (state === 'oscEsc') {
        oscBytes += Buffer.byteLength(ch);
        if (ch === '\\' || ch === '\u009c') state = 'text';
        else if (ch === '\x1b') state = 'oscEsc';
        else state = oscBytes > maxOscBytes ? 'oscDrop' : 'osc';
      } else if (state === 'oscDrop') {
        if (ch === '\x07' || ch === '\u009c') state = 'text';
        else if (ch === '\x1b') state = 'oscDropEsc';
      } else if (state === 'oscDropEsc') {
        if (ch === '\\' || ch === '\u009c') state = 'text';
        else state = ch === '\x1b' ? 'oscDropEsc' : 'oscDrop';
      }
    }
    return out;
  }

  function flush() {
    const out = state === 'esc' ? '\x1b' : '';
    state = 'text'; oscBytes = 0;
    const tail = surrogate;
    surrogate = '';
    return out + tail;
  }

  return { push, flush };
}
