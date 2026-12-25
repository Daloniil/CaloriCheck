/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const existingClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      await self.clients.claim();
      // Notify user when an already-installed PWA receives a fresh update
      if (existingClients.length > 0 && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          await self.registration.showNotification('CaloriCheck обновлён', {
            body: 'Установлена новая версия приложения — все улучшения уже готовы.',
            icon: '/icon-192.png',
            badge: '/icon-192.png',
            tag: 'caloricheck-app-update',
            data: { url: '/' },
          });
        } catch {
          // Ignore if notification display is restricted
        }
      }
    })(),
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'CaloriCheck',
    body: 'Обновление в дневнике',
    url: '/',
    tag: 'caloricheck-push',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      payload.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: payload.tag,
      data: { url: payload.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data as { url?: string } | undefined)?.url || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
