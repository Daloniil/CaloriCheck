import { useEffect, useState } from 'react';
import { CalendarDays, History, SlidersHorizontal, Smartphone } from 'lucide-react';
import { useSessionStore } from '@/entities/session/model/store';
import { useDiaryStore } from '@/entities/diary/model/store';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';
import { useSubscriptionStore } from '@/entities/subscription/model/store';
import { useCoachStore } from '@/entities/coach/model/store';
import { AuthPage } from '@/pages/AuthPage/AuthPage';
import { DashboardPage } from '@/pages/DashboardPage/DashboardPage';
import { HistoryPage } from '@/pages/HistoryPage/HistoryPage';
import { NotificationsPage } from '@/pages/NotificationsPage/NotificationsPage';
import { ProfilePage } from '@/pages/ProfilePage/ProfilePage';
import { BackgroundStatusBar } from '@/widgets/BackgroundStatusBar/BackgroundStatusBar';
import { CoachUpsellBanner } from '@/widgets/CoachUpsellBanner/CoachUpsellBanner';
import { PwaOnboardingBanner } from '@/widgets/PwaOnboardingBanner/PwaOnboardingBanner';
import { SubscriptionModal } from '@/widgets/SubscriptionModal/SubscriptionModal';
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

  useEffect(() => {
    if (!token) return;
    void useSubscriptionStore.getState().fetchSubscription();
    void useCoachStore.getState().fetchConversations();
    const params = new URLSearchParams(window.location.search);
    if (params.get('subscription') === '1') {
      useSubscriptionStore.getState().openPaywall();
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [token]);

  // Silently refresh current day, resume active AI jobs & flush any offline voice queue
  useEffect(() => {
    if (!token) return;
    const queue = useVoiceQueueStore.getState();
    void queue.syncOfflineCount();
    void queue.flushOfflineQueue();
    void queue.resumeActiveJobs();

    const onOnline = () => {
      void useVoiceQueueStore.getState().flushOfflineQueue();
      void useVoiceQueueStore.getState().resumeActiveJobs();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void useDiaryStore.getState().fetchDay();
        void useVoiceQueueStore.getState().flushOfflineQueue();
        void useVoiceQueueStore.getState().resumeActiveJobs();
        void useSubscriptionStore.getState().fetchSubscription();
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

          <nav
            aria-label="Навигация по страницам"
            className="flex items-center gap-1 rounded-lg border border-border/80 bg-card/80 p-1"
          >
            <button
              type="button"
              aria-current={tab === 'today' ? 'page' : undefined}
              onClick={() => setTab('today')}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === 'today'
                  ? 'bg-secondary text-primary border border-primary/25'
                  : 'text-muted-foreground hover:text-foreground border border-transparent'
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5 shrink-0" />
              <span>Дневник</span>
            </button>
            <button
              type="button"
              aria-current={tab === 'history' ? 'page' : undefined}
              onClick={() => setTab('history')}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === 'history'
                  ? 'bg-secondary text-primary border border-primary/25'
                  : 'text-muted-foreground hover:text-foreground border border-transparent'
              }`}
            >
              <History className="h-3.5 w-3.5 shrink-0" />
              <span>История</span>
            </button>
            <button
              type="button"
              aria-current={tab === 'profile' || tab === 'notifications' ? 'page' : undefined}
              onClick={() => setTab('profile')}
              className={`relative inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === 'profile' || tab === 'notifications'
                  ? 'bg-secondary text-primary border border-primary/25'
                  : 'text-muted-foreground hover:text-foreground border border-transparent'
              }`}
            >
              <span className="relative">
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 h-1.5 w-1.5 rounded-full bg-primary ring-2 ring-card" />
                )}
              </span>
              <span>Профиль</span>
            </button>
          </nav>
        </div>
      </header>

      <BackgroundStatusBar
        currentTab={tab}
        onOpenNotifications={() => setTab('notifications')}
        onOpenHistory={() => setTab('history')}
      />

      <main className="mx-auto max-w-lg px-4 pt-4">
        <PwaOnboardingBanner />
        <CoachUpsellBanner />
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
            onBack={() => setTab('profile')}
            onSelectDay={(date) => {
              setSelectedDate(date);
              setTab('today');
            }}
          />
        )}
        {tab === 'profile' && (
          <ProfilePage onOpenNotifications={() => setTab('notifications')} />
        )}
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

      <SubscriptionModal />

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
