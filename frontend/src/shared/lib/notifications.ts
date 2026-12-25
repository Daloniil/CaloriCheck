import { apiRequest } from '@/shared/api/client';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isRunningAsPwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean(nav.standalone)
  );
}

export function isIosDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(window.navigator.userAgent);
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function subscribeToWebPush(): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;

  const perm =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  if (perm !== 'granted') return false;

  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return true;
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const { public_key } = await apiRequest<{ public_key: string }>('/api/diary/push/vapid-key');
      if (!public_key) return true;
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(public_key),
      });
    }
    await apiRequest('/api/diary/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(sub.toJSON()),
    });
    return true;
  } catch {
    return false;
  }
}

export async function requestNotificationPermission(): Promise<void> {
  if (getNotificationPermission() === 'default') {
    await subscribeToWebPush();
  }
}

export async function sendPwaNotification(title: string, body: string): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    // Prefer real server Web Push (works reliably even when app is backgrounded)
    const res = await apiRequest<{ sent: number }>('/api/diary/push/notify', {
      method: 'POST',
      body: JSON.stringify({ title, body, url: '/', tag: 'caloricheck-voice' }),
    });
    if (res.sent > 0) return;
  } catch {
    // Fall back to local SW notification
  }

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && 'showNotification' in reg) {
        await reg.showNotification(title, {
          body,
          icon: '/icon.svg',
          badge: '/icon.svg',
          tag: 'caloricheck-voice',
        });
        return;
      }
    }
    new Notification(title, { body, icon: '/icon.svg' });
  } catch {
    // Ignore if blocked
  }
}
