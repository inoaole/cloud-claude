import { describe, expect, it, vi } from 'vitest';
import { watchForUpdates } from './pwa';

function fakes({ controller = {} as object | null } = {}) {
  const sw = Object.assign(new EventTarget(), { controller, getRegistration: vi.fn() });
  const update = vi.fn().mockResolvedValue(undefined);
  sw.getRegistration.mockResolvedValue({ update });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const reload = vi.fn();
  return { nav: { serviceWorker: sw } as unknown as Navigator, sw, doc: doc as unknown as Document, docT: doc, update, reload };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('watchForUpdates', () => {
  it('coming back to the foreground asks the service worker for an update', async () => {
    const f = fakes();
    watchForUpdates(f.nav, f.doc, f.reload);
    f.docT.dispatchEvent(new Event('visibilitychange'));
    await tick();
    expect(f.update).toHaveBeenCalledTimes(1);
  });

  it('going to the background does not', async () => {
    const f = fakes();
    watchForUpdates(f.nav, f.doc, f.reload);
    f.docT.visibilityState = 'hidden';
    f.docT.dispatchEvent(new Event('visibilitychange'));
    await tick();
    expect(f.update).not.toHaveBeenCalled();
  });

  it('a new worker taking control reloads once, when one was already in control', () => {
    const f = fakes();
    watchForUpdates(f.nav, f.doc, f.reload);
    f.sw.dispatchEvent(new Event('controllerchange'));
    f.sw.dispatchEvent(new Event('controllerchange'));
    expect(f.reload).toHaveBeenCalledTimes(1);
  });

  it('the first install (no controller yet) does not reload', () => {
    const f = fakes({ controller: null });
    watchForUpdates(f.nav, f.doc, f.reload);
    f.sw.dispatchEvent(new Event('controllerchange'));
    expect(f.reload).not.toHaveBeenCalled();
  });

  it('without service workers it does nothing', () => {
    expect(() => watchForUpdates({} as Navigator, fakes().doc, vi.fn())).not.toThrow();
  });
});
