// Push handlers, loaded into the generated service worker via workbox.importScripts (vite.config.ts).
// Payload from the hub: { title, body, url }.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* not JSON: show a plain notice */ }
  event.waitUntil(self.registration.showNotification(data.title || 'cloud-claude', {
    body: data.body || '',
    data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins[0];
    if (win) {
      await win.navigate(url).catch(() => {});
      return win.focus();
    }
    return self.clients.openWindow(url);
  })());
});
