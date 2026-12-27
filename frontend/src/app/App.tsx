import { useEffect, useState } from 'react';
import { Bell, CalendarDays, History, SlidersHorizontal, Smartphone } from 'lucide-react';
import { useSessionStore } from '@/entities/session/model/store';
import { useDiaryStore } from '@/entities/diary/model/store';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';
import { AuthPage } from '@/pages/AuthPage/AuthPage';
import { DashboardPage } from '@/pages/DashboardPage/DashboardPage';
import { HistoryPage } from '@/pages/HistoryPage/HistoryPage';
import { NotificationsPage } from '@/pages/NotificationsPage/NotificationsPage';
import { ProfilePage } from '@/pages/ProfilePage/ProfilePage';
import { BackgroundStatusBar } from '@/widgets/BackgroundStatusBar/BackgroundStatusBar';
import { PwaOnboardingBanner } from '@/widgets/PwaOnboardingBanner/PwaOnboardingBanner';
import { VoiceDock } from '@/widgets/VoiceDock/VoiceDock';
import { ConfirmEntryDialog } from '@/features/confirm-ai-entry/ui/ConfirmEntryDialog';
import { getNotificationPermission, subscribeToWebPush } from '@/shared/lib/notifications';

type Tab = 'today' | 'history' | 'notifications' | 'profile';

export function App() {
  const { token, profile, isHydrating, hydrate } = useSessionStore();
  const { pendingDraft, setSelectedDate, setPendingDraft, confirmDraft } = useDiaryStore();
  const unreadCount = useVoiceQueueStore((s) => s.notifications.filter((n) => !n.read).length);
  const [tab, setTab] = useState<Tab>('today');

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (token && getNotificationPermission() === 'granted') {
      void subscribeToWebPush();
    }
  }, [token]);

  // Silently refresh current day & flush any offline voice queue whenever user returns or regains network
  useEffect(() => {
    if (!token) return;
    const queue = useVoiceQueueStore.getState();
    void queue.syncOfflineCount();
    void queue.flushOfflineQueue();

    const onOnline = () => {
      void useVoiceQueueStore.getState().flushOfflineQueue();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void useDiaryStore.getState().fetchDay();
        void useVoiceQueueStore.getState().flushOfflineQueue();
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [token]);

  if (isHydrating) {
    return (
      <div className="min-h-screen bg-background text-foreground" aria-busy="true" aria-label="Загрузка приложения">
        <div className="border-b border-border pt-[env(safe-area-inset-top)]">
          <div className="mx-auto max-w-lg px-4 h-14 flex items-center justify-between">
            <div className="h-8 w-8 rounded-lg bg-secondary animate-pulse" />
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-10 w-11 rounded-md bg-secondary animate-pulse" />
              ))}
            </div>
          </div>
        </div>
        <div className="mx-auto max-w-lg px-4 pt-4 space-y-4">
          <div className="h-5 w-36 rounded bg-secondary animate-pulse" />
          <div className="h-16 rounded-lg border border-border bg-card animate-pulse" />
          <div className="h-44 rounded-lg border border-border bg-card animate-pulse" />
          <div className="h-24 rounded-lg border border-border bg-card animate-pulse" />
          <div className="h-20 rounded-lg border border-border bg-card animate-pulse" />
        </div>
      </div>
    );
  }

  if (!token) {
    return <AuthPage />;
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur-md pt-[env(safe-area-inset-top)]">
        <div className="mx-auto max-w-lg px-4 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            aria-label="На главную"
            onClick={() => setTab('today')}
            className="shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <img src="/icon-192.png" alt="CaloriCheck" className="h-8 w-8 rounded-lg object-cover border border-primary/25" />
          </button>

          <nav aria-label="Основная навигация" className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Дневник"
              aria-current={tab === 'today' ? 'page' : undefined}
              onClick={() => setTab('today')}
              className={`inline-flex h-10 w-11 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === 'today'
                  ? 'bg-secondary text-primary border border-primary/25'
                  : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
              }`}
            >
              <CalendarDays className="h-[18px] w-[18px]" />
            </button>
            <button
              type="button"
              aria-label="История"
              aria-current={tab === 'history' ? 'page' : undefined}
              onClick={() => setTab('history')}
              className={`inline-flex h-10 w-11 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === 'history'
                  ? 'bg-secondary text-primary border border-primary/25'
                  : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
              }`}
            >
              <History className="h-[18px] w-[18px]" />
            </button>
            <button
              type="button"
              aria-label={unreadCount > 0 ? `События (${unreadCount} новых)` : 'События'}
              aria-current={tab === 'notifications' ? 'page' : undefined}
              onClick={() => setTab('notifications')}
              className={`relative inline-flex h-10 w-11 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === 'notifications'
                  ? 'bg-secondary text-primary border border-primary/25'
                  : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
              }`}
            >
              <span className="relative">
                <Bell className="h-[18px] w-[18px]" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-primary ring-2 ring-background" />
                )}
              </span>
            </button>
            <button
              type="button"
              aria-label="Профиль"
              aria-current={tab === 'profile' ? 'page' : undefined}
              onClick={() => setTab('profile')}
              className={`inline-flex h-10 w-11 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === 'profile'
                  ? 'bg-secondary text-primary border border-primary/25'
                  : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
              }`}
            >
              <SlidersHorizontal className="h-[18px] w-[18px]" />
            </button>
          </nav>
        </div>
      </header>

      <BackgroundStatusBar onOpenNotifications={() => setTab('notifications')} />

      <main className="mx-auto max-w-lg px-4 pt-4">
        <PwaOnboardingBanner />
        {tab === 'today' && <DashboardPage />}
        {tab === 'history' && (
          <HistoryPage
            onSelectDay={(date) => {
              setSelectedDate(date);
              setTab('today');
            }}
          />
        )}
        {tab === 'notifications' && (
          <NotificationsPage
            onSelectDay={(date) => {
              setSelectedDate(date);
              setTab('today');
            }}
          />
        )}
        {tab === 'profile' && <ProfilePage />}
      </main>

      {/* Global Voice Orb — ALWAYS accessible on every screen */}
      <VoiceDock
        timezone={profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Kyiv'}
        weightKg={profile?.weight_kg ?? 75}
      />

      <ConfirmEntryDialog
        draft={pendingDraft}
        onCancel={() => setPendingDraft(null)}
        onConfirm={confirmDraft}
      />

      {/* Portrait-only lock overlay for mobile phones (including iOS PWA) */}
      <div
        role="alert"
        className="portrait-lock-overlay fixed inset-0 z-[100] flex-col items-center justify-center gap-3 bg-background px-6 text-center"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-primary/35 bg-primary/10 text-primary">
          <Smartphone className="h-6 w-6" />
        </div>
        <p className="text-sm font-semibold text-foreground">Поверни телефон вертикально</p>
        <p className="text-xs text-muted-foreground max-w-xs">
          CaloriCheck работает только в вертикальной ориентации.
        </p>
      </div>
    </div>
  );
}
