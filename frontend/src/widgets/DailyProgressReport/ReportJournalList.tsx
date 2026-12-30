import {
  ArrowDownRight,
  ArrowUpRight,
  BookOpen,
  Calendar,
  ChevronRight,
  Dumbbell,
  Flame,
} from 'lucide-react';
import { todayISO } from '@/shared/lib/dates';
import { Badge } from '@/shared/ui/badge';
import { Pagination } from '@/shared/ui/pagination';
import { extractVerdictBadge, extractVerdictExcerpt } from './parseReportContent';
import {
  formatReportDate,
  getAvgKcal,
  getAvgProtein,
  getLoggedDays,
  type DailyProReport,
} from './types';

interface ReportJournalListProps {
  journal: DailyProReport[];
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onOpenReport: (report: DailyProReport) => void;
}

export function ReportJournalList({
  journal,
  page,
  pageSize,
  onPageChange,
  onOpenReport,
}: ReportJournalListProps) {
  const today = todayISO();
  const paged = journal.slice((page - 1) * pageSize, page * pageSize);

  if (journal.length === 0) {
    return (
      <div role="status" className="flex-1 flex flex-col items-center justify-center px-6 py-12 text-center space-y-2.5">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-secondary/70 text-muted-foreground">
          <BookOpen className="h-5 w-5" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-semibold text-foreground">Журнал пока пуст</p>
          <p className="text-xs text-muted-foreground max-w-[260px] leading-relaxed">
            Сформируй первый AI-разбор за 7, 14 или 30 дней — он сохранится здесь с полной аналитикой и динамикой.
          </p>
        </div>
      </div>
    );
  }

  const latest = journal[0];
  const latestStreak = latest?.metrics?.current_streak_days ?? 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-3">
      {/* Compact Journal Overview Header */}
      <div className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/60 px-3 py-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Calendar className="h-3.5 w-3.5 text-info shrink-0" />
          <span>
            Отчётов в журнале: <strong className="text-foreground tabular-nums">{journal.length}</strong>
          </span>
        </span>
        {latestStreak >= 2 ? (
          <span className="inline-flex items-center gap-1 font-mono text-primary tabular-nums">
            <Flame className="h-3 w-3" />
            Серия {latestStreak} дн.
          </span>
        ) : (
          <span className="text-[10px] text-muted-foreground">AI-Коуч видит журнал</span>
        )}
      </div>

      {/* Report Cards */}
      <ul role="list" className="space-y-2.5">
        {paged.map((rep, idx) => {
          const globalIdx = (page - 1) * pageSize + idx;
          const prev = journal[globalIdx + 1];
          const avgK = getAvgKcal(rep.metrics);
          const avgP = getAvgProtein(rep.metrics);
          const prevK = prev ? getAvgKcal(prev.metrics) : 0;
          const prevP = prev ? getAvgProtein(prev.metrics) : 0;
          const deltaK = prev && prevK ? avgK - prevK : 0;
          const deltaP = prev && prevP ? avgP - prevP : 0;
          const logged = getLoggedDays(rep.metrics);
          const pDays = rep.period_days || rep.metrics?.period_days || 14;
          const consistencyPct =
            rep.metrics?.consistency_pct ?? Math.min(100, Math.round((logged / Math.max(1, pDays)) * 100));
          const workoutDays = rep.metrics?.workout_days ?? 0;
          const isTodayReport = rep.report_date === today;
          const excerpt = extractVerdictExcerpt(rep.content, 118);
          const verdictBadge = extractVerdictBadge(rep.content);

          return (
            <li key={rep.id}>
              <button
                type="button"
                onClick={() => onOpenReport(rep)}
                className={`group w-full rounded-xl border p-3.5 text-left transition-all duration-150 space-y-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isTodayReport
                    ? 'border-info/35 bg-info/[0.04] hover:border-info/55'
                    : 'border-border bg-background/70 hover:border-info/40 hover:bg-background'
                }`}
              >
                {/* Header Row */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs font-semibold text-foreground truncate">
                      {formatReportDate(rep.report_date)}
                    </span>
                    {isTodayReport && (
                      <Badge variant="default" className="text-[9px] px-1.5 py-0">
                        Сегодня
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Badge variant="secondary" className="text-[10px] font-mono tabular-nums">
                      {pDays} дн.
                    </Badge>
                    <ChevronRight className="h-4 w-4 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                  </div>
                </div>

                {/* Short Cleaned Verdict Preview */}
                {(verdictBadge || excerpt) && (
                  <div className="space-y-1">
                    {verdictBadge && (
                      <span
                        className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          verdictBadge.tone === 'positive'
                            ? 'bg-primary/15 text-primary'
                            : verdictBadge.tone === 'attention'
                              ? 'bg-warning/15 text-warning'
                              : 'bg-info/15 text-info'
                        }`}
                      >
                        {verdictBadge.badge}
                      </span>
                    )}
                    {excerpt && (
                      <p className="text-[11px] text-muted-foreground leading-relaxed line-clamp-2">
                        {excerpt}
                      </p>
                    )}
                  </div>
                )}

                {/* Key Metrics Strip */}
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-border/60 tabular-nums">
                  <div>
                    <span className="text-[10px] text-muted-foreground block">Ср. калории</span>
                    <div className="flex items-baseline gap-1 mt-0.5">
                      <span className="font-mono text-xs font-semibold text-foreground">
                        {avgK || '—'}
                      </span>
                      {deltaK !== 0 && (
                        <span
                          className={`inline-flex items-center font-mono text-[10px] ${
                            deltaK > 0 ? 'text-warning' : 'text-primary'
                          }`}
                        >
                          {deltaK > 0 ? <ArrowUpRight className="h-2.5 w-2.5" /> : <ArrowDownRight className="h-2.5 w-2.5" />}
                          {Math.abs(deltaK)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <span className="text-[10px] text-muted-foreground block">Ср. белок</span>
                    <div className="flex items-baseline gap-1 mt-0.5">
                      <span className="font-mono text-xs font-semibold text-info">
                        {avgP ? `${avgP} г` : '—'}
                      </span>
                      {deltaP !== 0 && (
                        <span
                          className={`inline-flex items-center font-mono text-[10px] ${
                            deltaP > 0 ? 'text-primary' : 'text-warning'
                          }`}
                        >
                          {deltaP > 0 ? <ArrowUpRight className="h-2.5 w-2.5" /> : <ArrowDownRight className="h-2.5 w-2.5" />}
                          {Math.abs(deltaP)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                      <span>Дней</span>
                      <span className="font-mono text-foreground font-semibold">
                        {logged}/{pDays}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full rounded-full bg-secondary overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: `${Math.max(4, consistencyPct)}%` }}
                      />
                    </div>
                  </div>
                </div>

                {workoutDays > 0 && (
                  <div className="flex items-center gap-1.5 text-[10px] text-warning tabular-nums">
                    <Dumbbell className="h-3 w-3 shrink-0" />
                    <span>
                      Тренировок: {workoutDays} дн.
                      {rep.metrics?.total_burned_kcal
                        ? ` · −${Math.round(rep.metrics.total_burned_kcal)} ккал`
                        : ''}
                    </span>
                  </div>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <Pagination
        page={page}
        totalItems={journal.length}
        pageSize={pageSize}
        onPageChange={onPageChange}
        compact
      />
    </div>
  );
}
