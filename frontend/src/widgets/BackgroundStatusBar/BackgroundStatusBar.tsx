import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';

interface BackgroundStatusBarProps {
  onOpenNotifications: () => void;
}

export function BackgroundStatusBar({ onOpenNotifications }: BackgroundStatusBarProps) {
  const { pendingCount, activeToast, dismissToast } = useVoiceQueueStore();

  if (pendingCount === 0 && !activeToast) return null;

  return (
    <div className="fixed top-[calc(3.75rem+env(safe-area-inset-top))] inset-x-0 z-30 flex justify-center px-4 pointer-events-none">
      <div className="w-[62%] max-w-[260px] flex flex-col items-center gap-1.5">
        {pendingCount > 0 && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto w-full flex items-center justify-center gap-2 rounded-full border border-primary/35 bg-card/95 backdrop-blur-md px-3.5 py-1.5 shadow-xl"
          >
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
            </span>
            <span className="text-[11px] font-medium text-foreground truncate">
              {pendingCount === 1 ? 'Добавляем запись…' : `В обработке (${pendingCount})…`}
            </span>
          </div>
        )}

        {activeToast && (
          <button
            type="button"
            onClick={() => {
              dismissToast();
              onOpenNotifications();
            }}
            role="status"
            aria-live="polite"
            className={`pointer-events-auto w-full flex items-center gap-2 rounded-full border backdrop-blur-md px-3 py-1.5 shadow-xl text-left transition-transform active:scale-95 ${
              activeToast.kind === 'done'
                ? 'border-primary/40 bg-card/95'
                : activeToast.kind === 'clarify'
                  ? 'border-warning/45 bg-card/95'
                  : 'border-destructive/45 bg-card/95'
            }`}
          >
            {activeToast.kind === 'done' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
            ) : (
              <AlertCircle
                className={`h-3.5 w-3.5 shrink-0 ${
                  activeToast.kind === 'clarify' ? 'text-warning' : 'text-destructive'
                }`}
              />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold text-foreground truncate leading-tight">
                {activeToast.title}
              </p>
              <p className="text-[10px] text-muted-foreground truncate leading-tight">
                {activeToast.detail}
              </p>
            </div>
          </button>
        )}
      </div>
    </div>
  );
}
