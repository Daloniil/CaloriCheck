import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Flame,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { enumerateMonths, useDiaryStore, type HistoryDay } from '@/entities/diary/model/store';
import { useSessionStore } from '@/entities/session/model/store';
import { formatHumanDate, shiftISO, todayISO } from '@/shared/lib/dates';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { Pagination } from '@/shared/ui/pagination';
import { DailyProgressReportCard } from '@/widgets/DailyProgressReport/DailyProgressReportCard';

interface HistoryPageProps {
  onSelectDay: (date: string) => void;
}

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTHS_COUNT = 12;

function formatShortISO(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' }).format(new Date(y, m - 1, d));
}

function daysBetweenInclusive(from: string, to: string): number {
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.max(1, Math.round(Math.abs(t2 - t1) / 86400000) + 1);
}

function buildMonthGrid(year: number, month: number) {
  const firstDay = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const offset = (firstDay.getDay() + 6) % 7;

  const cells: Array<{ iso: string; dayNum: number } | null> = [];
  for (let i = 0; i < offset; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    cells.push({ iso, dayNum: day });
  }
  const rawTitle = new Intl.DateTimeFormat('ru-RU', {
    month: 'long',
    year: 'numeric',
  }).format(firstDay);
  const title = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1);
  return {
    key: `${year}-${String(month + 1).padStart(2, '0')}`,
    title,
    cells,
  };
}

