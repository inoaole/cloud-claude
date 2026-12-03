// Antigravity NDJSON -> the hub's existing phone/transcript events.
// Each bridge owns its mapper: text fragments and cumulative timers cannot cross sessions.
const asText = (value) => typeof value === 'string' ? value
  : (typeof value?.message === 'string' ? value.message : (value == null ? '' : JSON.stringify(value)));

export function createGeminiMapper() {
  const steps = new Map();
  let answered = false;
  let previousMs = 0;

  return (evt) => {
    const out = [];
    if (!evt || typeof evt !== 'object') return out;
    if (evt.event === 'init') return [{ type: 'status', state: 'ready' }];

    if (evt.event === 'result' && evt.result && typeof evt.result === 'object') {
      const r = evt.result;
      // Headless agy refuses what it cannot ask about and then ends with an empty reply.
      // Say so: an empty "done" reads as success.
      // Say which action: an empty "done" reads as success, and an unnamed "blocked" cannot be fixed.
      const blocked = Array.isArray(r.denied_actions) && r.denied_actions.length > 0 && !asText(r.response)
        ? `막혔어요: 이 작업에서 허용되지 않은 동작(${[...new Set(r.denied_actions.map((d) => d?.action).filter((a) => typeof a === 'string' && a))].join(', ') || '알 수 없음'})을 하려다 멈췄어요.`
        : null;
      const text = asText(r.error) || asText(r.response) || blocked;
      for (const s of steps.values()) {
        if (s.text && !s.done) { out.push({ type: 'assistant', text: s.text }); answered = true; }
        if (s.toolStarted && !s.done) out.push({ type: 'tool_result', id: s.id, ok: false, output: text || 'Tool ended without a result' });
      }
      if (!answered && r.status === 'SUCCESS' && typeof r.response === 'string' && r.response) {
        out.push({ type: 'assistant', text: r.response });
      }
      const totalMs = Number.isFinite(r.duration_seconds) ? Math.round(r.duration_seconds * 1000) : null;
      const ms = totalMs == null ? null : Math.max(0, totalMs - previousMs);
      if (totalMs != null) previousMs = totalMs;
      out.push({ type: 'result', ok: r.status === 'SUCCESS' && !blocked, ms, text });
      steps.clear(); answered = false;
      return out;
    }

    const s = evt.event === 'step_update' ? evt.step_update : null;
    if (!s || !Number.isInteger(s.step_index)) return out;
    if (s.step_type !== 'agent_response' && s.step_type !== 'tool') return out;
    const state = steps.get(s.step_index) || { text: '', done: false, streaming: false };
    if (state.done) return out;
    steps.set(s.step_index, state);
    if (s.step_type === 'agent_response') {
      const delta = typeof s.text_delta === 'string' ? s.text_delta : '';
      state.text += delta;
      if (s.state === 'ACTIVE') {
        state.streaming = true;
        if (delta) out.push({ type: 'assistant_delta', text: delta });
      } else if (s.state === 'DONE') {
        if (state.streaming && delta) out.push({ type: 'assistant_delta', text: delta });
        if (state.text) { out.push({ type: 'assistant', text: state.text }); answered = true; }
        state.done = true;
      }
    } else {
      const info = s.tool_info && typeof s.tool_info === 'object' ? s.tool_info : {};
      const id = `agy-${s.step_index}`;
      if (!state.toolStarted) {
        const input = info.parameters && typeof info.parameters === 'object' ? info.parameters : {};
        out.push({ type: 'tool_use', id, name: s.tool_name || info.name || 'tool', input });
        state.toolStarted = true;
        state.id = id;
      }
      if (s.state === 'DONE') {
        out.push({ type: 'tool_result', id, ok: !info.error, output: asText(info.error) || asText(info.output) });
        state.done = true;
      } else if (s.state === 'ERROR') {
        // A failed tool (an MCP result with isError, a refused command) ends here, not at the turn's end.
        out.push({ type: 'tool_result', id, ok: false, output: asText(info.output) || asText(info.error) });
        state.done = true;
      }
    }
    return out;
  };
}
