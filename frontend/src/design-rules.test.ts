// Static checks for findings that live in CSS / HTML / config, where jsdom renders nothing.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('design rules (final review of stage 2)', () => {
  it('C3: the device console and its session list follow the page color, not a black slab', () => {
    for (const f of ['./screens/DeviceConsole.module.css', './screens/AgentSessions.module.css']) {
      expect(read(f)).not.toMatch(/background:\s*#000\b/);
    }
  });

  it('C3: a chat with no tab dock below it clears the iOS home indicator', () => {
    for (const f of ['./screens/TaskScreen.module.css', './screens/DeviceScreen.module.css']) {
      expect(read(f)).toMatch(/\.body[^{]*\{[^}]*safe-bottom/);
    }
  });

  it('I7: losses in the briefing use the down color, the same one 주식 uses', () => {
    expect(read('./screens/StocksBriefing.module.css')).toMatch(/\.bad\s*\{\s*color:\s*var\(--dn\)/);
  });

  it('I8: no emoji or warning-sign glyphs in the briefing screen', () => {
    expect(read('./screens/StocksBriefing.tsx')).not.toMatch(/[⚠✅❌\u{1F300}-\u{1FAFF}]/u);
  });

  it('I9: the installed app is light like the pages it frames, and Korean', () => {
    const html = read('../index.html');
    expect(html).toMatch(/<html lang="ko">/);
    expect(html).not.toMatch(/theme-color" content="#000000"/);
    expect(html).toMatch(/apple-mobile-web-app-status-bar-style" content="default"/);
    const vite = read('../vite.config.ts');
    expect(vite).not.toMatch(/background_color: '#000000'|theme_color: '#000000'/);
  });
});
