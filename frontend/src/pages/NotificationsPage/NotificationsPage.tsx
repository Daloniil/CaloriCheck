import { useEffect, useState } from 'react';
import { AlertCircle, ArrowUpRight, Bell, CheckCircle2, ChevronLeft, Trash2 } from 'lucide-react';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';
import { useDiaryStore } from '@/entities/diary/model/store';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { Pagination } from '@/shared/ui/pagination';

interface NotificationsPageProps {
  onSelectDay: (date: string) => void;
  onBack?: () => void;
}

function formatTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

export function NotificationsPage({ onSelectDay, onBack }: NotificationsPageProps) {
  const { notifications, markAllRead, clearNotifications } = useVoiceQueueStore();
  const setPendingDraft = useDiaryStore((s) => s.setPendingDraft);
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 10;
  const totalPages = Math.max(1, Math.ceil(notifications.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedNotifications = notifications.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );

  useEffect(() => {
    markAllRead();
  }, [markAllRead]);

  return (
    <div className="space-y-4 pb-[calc(7.5rem+env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Назад в профиль"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:text-foreground transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
          <h1 className="text-base font-semibold text-foreground">Уведомления</h1>
        </div>
        {notifications.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={clearNotifications}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Очистить
          </Button>
        )}
      </div>

      {notifications.length === 0 ? (
        <Card role="status" className="p-8 text-center space-y-2.5">
          <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-secondary text-muted-foreground">
            <Bell className="h-4 w-4" />
          </div>
          <p className="text-sm font-medium text-foreground">Уведомлений пока нет</p>
          <p className="text-xs text-muted-foreground">
            Сюда будут попадать статусы добавленных голосом записей и уточнения от ИИ.
          </p>
        </Card>
      ) : (
        <>
        <ul role="list" className="space-y-2.5">
          {pagedNotifications.map((item) => (
            <li key={item.id}>
              <Card className="p-3.5 space-y-2">
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-2.5 min-w-0">
                    {item.kind === 'done' ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-primary mt-0.5" />
                    ) : (
                      <AlertCircle
                        className={`h-4 w-4 shrink-0 mt-0.5 ${
                          item.kind === 'clarify' ? 'text-warning' : 'text-destructive'
                        }`}
                      />
                    )}
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-semibold text-foreground">{item.title}</p>
                      <p className="text-xs text-muted-foreground leading-relaxed">{item.detail}</p>
                    </div>
                  </div>
                  <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                    {formatTime(item.createdAt)}
                  </span>
                </div>

                {(item.entryDate || item.draft) && (
                  <div className="flex items-center justify-end gap-2 pt-1 border-t border-border/60">
                    {item.draft && item.kind === 'clarify' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setPendingDraft(item.draft!)}
                      >
                        Уточнить
                      </Button>
                    )}
                    {item.entryDate && item.kind === 'done' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-primary hover:text-primary"
                        onClick={() => onSelectDay(item.entryDate!)}
                      >
                        Открыть день
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                )}
              </Card>
            </li>
          ))}
        </ul>
        <Pagination
          page={safePage}
          totalItems={notifications.length}
          pageSize={PAGE_SIZE}
          onPageChange={setPage}
        />
        </>
      )}
    </div>
  );
}
