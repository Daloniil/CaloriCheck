import { Check, Loader2 } from 'lucide-react';
import { formatElapsed, useSmoothJobProgress } from '@/shared/lib/jobProgress';
import type { ActiveReportJob } from './types';

interface ReportProgressBannerProps {
  job: ActiveReportJob;
}

const REPORT_STEPS = [
  { step: 1, label: 'История' },
  { step: 2, label: 'Метрики' },
  { step: 3, label: 'AI-анализ' },
  { step: 4, label: 'Журнал' },
];

export function ReportProgressBanner({ job }: ReportProgressBannerProps) {
  const { shownPct, elapsedSec, etaText } = useSmoothJobProgress(
    true,
    job.progress,
    job.nextCap,
    job.startedAt,
    18,
  );

  const stepCurrent = Math.min(4, Math.max(1, job.stepCurrent || 1));

  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-lg border border-info/35 bg-background/85 p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-info" />
          <span className="text-xs font-semibold text-foreground truncate">
            {job.stageLabel || `Анализирую данные за ${job.periodDays} дн.…`}
          </span>
        </div>
        <span className="font-mono text-xs font-bold tabular-nums text-info shrink-0">
          {shownPct}%
        </span>
      </div>

      {/* Smooth animated progress bar */}
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={shownPct}
        aria-label="Прогресс формирования AI-разбора"
        className="relative h-2 w-full overflow-hidden rounded-full bg-secondary"
      >
        <div
          className="relative h-full rounded-full bg-gradient-to-r from-info via-sky-300 to-primary transition-[width] duration-300 ease-out overflow-hidden"
          style={{ width: `${shownPct}%` }}
        >
          <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent animate-progress-shimmer" />
        </div>
      </div>

      {/* 4-step milestone strip */}
      <div className="grid grid-cols-4 gap-1">
        {REPORT_STEPS.map((item) => {
          const isDone = item.step < stepCurrent;
          const isActive = item.step === stepCurrent;
          return (
            <div
              key={item.step}
              className={`flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium transition-colors ${
                isDone
                  ? 'bg-primary/15 text-primary'
                  : isActive
                    ? 'bg-info/15 text-info border border-info/30'
                    : 'bg-secondary/60 text-muted-foreground'
              }`}
            >
              {isDone && <Check className="h-2.5 w-2.5 shrink-0" />}
              <span className="truncate">{item.label}</span>
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground tabular-nums pt-0.5">
        <span>Можно свернуть — анализ продолжится в фоне</span>
        <span className="shrink-0 font-mono">
          {formatElapsed(elapsedSec)} · {etaText}
        </span>
      </div>
    </div>
  );
}
