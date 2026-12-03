// The home conversation's turn input (stage 3). The chat on the phone runs on without a break; agy's
// conversation starts fresh each day (each turn re-reads the whole conversation, which costs quota).
// A fresh conversation opens with who the assistant is and how it answers. A morning message the hub
// posted on its own is passed on until a turn after it ends well, so a reply to it makes sense to agy.
import { todayInTz } from './rollup.js';

export const HOME_PREAMBLE = (name) => `너는 "${name}", 이 사람의 개인 비서다. 한국어 해요체로 짧게 답한다. `
  + '이 사람의 하루, 주식, 기기, 작업은 hub 도구로 확인하고, 도구로 확인한 것만 사실로 말한다. '
  + '기기에 못 붙었거나 도구가 실패하면 못 했다고 그대로 말한다. 기기 id는 devices 도구로 찾는다. '
  + '프로젝트 위치는 device_find로 먼저 찾는다. '
  + '이모지는 쓰지 않는다.\n\n';

/** → (session, text) => the text agy gets. May clear session.conversationId (new day). */
export function homePrepare({ me, store, tz, now }) {
  return (session, text) => {
    const today = todayInTz(now(), tz);
    let fresh = session.conversationId == null;
    if (me.getSetting('homeDay') !== today) {
      if (!fresh) store.update(session.id, { conversationId: null });
      me.setSetting('homeDay', today);
      fresh = true;
    }
    let prefix = fresh ? HOME_PREAMBLE(me.get().name) : '';
    // agy has seen the morning message once a turn after it ended well; until then, pass it on.
    const events = store.read(session.id);
    const at = events.findLastIndex((e) => e.type === 'morning');
    if (at >= 0 && !events.slice(at + 1).some((e) => e.type === 'result' && e.ok === true)) {
      prefix += `[오늘 아침 네가 먼저 보낸 말]\n${events[at].text}\n\n`;
    }
    return prefix + text;
  };
}
