// The home conversation's turn input (stage 3). The chat on the phone runs on without a break; agy's
// conversation starts fresh each day, and also when the assistant or the owner asks, after 40 turns,
// or after 6 idle hours (0.16.1): each turn re-reads the whole conversation, which costs quota.
// A fresh conversation opens with who the assistant is and how it answers. A morning message the hub
// posted on its own is passed on until a turn after it ends well, so a reply to it makes sense to agy.
import { todayInTz } from './rollup.js';

export const HOME_PREAMBLE = (name) => `너는 "${name}", 이 사람의 개인 비서다. 한국어 해요체로 짧게 답한다. `
  + '이 사람의 하루, 주식, 기기, 작업은 hub 도구로 확인하고, 도구로 확인한 것만 사실로 말한다. '
  + '기기에 못 붙었거나 도구가 실패하면 못 했다고 그대로 말한다. 기기 id는 devices 도구로 찾는다. '
  + '프로젝트 위치는 device_find로 먼저 찾는다. '
  + '이모지는 쓰지 않는다. '
  + '한 주제가 끝났거나 대화가 길어졌다고 느끼면 fresh_start 도구에 지금까지를 몇 줄로 요약해 넘긴다.\n\n';

export const FRESH_TURNS = 40;
export const FRESH_IDLE_MS = 6 * 3600 * 1000;
const SUMMARY_MAX = 1000;
const FRESH_NOTE = '새 대화를 시작했어요.';

/** The next home turn starts a fresh agy conversation, opening with this summary (the assistant's
    own compact; '' when the owner asked). Read and cleared by homePrepare. */
export function requestFresh(me, summary = '') {
  me.setSetting('homeFresh', [...String(summary ?? '').trim()].slice(0, SUMMARY_MAX).join(''));
}

/** → (session, text) => the text agy gets. Starts a fresh agy conversation (clears conversationId) on a
    new day, when asked (requestFresh), after FRESH_TURNS turns, or after FRESH_IDLE_MS without one. */
export function homePrepare({ me, store, tz, now, post = () => {} }) {
  return (session, text) => {
    const t = now();
    const today = todayInTz(t, tz);
    const summary = me.getSetting('homeFresh'); // null = nothing asked
    const turns = Number(me.getSetting('homeTurns') ?? 0);
    const idle = session.turnStartedAt != null && t - session.turnStartedAt >= FRESH_IDLE_MS;
    const reset = me.getSetting('homeDay') !== today || summary != null || turns >= FRESH_TURNS || idle;
    let fresh = session.conversationId == null;
    if (reset) {
      if (!fresh) {
        store.update(session.id, { conversationId: null });
        post(session.id, { type: 'note', text: FRESH_NOTE, at: t });
      }
      me.setSetting('homeDay', today);
      me.clearSetting('homeFresh');
      // Kept until the fresh conversation really exists: a first turn that fails to start must
      // not lose the assistant's own compact.
      if (summary) me.setSetting('homeSummary', summary); else me.clearSetting('homeSummary');
      fresh = true;
    }
    if (!fresh) me.clearSetting('homeSummary');
    const carried = me.getSetting('homeSummary');
    me.setSetting('homeTurns', fresh ? 1 : turns + 1);
    let prefix = fresh ? HOME_PREAMBLE(me.get().name) : '';
    if (fresh && carried) prefix += `[지난 대화 요약]\n${carried}\n\n`;
    // agy has seen the morning message once a turn after it ended well; until then, pass it on.
    const events = store.read(session.id);
    const at = events.findLastIndex((e) => e.type === 'morning');
    if (at >= 0 && !events.slice(at + 1).some((e) => e.type === 'result' && e.ok === true)) {
      prefix += `[오늘 아침 네가 먼저 보낸 말]\n${events[at].text}\n\n`;
    }
    return prefix + text;
  };
}