export function HistoryPage({ onSelectDay }: HistoryPageProps) {
  const historyByDate = useDiaryStore((s) => s.historyByDate);
  const loadingMonths = useDiaryStore((s) => s.loadingMonths);
  const rangeError = useDiaryStore((s) => s.rangeError);
  const ensureMonthLoaded = useDiaryStore((s) => s.ensureMonthLoaded);
  const ensureRangeLoaded = useDiaryStore((s) => s.ensureRangeLoaded);
  const profile = useSessionStore((s) => s.profile);
  const tdee = profile?.tdee ?? 2400;
  const today = todayISO();

  const [startDate, setStartDate] = useState<string>(() => shiftISO(today, -6));
  const [endDate, setEndDate] = useState<string | null>(today);
  const [daysPage, setDaysPage] = useState(1);
  const monthsScrollerRef = useRef<HTMLDivElement | null>(null);
  const scrollInitDoneRef = useRef(false);
  const scrollDebounceRef = useRef<number | null>(null);

  const rangeFrom = endDate ? (startDate <= endDate ? startDate : endDate) : startDate;
  const rangeTo = endDate ? (startDate <= endDate ? endDate : startDate) : startDate;
  const isSelectingSecond = endDate === null;
  const isSingleDay = rangeFrom === rangeTo;
  const spanDays = daysBetweenInclusive(rangeFrom, rangeTo);

  // Build 12 months ending at the current month (oldest -> newest)
  const months = useMemo(() => {
    const now = new Date();
    const list = [];
    for (let offset = -(MONTHS_COUNT - 1); offset <= 0; offset++) {
      const dt = new Date(now.getFullYear(), now.getMonth() + offset, 1);
      list.push(buildMonthGrid(dt.getFullYear(), dt.getMonth()));
    }
    return list;
  }, []);

  const [visibleMonthKey, setVisibleMonthKey] = useState<string>(
    () => months[months.length - 1].key,
  );

  // Start scrolled to the latest (current) month on mount without firing intermediate scroll loads
  useLayoutEffect(() => {
    const scroller = monthsScrollerRef.current;
    if (scroller) {
      scroller.scrollTo({ left: scroller.scrollWidth, behavior: 'instant' });
    }
    const raf = requestAnimationFrame(() => {
      scrollInitDoneRef.current = true;
    });
    return () => {
      cancelAnimationFrame(raf);
      if (scrollDebounceRef.current !== null) {
        window.clearTimeout(scrollDebounceRef.current);
      }
    };
  }, []);

  // Lazy-load ONLY missing months for the selected range first (coalesces adjacent months)
  useEffect(() => {
    void ensureRangeLoaded(rangeFrom, rangeTo);
  }, [ensureRangeLoaded, rangeFrom, rangeTo]);

  // Lazy-load ONLY the currently visible month (deduplicated with range load above)
  useEffect(() => {
    void ensureMonthLoaded(visibleMonthKey);
  }, [ensureMonthLoaded, visibleMonthKey]);

  const handleMonthsScroll = useCallback(() => {
    if (!scrollInitDoneRef.current) return;
    if (scrollDebounceRef.current !== null) {
      window.clearTimeout(scrollDebounceRef.current);
    }
    scrollDebounceRef.current = window.setTimeout(() => {
      const scroller = monthsScrollerRef.current;
      if (!scroller || scroller.clientWidth <= 0) return;
      const rawIdx = Math.round(scroller.scrollLeft / scroller.clientWidth);
      const clampedIdx = Math.max(0, Math.min(months.length - 1, rawIdx));
      const key = months[clampedIdx]?.key;
      if (key) {
        setVisibleMonthKey((prev) => (prev === key ? prev : key));
      }
    }, 160);
  }, [months]);

  const rangeMonths = useMemo(() => enumerateMonths(rangeFrom, rangeTo), [rangeFrom, rangeTo]);
  const isRangeLoading = rangeMonths.some((m) => Boolean(loadingMonths[m]));

  const rangeHistory = useMemo<HistoryDay[]>(() => {
    const list: HistoryDay[] = [];
    for (const item of Object.values(historyByDate)) {
      if (item.date >= rangeFrom && item.date <= rangeTo) {
        list.push(item);
      }
    }
    return list;
  }, [historyByDate, rangeFrom, rangeTo]);

  const handleDayClick = (iso: string) => {
    if (endDate !== null) {
      setStartDate(iso);
      setEndDate(null);
    } else {
      setEndDate(iso);
    }
  };

  const applyPreset = (days: number) => {
    setStartDate(shiftISO(today, -(days - 1)));
    setEndDate(today);
    const scroller = monthsScrollerRef.current;
    if (scroller) {
      scroller.scrollTo({ left: scroller.scrollWidth, behavior: 'smooth' });
    }
  };

  const stats = useMemo(() => {
    const active = rangeHistory.filter((d) => d.eaten_kcal > 0 || d.burned_kcal > 0);
    const count = active.length;
    const totalEaten = active.reduce((s, d) => s + d.eaten_kcal, 0);
    const totalBurned = active.reduce((s, d) => s + d.burned_kcal, 0);
    const totalDeficit = active.reduce((s, d) => s + (tdee + d.burned_kcal - d.eaten_kcal), 0);
    const deficitDays = active.filter((d) => tdee + d.burned_kcal - d.eaten_kcal >= 0).length;
    const avgEaten = count > 0 ? Math.round(totalEaten / count) : 0;
    const avgProtein = count > 0 ? Math.round(active.reduce((s, d) => s + d.protein_g, 0) / count) : 0;
    const avgFat = count > 0 ? Math.round(active.reduce((s, d) => s + d.fat_g, 0) / count) : 0;
    const avgCarbs = count > 0 ? Math.round(active.reduce((s, d) => s + d.carbs_g, 0) / count) : 0;
    const totalMacroG = Math.max(1, avgProtein + avgFat + avgCarbs);
    const pPct = count > 0 ? Math.round((avgProtein / totalMacroG) * 100) : 0;
    const fPct = count > 0 ? Math.round((avgFat / totalMacroG) * 100) : 0;
    const cPct = count > 0 ? Math.max(0, 100 - pPct - fPct) : 0;
    const estWeightKg = -(totalDeficit / 7700);
    const sortedAsc = [...active].sort((a, b) => a.date.localeCompare(b.date));
    const maxChartKcal = Math.max(tdee * 1.2, ...sortedAsc.map((x) => x.eaten_kcal), 1);

    return {
      count,
      deficitDays,
      totalEaten: Math.round(totalEaten),
      totalBurned: Math.round(totalBurned),
      totalDeficit: Math.round(totalDeficit),
      avgEaten,
      avgProtein,
      avgFat,
      avgCarbs,
      pPct,
      fPct,
      cPct,
      estWeightKg,
      sortedAsc,
      maxChartKcal,
    };
  }, [rangeHistory, tdee]);

  const tdeeLinePct = Math.min(95, Math.round((tdee / stats.maxChartKcal) * 100));
  const DAYS_PAGE_SIZE = 7;
  const daysDesc = useMemo(() => [...stats.sortedAsc].reverse(), [stats.sortedAsc]);
  const pagedDays = useMemo(() => {
    const safeP = Math.min(daysPage, Math.max(1, Math.ceil(daysDesc.length / DAYS_PAGE_SIZE)));
    return daysDesc.slice((safeP - 1) * DAYS_PAGE_SIZE, safeP * DAYS_PAGE_SIZE);
  }, [daysDesc, daysPage]);

  useEffect(() => {
    setDaysPage(1);
  }, [rangeFrom, rangeTo]);

  return (
    <div className="space-y-4 pb-[calc(7.5rem+env(safe-area-inset-bottom))]">
      {/* Pro 1x/day Full Nutrition & Progress Report */}
      <DailyProgressReportCard
        timezone={
          profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Kyiv'
        }
      />

      {/* Horizontally Swipeable 12-Month Calendar (Zero Arrows!) */}
      <Card className="p-0 overflow-hidden">
        <div
          ref={monthsScrollerRef}
          onScroll={handleMonthsScroll}
          className="flex overflow-x-auto no-scrollbar snap-x snap-mandatory scroll-smooth"
        >
          {months.map((m) => (
            <div key={m.key} className="w-full shrink-0 snap-center p-3 space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-sm font-semibold text-foreground">{m.title}</h2>
                <span className="text-[11px] text-muted-foreground">
                  {loadingMonths[m.key] ? 'Загрузка…' : 'Свайп ← →'}
                </span>
              </div>

              <div className="grid grid-cols-7">
                {WEEKDAYS.map((wd) => (
                  <div key={wd} className="text-center text-[11px] font-medium text-muted-foreground py-1">
                    {wd}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-y-1">
                {m.cells.map((cell, idx) => {
                  if (!cell) return <div key={`empty-${m.key}-${idx}`} className="h-10" />;
                  const colIndex = idx % 7;
                  const data = historyByDate[cell.iso];
                  const hasActivity = Boolean(data && (data.eaten_kcal > 0 || data.burned_kcal > 0));
                  const deficit = data ? tdee + data.burned_kcal - data.eaten_kcal : 0;

                  const isStart = cell.iso === rangeFrom;
                  const isEnd = cell.iso === rangeTo;
                  const isEdge = isStart || isEnd;
                  const isInRange = cell.iso > rangeFrom && cell.iso < rangeTo;
                  const isToday = cell.iso === today;
                  const isFuture = cell.iso > today;

                  const rangeBg =
                    isStart && isEnd
                      ? ''
                      : isStart
                        ? colIndex === 6
                          ? ''
                          : 'bg-gradient-to-r from-transparent via-primary/15 to-primary/15'
                        : isEnd
                          ? colIndex === 0
                            ? ''
                            : 'bg-gradient-to-l from-transparent via-primary/15 to-primary/15'
                          : isInRange
                            ? `bg-primary/15 ${colIndex === 0 ? 'rounded-l-md' : ''} ${colIndex === 6 ? 'rounded-r-md' : ''}`
                            : '';

                  return (
                    <div key={cell.iso} className={`h-10 flex items-center justify-center ${rangeBg}`}>
                      <button
                        type="button"
                        disabled={isFuture}
                        aria-label={formatHumanDate(cell.iso)}
                        aria-pressed={isEdge || isInRange}
                        aria-current={isToday ? 'date' : undefined}
                        onClick={() => {
                          if (!isFuture) handleDayClick(cell.iso);
                        }}
                        className={`relative w-full max-w-10 aspect-square rounded-md flex flex-col items-center justify-center transition-all duration-150 tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          isEdge
                            ? `bg-primary text-primary-foreground font-semibold shadow-[0_0_14px_rgba(34,229,139,0.28)] ${
                                isSelectingSecond ? 'ring-2 ring-primary ring-offset-2 ring-offset-card' : ''
                              }`
                            : isInRange
                              ? 'text-foreground font-medium hover:bg-primary/20'
                              : isToday
                                ? 'border border-primary/45 text-primary font-semibold hover:bg-secondary'
                                : isFuture
                                  ? 'text-muted-foreground/30 cursor-not-allowed'
                                  : 'text-secondary-foreground hover:bg-secondary/70'
                        }`}
                      >
                        <span className="text-xs leading-none">{cell.dayNum}</span>
                        <div className="mt-1 flex items-center gap-0.5 h-1.5">
                          {hasActivity && data && (
                            <>
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  isEdge
                                    ? 'bg-primary-foreground'
                                    : deficit >= 0
                                      ? 'bg-primary'
                                      : 'bg-destructive'
                                }`}
                              />
                              {data.burned_kcal > 0 && (
                                <span
                                  className={`h-1.5 w-1.5 rotate-45 ${
                                    isEdge ? 'bg-primary-foreground/75' : 'bg-warning'
                                  }`}
                                />
                              )}
                            </>
                          )}
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="px-3 py-2.5 border-t border-border/60 flex items-center justify-center gap-4 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-primary" /> Дефицит
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-destructive" /> Профицит
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rotate-45 bg-warning" /> Тренировка
          </span>
        </div>
      </Card>

      {rangeError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <span>{rangeError}</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-destructive hover:text-destructive"
            onClick={() => void ensureRangeLoaded(rangeFrom, rangeTo, { force: true })}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Повторить
          </Button>
        </div>
      )}

      {/* Range Analytics Card */}
      <Card
        aria-busy={isRangeLoading}
        className={`p-4 space-y-4 transition-opacity duration-150 ${isRangeLoading ? 'opacity-60' : ''}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-widest text-muted-foreground">
              {stats.count === 0
                ? 'Баланс за период'
                : stats.totalDeficit >= 0
                  ? 'Суммарный дефицит'
                  : 'Суммарный профицит'}
            </p>
            <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              <span
                className={`text-3xl font-bold tracking-tight ${
                  stats.count === 0
                    ? 'text-muted-foreground'
                    : stats.totalDeficit >= 0
                      ? 'text-primary'
                      : 'text-destructive'
                }`}
              >
                {stats.count === 0
                  ? '0'
                  : stats.totalDeficit >= 0
                    ? `−${stats.totalDeficit}`
                    : `+${Math.abs(stats.totalDeficit)}`}
              </span>
              <span className="text-xs text-muted-foreground">ккал</span>
            </div>
          </div>

          <div className="text-right space-y-1.5">
            {isSingleDay || stats.count === 1 ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onSelectDay(stats.count === 1 ? stats.sortedAsc[0].date : rangeFrom)}
              >
                В дневник
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Button>
            ) : (
              <div
                className="inline-flex items-center gap-1 rounded-sm border border-border bg-secondary px-2 py-1 text-xs tabular-nums"
                title="Оценка по дефициту (7700 ккал ≈ 1 кг)"
              >
                {stats.totalDeficit >= 0 ? (
                  <TrendingDown className="h-3.5 w-3.5 text-primary" />
                ) : (
                  <TrendingUp className="h-3.5 w-3.5 text-destructive" />
                )}
                <span className="font-semibold text-foreground">
                  ≈{' '}
                  {stats.estWeightKg <= 0
                    ? `${stats.estWeightKg.toFixed(2)} кг`
                    : `+${stats.estWeightKg.toFixed(2)} кг`}
                </span>
              </div>
            )}
            {stats.count > 0 && !isSingleDay && (
              <p className="text-[11px] text-muted-foreground tabular-nums">
                В дефиците: {stats.deficitDays} из {stats.count} дн.
              </p>
            )}
          </div>
        </div>

        {stats.count === 0 ? (
          <div className="border-t border-border/60 pt-3 flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              За выбранный период записей пока нет.
            </p>
            <Button size="sm" variant="secondary" onClick={() => onSelectDay(rangeFrom)}>
              Открыть день
            </Button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5 tabular-nums">
              <div className="rounded-md border border-border/70 bg-background/70 p-3">
                <div className="text-[11px] text-muted-foreground">
                  {isSingleDay ? 'Съедено за день' : 'Набрано / в среднем'}
                </div>
                <div className="mt-0.5 text-sm font-semibold text-foreground">
                  {stats.totalEaten}
                  {!isSingleDay && (
                    <span className="text-xs font-normal text-muted-foreground"> / ~{stats.avgEaten}</span>
                  )}{' '}
                  <span className="text-[11px] font-normal text-muted-foreground">ккал</span>
                </div>
              </div>
              <div className="rounded-md border border-border/70 bg-background/70 p-3">
                <div className="text-[11px] text-muted-foreground">Сожжено тренировками</div>
                <div className="mt-0.5 text-sm font-semibold text-warning inline-flex items-center gap-1">
                  <Flame className="h-3.5 w-3.5" />
                  {stats.totalBurned} <span className="text-[11px] font-normal text-muted-foreground">ккал</span>
                </div>
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-border/60">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{isSingleDay ? 'Баланс БЖУ' : 'Средние БЖУ в день'}</span>
                <span className="tabular-nums">
                  Б {stats.pPct}% · Ж {stats.fPct}% · У {stats.cPct}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-sm bg-secondary flex">
                <div className="h-full bg-primary" style={{ width: `${stats.pPct}%` }} />
                <div className="h-full bg-warning" style={{ width: `${stats.fPct}%` }} />
                <div className="h-full bg-info" style={{ width: `${stats.cPct}%` }} />
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div>
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary" /> Белки
                  </span>
                  <div className="font-semibold text-foreground">{stats.avgProtein} г</div>
                </div>
                <div>
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-warning" /> Жиры
                  </span>
                  <div className="font-semibold text-foreground">{stats.avgFat} г</div>
                </div>
                <div>
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-info" /> Углеводы
                  </span>
                  <div className="font-semibold text-foreground">{stats.avgCarbs} г</div>
                </div>
              </div>
            </div>

            {stats.sortedAsc.length > 1 && (
              <div className="space-y-2 pt-3 border-t border-border/60">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Динамика по дням</span>
                  <span className="tabular-nums">Норма: {tdee} ккал</span>
                </div>
                <div className="relative">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 border-t border-dashed border-muted-foreground/35"
                    style={{ bottom: `calc(1.25rem + ${tdeeLinePct * 0.72}%)` }}
                  />
                  <div className="flex items-end gap-2 h-28 overflow-x-auto no-scrollbar pt-4">
                    {stats.sortedAsc.map((d) => {
                      const hPct = Math.max(12, Math.round((d.eaten_kcal / stats.maxChartKcal) * 100));
                      const isDef = tdee + d.burned_kcal - d.eaten_kcal >= 0;
                      const dayLabel = d.date.split('-')[2];
                      return (
                        <button
                          key={d.date}
                          type="button"
                          aria-label={`${formatShortISO(d.date)}: ${Math.round(d.eaten_kcal)} ккал`}
                          onClick={() => onSelectDay(d.date)}
                          className="flex-1 min-w-[36px] max-w-[48px] h-full flex flex-col items-center justify-end gap-1 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                        >
                          <span className="text-[10px] tabular-nums text-muted-foreground">
                            {Math.round(d.eaten_kcal)}
                          </span>
                          <div className="w-full flex-1 flex items-end">
                            <div
                              className={`w-full rounded-t-sm transition-opacity ${
                                isDef ? 'bg-primary group-hover:opacity-80' : 'bg-destructive group-hover:opacity-80'
                              }`}
                              style={{ height: `${hPct}%` }}
                            />
                          </div>
                          <span className="text-[10px] tabular-nums text-muted-foreground">{dayLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Paginated Days Breakdown */}
            {daysDesc.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-border/60">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Дни в выбранном периоде</span>
                  <span className="font-mono tabular-nums">{daysDesc.length}</span>
                </div>
                <div className="divide-y divide-border/50 rounded-lg border border-border/70 bg-background/50 overflow-hidden">
                  {pagedDays.map((d) => {
                    const def = Math.round(tdee + d.burned_kcal - d.eaten_kcal);
                    return (
                      <button
                        key={d.date}
                        type="button"
                        onClick={() => onSelectDay(d.date)}
                        className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-secondary/50 transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-foreground">
                            {formatHumanDate(d.date)}
                          </p>
                          <p className="text-[11px] font-mono tabular-nums text-muted-foreground">
                            Б {Math.round(d.protein_g)} · Ж {Math.round(d.fat_g)} · У {Math.round(d.carbs_g)} г
                          </p>
                        </div>
                        <div className="text-right font-mono tabular-nums shrink-0">
                          <p className="text-xs font-semibold text-foreground">
                            {Math.round(d.eaten_kcal)} ккал
                          </p>
                          <p className={`text-[10px] ${def >= 0 ? 'text-primary' : 'text-destructive'}`}>
                            {def >= 0 ? `−${def}` : `+${Math.abs(def)}`}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
                <Pagination
                  page={daysPage}
                  totalItems={daysDesc.length}
                  pageSize={DAYS_PAGE_SIZE}
                  onPageChange={setDaysPage}
                />
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
