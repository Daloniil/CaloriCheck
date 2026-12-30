import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  Crown,
  Lock,
  Sparkles,
  X,
} from 'lucide-react';
import { useSubscriptionStore } from '@/entities/subscription/model/store';
import { useDailyReportStore } from '@/entities/diary/model/reportStore';
import { todayISO } from '@/shared/lib/dates';
import { Button } from '@/shared/ui/button';
import { Badge } from '@/shared/ui/badge';
import { ReportProgressBanner } from './ReportProgressBanner';
import { ReportJournalList } from './ReportJournalList';
import { ReportReaderView } from './ReportReaderView';
import { formatReportDate, type DailyProReport, type ReportPeriod } from './types';

interface DailyProgressReportCardProps {
  timezone: string;
}

const JOURNAL_PAGE_SIZE = 6;

export function DailyProgressReportCard({ timezone }: DailyProgressReportCardProps) {
  const subscription = useSubscriptionStore((s) => s.subscription);
  const openPaywall = useSubscriptionStore((s) => s.openPaywall);
  const isPro = Boolean(subscription?.is_pro);

  const {
    todayReport,
    journal,
    usedToday,
    activeJob,
    justFinishedReport,
    error,
    loadStatusAndJournal,
    startReportGeneration,
    clearJustFinished,
  } = useDailyReportStore();

  const [periodDays, setPeriodDays] = useState<ReportPeriod>(14);
  const [modalMode, setModalMode] = useState<'closed' | 'reader' | 'journal'>('closed');
  const [viewingReport, setViewingReport] = useState<DailyProReport | null>(null);
  const [journalPage, setJournalPage] = useState(1);

  const today = todayISO();

  useEffect(() => {
    void loadStatusAndJournal(today);
  }, [isPro, today, loadStatusAndJournal]);

  // Auto-open the freshly generated report when the user is on the History tab
  useEffect(() => {
    if (justFinishedReport) {
      setViewingReport(justFinishedReport);
      setModalMode('reader');
      clearJustFinished();
    }
  }, [justFinishedReport, clearJustFinished]);

  // Lock body scroll & support Escape when modal is open
  useEffect(() => {
    if (modalMode === 'closed') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalMode('closed');
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [modalMode]);

  const handleGenerate = async () => {
    if (!isPro) {
      openPaywall();
      return;
    }
    if (usedToday && todayReport) {
      setViewingReport(todayReport);
      setModalMode('reader');
      return;
    }
    await startReportGeneration(timezone, periodDays);
  };

  const openReport = (rep: DailyProReport) => {
    setViewingReport(rep);
    setModalMode('reader');
  };

  const prevForViewing =
    viewingReport
      ? journal[journal.findIndex((r) => r.id === viewingReport.id) + 1] ?? null
      : null;

  const generating = Boolean(activeJob);

  return (
    <>
      <div
        className={`rounded-xl border p-3.5 space-y-3 ${
          isPro
            ? 'border-info/35 bg-gradient-to-br from-info/10 via-card to-primary/5'
            : 'border-border bg-card/85'
        }`}
      >
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                isPro ? 'bg-info/20 text-info' : 'bg-secondary text-muted-foreground'
              }`}
            >
              {isPro ? <BarChart3 className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-xs font-semibold text-foreground">
                  AI-разбор питания и прогресса
                </h2>
                <Badge variant={isPro ? 'default' : 'secondary'} className="text-[10px] px-1.5 py-0">
                  {isPro
                    ? generating
                      ? 'В процессе'
                      : usedToday
                        ? 'Готов (1/1)'
                        : 'Pro · 1 раз/день'
                    : 'Pro'}
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {isPro
                  ? generating
                    ? `Собираем полную аналитику за ${activeJob?.periodDays || periodDays} дней — статус сохраняется при перезаходе.`
                    : usedToday
                      ? 'Сегодняшний разбор готов и сохранён в журнале. Новый будет доступен завтра.'
                      : 'Выбери период — AI разберёт калории, белок, будни vs выходные и динамику.'
                  : 'Полный AI-разбор рациона за 7, 14 или 30 дней с журналом прогресса (1 раз в день).'}
              </p>
            </div>
          </div>

          {journal.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setJournalPage(1);
                setModalMode('journal');
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background/80 px-2.5 text-[11px] font-medium text-foreground hover:border-info/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <BookOpen className="h-3.5 w-3.5 text-info" />
              <span>Журнал</span>
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                ({journal.length})
              </span>
            </button>
          )}
        </div>

        {/* Live Persistent Progress Loader when generating */}
        {generating && activeJob ? (
          <ReportProgressBanner job={activeJob} />
        ) : (
          <>
            {/* Period Picker (7 / 14 / 30 days) when user can generate today */}
            {isPro && !usedToday && (
              <div
                role="radiogroup"
                aria-label="Период разбора"
                className="grid grid-cols-3 gap-1.5 rounded-lg border border-border/80 bg-background/70 p-1"
              >
                {(
                  [
                    { days: 7 as const, label: '7 дней' },
                    { days: 14 as const, label: '14 дней' },
                    { days: 30 as const, label: '30 дней' },
                  ]
                ).map((opt) => (
                  <button
                    key={opt.days}
                    type="button"
                    role="radio"
                    aria-checked={periodDays === opt.days}
                    onClick={() => setPeriodDays(opt.days)}
                    className={`rounded-md py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      periodDays === opt.days
                        ? 'bg-info/20 text-info border border-info/40'
                        : 'text-muted-foreground hover:text-foreground border border-transparent'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}

            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}

            <Button
              type="button"
              size="sm"
              variant={isPro ? (usedToday ? 'secondary' : 'default') : 'secondary'}
              className={
                isPro && !usedToday
                  ? 'w-full bg-gradient-to-r from-info to-primary text-slate-950 font-semibold hover:opacity-95'
                  : 'w-full'
              }
              onClick={() => void handleGenerate()}
            >
              {!isPro ? (
                <>
                  <Crown className="h-3.5 w-3.5 text-info" />
                  Открыть с подпиской Pro
                </>
              ) : usedToday ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
                  Открыть сегодняшний разбор ({todayReport?.period_days || 14} дн.)
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  Сделать разбор за {periodDays} дней
                </>
              )}
            </Button>
          </>
        )}
      </div>

      {/* Report Journal & Reader Modal rendered via Portal in document.body */}
      {modalMode !== 'closed' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={
              modalMode === 'journal' ? 'Журнал разборов питания' : 'Итоги разбора питания'
            }
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
            <div
              className="fixed inset-0 bg-black/75 backdrop-blur-sm"
              onClick={() => setModalMode('closed')}
              aria-hidden="true"
            />
            <div className="relative z-10 w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border border-border bg-card shadow-2xl flex flex-col max-h-[90vh] animate-day-enter">
              {/* Modal Header */}
              <div className="px-4 py-3.5 border-b border-border flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {modalMode === 'reader' && journal.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setModalMode('journal')}
                      aria-label="К журналу разборов"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-sm font-bold text-foreground truncate">
                        {modalMode === 'journal'
                          ? 'Журнал разборов'
                          : `Итоги за ${viewingReport?.period_days || 14} дн.`}
                      </h3>
                      {modalMode === 'reader' && viewingReport && (
                        <Badge variant="secondary" className="text-[10px] font-mono">
                          {viewingReport.period_days || 14} дн.
                        </Badge>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {modalMode === 'journal'
                        ? 'История AI-анализов рациона и динамика прогресса'
                        : viewingReport
                          ? formatReportDate(viewingReport.report_date)
                          : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setModalMode('closed')}
                  aria-label="Закрыть"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Body */}
              {modalMode === 'journal' ? (
                <ReportJournalList
                  journal={journal}
                  page={journalPage}
                  pageSize={JOURNAL_PAGE_SIZE}
                  onPageChange={setJournalPage}
                  onOpenReport={openReport}
                />
              ) : viewingReport ? (
                <ReportReaderView report={viewingReport} previousReport={prevForViewing} />
              ) : null}

              {/* Footer */}
              <div className="px-4 py-3 border-t border-border pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center gap-2">
                {modalMode === 'reader' && journal.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setModalMode('journal')}
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    Все разборы ({journal.length})
                  </Button>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="flex-1"
                  onClick={() => setModalMode('closed')}
                >
                  Закрыть
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
