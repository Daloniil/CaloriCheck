import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/app/App';
import { ErrorBoundary } from '@/app/ErrorBoundary';
import '@/app/styles/index.css';

// Lock screen orientation to portrait where supported (Android PWA)
try {
  const orientation = screen.orientation as ScreenOrientation & { lock?: (mode: string) => Promise<void> };
  void orientation?.lock?.('portrait-primary')?.catch(() => {});
} catch {
  // iOS Safari does not support Screen Orientation Lock API (handled via CSS overlay)
}

// Auto-update PWA silently when a new Service Worker activates
if ('serviceWorker' in navigator) {
  let isReloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (isReloading) return;
    isReloading = true;
    window.location.reload();
  });

  const checkForUpdates = () => {
    void navigator.serviceWorker.getRegistration().then((reg) => {
      if (reg) void reg.update();
    });
  };

  window.addEventListener('focus', checkForUpdates);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForUpdates();
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
