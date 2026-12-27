import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, CloudUpload, WifiOff } from 'lucide-react';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';

interface BackgroundStatusBarProps {
  onOpenNotifications: () => void;
}

function formatEta(elapsedSec: number, displayPct: number): string {
  if (displayPct >= 92) return 'Почти готово…';
  if (elapsedSec < 3 || displayPct < 12) return 'Оцениваю время…';
  const estTotal = elapsedSec / (displayPct / 100);
  const remaining = Math.max(3, Math.min(180, Math.round(estTotal - elapsedSec)));
  if (remaining < 60) return `~${remaining} сек`;
  const m = Math.floor(remaining / 60);
  const s = remaining % 60;
  return `~${m} мин ${s > 0 ? `${s} с` : ''}`.trim();
}

export function BackgroundStatusBar({ onOpenNotifications }: BackgroundStatusBarProps) {
  const { pendingCount, offlineCount, activeProgress, activeToast, dismissToast, flushOfflineQueue } =
    useVoiceQueueStore();
  const [visualPct, setVisualPct] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Smoothly interpolate visual progress within [serverProgress, nextCap] so the bar feels alive
  useEffect(() => {
    if (!activeProgress || pendingCount === 0) {
      setVisualPct(0);
      return;
    }
    setVisualPct((prev) => Math.max(prev, activeProgress.progress));
  }, [activeProgress, pendingCount]);

  useEffect(() => {
    if (!activeProgress || pendingCount === 0) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
      setVisualPct((prev) => {
        const floor = activeProgress.progress;
        const cap = Math.max(floor, activeProgress.nextCap);
        const base = Math.max(prev, floor);
        if (base >= cap) return base;
        // Gently creep toward cap without ever overshooting the next real backend milestone
        const step = Math.max(0.35, (cap - base) * 0.08);
        return Math.min(cap, base + step);
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeProgress, pendingCount]);

  if (pendingCount === 0 && offlineCount === 0 && !activeToast) return null;

  const shownPct = Math.min(99, Math.max(1, Math.round(visualPct || activeProgress?.progress || 5)));
  const elapsedSec = activeProgress ? Math.max(0, Math.round((nowMs - activeProgress.startedAt) / 1000)) : 0;
  const etaText = activeProgress ? formatEta(elapsedSec, shownPct) : '';

  return (
    <div className="fixed top-[calc(3.75rem+env(safe-area-inset-top))] inset-x-0 z-30 flex justify-center px-4 pointer-events-none">
      <div className="w-[78%] max-w-[300px] flex flex-col items-center gap-1.5">
        {pendingCount > 0 && (
          <div
            role="status"
            aria-live="polite"
            className="animate-pill-enter pointer-events-auto w-full rounded-2xl border border-primary/35 bg-card/95 backdrop-blur-xl px-3.5 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.45)] space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
                <span className="text-[11px] font-semibold text-foreground truncate">
                  {activeProgress?.stageLabel || (pendingCount === 1 ? 'Обрабатываю…' : `В обработке (${pendingCount})…`)}
                </span>
              </div>
              <span className="font-mono text-[11px] font-semibold tabular-nums text-primary shrink-0">
                {shownPct}%
              </span>
            </div>

            {/* Smooth gradient progress bar with subtle moving sheen */}
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={shownPct}
              className="relative h-1.5 w-full overflow-hidden rounded-full bg-secondary"
            >
              <div
                className="relative h-full rounded-full bg-gradient-to-r from-primary via-emerald-300 to-info transition-[width] duration-700 ease-out overflow-hidden"
                style={{ width: `${shownPct}%` }}
              >
                <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/45 to-transparent animate-progress-shimmer" />
              </div>
            </div>

            <div className="flex items-center justify-between text-[10px] text-muted-foreground tabular-nums">
              <span>
                Шаг {activeProgress?.stepCurrent ?? 1} из {activeProgress?.stepTotal ?? 6}
              </span>
              <span>{etaText}</span>
            </div>
          </div>
        )}

        {pendingCount === 0 && offlineCount > 0 && (
          <button
            type="button"
            onClick={() => void flushOfflineQueue()}
            role="status"
            aria-live="polite"
            className="animate-pill-enter pointer-events-auto w-full flex items-center justify-between gap-2 rounded-full border border-warning/45 bg-card/95 backdrop-blur-xl px-3.5 py-2 shadow-xl text-left transition-transform active:scale-95"
          >
            <div className="flex items-center gap-2 min-w-0">
              {typeof navigator !== 'undefined' && navigator.onLine ? (
                <CloudUpload className="h-3.5 w-3.5 shrink-0 text-primary" />
              ) : (
                <WifiOff className="h-3.5 w-3.5 shrink-0 text-warning" />
              )}
              <span className="text-[11px] font-medium text-foreground truncate">
                В офлайн-очереди: {offlineCount}
              </span>
            </div>
            <span className="text-[10px] text-muted-foreground shrink-0">
              {typeof navigator !== 'undefined' && navigator.onLine ? 'Отправить' : 'Ждём сеть'}
            </span>
          </button>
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
            className={`animate-pill-enter pointer-events-auto w-full flex items-center gap-2 rounded-full border backdrop-blur-md px-3 py-1.5 shadow-xl text-left transition-transform active:scale-95 ${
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
