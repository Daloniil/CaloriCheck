import { useEffect, useState } from 'react';
import { Bell, Download, Share, Smartphone, X } from 'lucide-react';
import {
  getNotificationPermission,
  isIosDevice,
  isRunningAsPwa,
  subscribeToWebPush,
} from '@/shared/lib/notifications';
import { Button } from '@/shared/ui/button';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const INSTALL_DISMISSED_KEY = 'caloricheck_install_dismissed';
const PUSH_DISMISSED_KEY = 'caloricheck_push_dismissed';

export function PwaOnboardingBanner() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [inPwa, setInPwa] = useState(() => isRunningAsPwa());
  const [showInstall, setShowInstall] = useState(
    () => !isRunningAsPwa() && localStorage.getItem(INSTALL_DISMISSED_KEY) !== '1',
  );
  const [perm, setPerm] = useState(() => getNotificationPermission());
  const [showPushPrompt, setShowPushPrompt] = useState(
    () =>
      isRunningAsPwa() &&
      getNotificationPermission() === 'default' &&
      localStorage.getItem(PUSH_DISMISSED_KEY) !== '1',
  );
  const [isSubscribing, setIsSubscribing] = useState(false);

  const isIos = isIosDevice();

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      if (localStorage.getItem(INSTALL_DISMISSED_KEY) !== '1') {
        setShowInstall(true);
      }
    };
    const onInstalled = () => {
      setInPwa(true);
      setShowInstall(false);
      if (getNotificationPermission() === 'default') {
        setShowPushPrompt(true);
      }
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    setDeferredPrompt(null);
    if (choice.outcome === 'accepted') {
      setShowInstall(false);
    }
  };

  const handleEnablePush = async () => {
    setIsSubscribing(true);
    try {
      await subscribeToWebPush();
      setPerm(getNotificationPermission());
      setShowPushPrompt(false);
    } finally {
      setIsSubscribing(false);
    }
  };

  // 1. If NOT installed as PWA yet -> show clean Install Guide banner
  if (!inPwa && showInstall) {
    return (
      <div className="mb-4 rounded-lg border border-primary/30 bg-card p-3.5 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary border border-primary/25">
              <Smartphone className="h-4 w-4" />
            </span>
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-foreground">
                Установи CaloriCheck как приложение
              </p>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {deferredPrompt
                  ? 'Мгновенный запуск с экрана «Домой» и push-уведомления о записях.'
                  : isIos
                    ? 'В Safari нажми «Поделиться» внизу, затем «На экран Домой» — так заработают push-уведомления.'
                    : 'В меню браузера выбери «Установить приложение» для мгновенного запуска и push-уведомлений.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Скрыть подсказку установки"
            onClick={() => {
              localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
              setShowInstall(false);
            }}
            className="p-1 text-muted-foreground hover:text-foreground rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {deferredPrompt ? (
          <Button size="sm" className="w-full" onClick={() => void handleInstallClick()}>
            <Download className="h-3.5 w-3.5" />
            Установить на телефон
          </Button>
        ) : isIos ? (
          <div className="flex items-center gap-2 rounded-md border border-border bg-background/70 px-3 py-2 text-[11px] text-secondary-foreground">
            <Share className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span>1. Нажми «Поделиться» → 2. «На экран Домой» → 3. Открой иконку</span>
          </div>
        ) : null}
      </div>
    );
  }

  // 2. Inside installed PWA -> prompt for Push Notifications if not granted yet
  if (inPwa && showPushPrompt && perm === 'default') {
    return (
      <div className="mb-4 rounded-lg border border-primary/30 bg-card p-3.5 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary border border-primary/25">
              <Bell className="h-4 w-4" />
            </span>
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-foreground">Включить push-уведомления?</p>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Пришлём пуш, когда ИИ добавит запись в фоне, и напомним в 22:00, если день ещё не затрекан.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Позже"
            onClick={() => {
              localStorage.setItem(PUSH_DISMISSED_KEY, '1');
              setShowPushPrompt(false);
            }}
            className="p-1 text-muted-foreground hover:text-foreground rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <Button size="sm" className="w-full" disabled={isSubscribing} onClick={() => void handleEnablePush()}>
          <Bell className="h-3.5 w-3.5" />
          {isSubscribing ? 'Подключаю...' : 'Разрешить уведомления'}
        </Button>
      </div>
    );
  }

  return null;
}
