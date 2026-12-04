/** The PWA updates itself (skipWaiting + clientsClaim), but an iPhone home-screen app only looked on a
    cold start, so a removed button could stay for days. Check again whenever the app comes back to the
    foreground, and reload once when the new worker takes over. The first install also fires
    `controllerchange`; with no controller at load there is nothing old to replace, so no reload. */
export function watchForUpdates(nav: Navigator = navigator, doc: Document = document, reload = () => window.location.reload()): void {
  const sw = nav.serviceWorker;
  if (!sw) return;
  const hadController = Boolean(sw.controller);
  let reloaded = false;
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState !== 'visible') return;
    sw.getRegistration().then((r) => r?.update()).catch(() => { /* offline: try next time */ });
  });
  sw.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    reload();
  });
}
