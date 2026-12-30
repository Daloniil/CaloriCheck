import { AlertCircle, BarChart3, CheckCircle2, CloudUpload, Sparkles, WifiOff } from 'lucide-react';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';
import { useDailyReportStore } from '@/entities/diary/model/reportStore';
import { useSmoothJobProgress } from '@/shared/lib/jobProgress';

interface BackgroundStatusBarProps {
  currentTab?: 'today' | 'history' | 'notifications' | 'profile';
  onOpenNotifications: () => void;
  onOpenHistory: () => void;
}

export function BackgroundStatusBar({
  currentTab,
  onOpenNotifications,
  onOpenHistory,
}: BackgroundStatusBarProps) {
  const { pendingCount, offlineCount, activeProgress, activeToast, dismissToast, flushOfflineQueue } =
    useVoiceQueueStore();
  const reportActiveJob = useDailyReportStore((s) => s.activeJob);
  const justFinishedReport = useDailyReportStore((s) => s.justFinishedReport);

  const voiceActive = pendingCount > 0 && Boolean(activeProgress);
  const voiceSmooth = useSmoothJobProgress(
    voiceActive,
    activeProgress?.progress,
    activeProgress?.nextCap,
    activeProgress?.startedAt,
    8,
  );

  const showReportPill = Boolean(reportActiveJob) && currentTab !== 'history';
  const reportSmooth = useSmoothJobProgress(
    showReportPill,
    reportActiveJob?.progress,
    reportActiveJob?.nextCap,
    reportActiveJob?.startedAt,
    18,
  );

  const showReportReadyToast = Boolean(justFinishedReport) && currentTab !== 'history';

  if (
    pendingCount === 0 &&
    offlineCount === 0 &&
    !activeToast &&
    !showReportPill &&
    !showReportReadyToast
  ) {
    return null;
  }

  const voiceStepTotal = activeProgress?.stepTotal ?? 4;
  const voiceStepCurrent = Math.min(voiceStepTotal, Math.max(1, activeProgress?.stepCurrent ?? 1));
  const reportStepTotal = reportActiveJob?.stepTotal ?? 4;
  const reportStepCurrent = Math.min(
    reportStepTotal,
    Math.max(1, reportActiveJob?.stepCurrent ?? 1),
  );

  return (
    <div className="fixed top-[calc(3.75rem+env(safe-area-inset-top))] inset-x-0 z-30 flex justify-center px-4 pointer-events-none">
      <div className="w-[82%] max-w-[320px] flex flex-col items-center gap-1.5">
        {pendingCount > 0 && (
          <div
            role="status"
            aria-live="polite"
            className="animate-pill-enter pointer-events-auto w-full rounded-xl border border-primary/35 bg-card/95 backdrop-blur-xl px-3.5 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.45)] space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
                <span className="text-[11px] font-semibold text-foreground truncate">
                  {activeProgress?.stageLabel ||
                    (pendingCount === 1 ? 'Обрабатываю запись…' : `В обработке (${pendingCount})…`)}
                </span>
              </div>
              <span className="font-mono text-[11px] font-semibold tabular-nums text-primary shrink-0">
                {voiceSmooth.shownPct}%
              </span>
            </div>

            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={voiceSmooth.shownPct}
              className="relative h-1.5 w-full overflow-hidden rounded-full bg-secondary"
            >
              <div
                className="relative h-full rounded-full bg-gradient-to-r from-primary via-emerald-300 to-info transition-[width] duration-300 ease-out overflow-hidden"
                style={{ width: `${voiceSmooth.shownPct}%` }}
              >
                <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/45 to-transparent animate-progress-shimmer" />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground tabular-nums">
              <div className="flex items-center gap-1.5">
                <span className="flex items-center gap-0.5" aria-hidden="true">
                  {Array.from({ length: voiceStepTotal }).map((_, i) => (
                    <span
                      key={i}
                      className={`h-1 rounded-full transition-all duration-300 ${
                        i + 1 < voiceStepCurrent
                          ? 'w-2.5 bg-primary'
                          : i + 1 === voiceStepCurrent
                            ? 'w-3.5 bg-primary/80'
                            : 'w-1.5 bg-secondary'
                      }`}
                    />
                  ))}
                </span>
                <span>
                  Шаг {voiceStepCurrent} из {voiceStepTotal}
                </span>
              </div>
              <span>{voiceSmooth.etaText}</span>
            </div>
          </div>
        )}

        {showReportPill && reportActiveJob && (
          <button
            type="button"
            onClick={onOpenHistory}
            role="status"
            aria-live="polite"
            className="animate-pill-enter pointer-events-auto w-full rounded-xl border border-info/40 bg-card/95 backdrop-blur-xl px-3.5 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.45)] space-y-2 text-left transition-transform active:scale-[0.98]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <BarChart3 className="h-3.5 w-3.5 shrink-0 text-info" />
                <span className="text-[11px] font-semibold text-foreground truncate">
                  {reportActiveJob.stageLabel || `AI-разбор за ${reportActiveJob.periodDays} дн.…`}
                </span>
              </div>
              <span className="font-mono text-[11px] font-semibold tabular-nums text-info shrink-0">
                {reportSmooth.shownPct}%
              </span>
            </div>

            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={reportSmooth.shownPct}
              className="relative h-1.5 w-full overflow-hidden rounded-full bg-secondary"
            >
              <div
                className="relative h-full rounded-full bg-gradient-to-r from-info to-primary transition-[width] duration-300 ease-out overflow-hidden"
                style={{ width: `${reportSmooth.shownPct}%` }}
              >
                <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/45 to-transparent animate-progress-shimmer" />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground tabular-nums">
              <span>
                Отчёт ({reportActiveJob.periodDays} дн.) · шаг {reportStepCurrent}/{reportStepTotal}
              </span>
              <span>{reportSmooth.etaText}</span>
            </div>
          </button>
        )}

        {showReportReadyToast && justFinishedReport && (
          <button
            type="button"
            onClick={onOpenHistory}
            role="status"
            aria-live="polite"
            className="animate-pill-enter pointer-events-auto w-full flex items-center gap-2 rounded-full border border-info/45 bg-card/95 backdrop-blur-md px-3 py-1.5 shadow-xl text-left transition-transform active:scale-95"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-info" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold text-foreground truncate leading-tight">
                AI-разбор за {justFinishedReport.period_days || 14} дн. готов
              </p>
              <p className="text-[10px] text-muted-foreground truncate leading-tight">
                Нажми, чтобы открыть итоги в Истории
              </p>
            </div>
          </button>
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
