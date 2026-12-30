import { useEffect, useMemo, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { useDiaryStore, type DayData } from '@/entities/diary/model/store';
import { useSessionStore } from '@/entities/session/model/store';
import { formatHumanDate, shiftISO, todayISO } from '@/shared/lib/dates';
import { Button } from '@/shared/ui/button';
import { CalorieTelemetryCard } from '@/widgets/CalorieTelemetryCard/CalorieTelemetryCard';
import { DayEntriesList } from '@/widgets/DayEntriesList/DayEntriesList';

const SHORT_WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const SHORT_MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

const EMPTY_SUMMARY = {
  eaten_kcal: 0,
  burned_kcal: 0,
  net_kcal: 0,
  protein_g: 0,
  fat_g: 0,
  carbs_g: 0,
};

function parseDayInfo(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return {
    weekday: SHORT_WEEKDAYS[dt.getDay()],
    dayNum: d,
    monthLabel: SHORT_MONTHS[m - 1],
  };
}

export function DashboardPage() {
  const profile = useSessionStore((s) => s.profile);
  const {
    selectedDate,
    dayData,
    dayCache,
    isLoading,
    error,
    setSelectedDate,
    fetchDay,
    prefetchDay,
    deleteMeal,
    deleteWorkout,
  } = useDiaryStore();

  const carouselRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const hasMountedRef = useRef(false);
  const isSettlingRef = useRef(false);
  const dragXRef = useRef(0);
  const stripBaseScrollRef = useRef(0);
  const touchStartRef = useRef<{ x: number; y: number; locked: 'x' | 'y' | null } | null>(null);

  const today = todayISO();
  const prevDate = shiftISO(selectedDate, -1);
  const nextDate = shiftISO(selectedDate, 1);
  const canGoNext = selectedDate < today;

  // Continuous past-only calendar tape ending strictly at today
  const tapeDates = useMemo(() => {
    const dates: string[] = [];
    for (let offset = -45; offset <= 0; offset++) {
      dates.push(shiftISO(today, offset));
    }
    if (selectedDate < dates[0]) {
      for (let i = -14; i <= 14; i++) {
        const d = shiftISO(selectedDate, i);
        if (d <= today && !dates.includes(d)) dates.push(d);
      }
      dates.sort();
    }
    return dates.map((iso) => ({ iso, ...parseDayInfo(iso) }));
  }, [today, selectedDate]);

  useEffect(() => {
    void fetchDay(selectedDate);
    const timer = window.setTimeout(() => {
      void prefetchDay(prevDate);
      if (canGoNext) {
        void prefetchDay(nextDate);
      }
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate]);

  useEffect(() => {
    const el = itemRefs.current.get(selectedDate);
    if (!el) return;
    el.scrollIntoView({
      behavior: hasMountedRef.current ? 'smooth' : 'instant',
      inline: 'center',
      block: 'nearest',
    });
    hasMountedRef.current = true;
  }, [selectedDate]);

  const setTrackTransform = (offsetPx: number, animate: boolean) => {
    const track = trackRef.current;
    if (!track) return;
    track.style.transition = animate ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
    track.style.transform = `translate3d(calc(-33.333333% + ${offsetPx}px), 0, 0)`;
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1 || isSettlingRef.current) return;
    dragXRef.current = 0;
    stripBaseScrollRef.current = stripRef.current?.scrollLeft ?? 0;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      locked: null,
    };
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;

    if (!start.locked) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        start.locked = 'x';
      } else if (Math.abs(dy) > 10) {
        start.locked = 'y';
      }
    }

    if (start.locked === 'x') {
      const clamped = dx < 0 && !canGoNext ? Math.max(-36, dx * 0.18) : dx;
      dragXRef.current = clamped;
      // Direct GPU transform without triggering React re-renders (60/120fps)
      setTrackTransform(clamped, false);

      // Sync top date strip scroll 1:1 with horizontal swipe (54px per day cell)
      const strip = stripRef.current;
      const width = carouselRef.current?.clientWidth || 360;
      if (strip) {
        const dayPitch = 54;
        strip.scrollLeft = stripBaseScrollRef.current - (clamped / width) * dayPitch;
      }
    }
  };

  const finishTransitionTo = (targetDate: string, targetPx: number) => {
    isSettlingRef.current = true;
    setTrackTransform(targetPx, true);
    window.setTimeout(() => {
      setTrackTransform(0, false);
      dragXRef.current = 0;
      setSelectedDate(targetDate);
      isSettlingRef.current = false;
    }, 225);
  };

  const handleTouchEnd = () => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || start.locked !== 'x') return;

    const width = carouselRef.current?.clientWidth || 360;
    const threshold = Math.min(85, width * 0.22);
    const dx = dragXRef.current;

    if (dx > threshold) {
      finishTransitionTo(prevDate, width);
    } else if (dx < -threshold && canGoNext) {
      finishTransitionTo(nextDate, -width);
    } else {
      dragXRef.current = 0;
      setTrackTransform(0, true);
      stripRef.current?.scrollTo({ left: stripBaseScrollRef.current, behavior: 'smooth' });
    }
  };

  const currentDay: DayData | null = dayCache[selectedDate] ?? dayData;
  const prevDay: DayData | null = dayCache[prevDate] ?? null;
  const nextDay: DayData | null = canGoNext ? (dayCache[nextDate] ?? null) : null;

  return (
    <div
      className="space-y-4 pb-[calc(7.5rem+env(safe-area-inset-bottom))] touch-pan-y"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Smooth Horizontally Scrollable Calendar Tape */}
      <div className="space-y-2 select-none">
        <div className="flex h-7 items-center justify-between gap-2 px-0.5">
          <h1 className="text-base font-semibold leading-none tracking-tight text-foreground">
            {formatHumanDate(selectedDate)}
          </h1>
          {selectedDate !== today && (
            <button
              type="button"
              onClick={() => setSelectedDate(today)}
              className="h-7 rounded-sm border border-primary/40 bg-primary/10 px-2.5 text-xs font-medium text-primary hover:bg-primary/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Сегодня
            </button>
          )}
        </div>

        <div
          className="relative rounded-lg border border-border bg-card overflow-hidden"
          onTouchStart={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
        >
          <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-6 bg-gradient-to-r from-card to-transparent" />
          <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-6 bg-gradient-to-l from-card to-transparent" />

          <div
            ref={stripRef}
            className="flex items-center gap-1.5 overflow-x-auto no-scrollbar snap-x snap-proximity px-4 py-2"
          >
            {tapeDates.map(({ iso, weekday, dayNum, monthLabel }) => {
              const isSelected = iso === selectedDate;
              const isToday = iso === today;
              const isFirstOfMonth = dayNum === 1;
              return (
                <button
                  key={iso}
                  ref={(node) => {
                    if (node) itemRefs.current.set(iso, node);
                    else itemRefs.current.delete(iso);
                  }}
                  type="button"
                  aria-label={formatHumanDate(iso)}
                  aria-pressed={isSelected}
                  aria-current={isToday ? 'date' : undefined}
                  onClick={() => setSelectedDate(iso)}
                  className={`snap-center shrink-0 w-12 py-2 rounded-md flex flex-col items-center justify-center tabular-nums transition-all duration-200 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isSelected
                      ? 'bg-primary text-primary-foreground font-semibold shadow-[0_0_16px_rgba(34,229,139,0.28)]'
                      : isToday
                        ? 'bg-secondary/90 text-primary border border-primary/35 hover:bg-secondary'
                        : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                  }`}
                >
                  <span className="text-[10px] uppercase leading-none">
                    {isFirstOfMonth ? monthLabel : weekday}
                  </span>
                  <span className="mt-1 text-sm leading-none">{dayNum}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 3-Panel Zero-Rerender GPU Swipe Carousel (Identical Width on All 3 Panels) */}
      <div ref={carouselRef} className="overflow-hidden -mx-2">
        <div
          ref={trackRef}
          className="flex w-[300%] will-change-transform"
          style={{ transform: 'translate3d(-33.333333%, 0, 0)' }}
        >
          {/* Left Panel: Previous Day */}
          <div className="w-1/3 min-w-0 shrink-0 px-2 space-y-4">
            <CalorieTelemetryCard
              dateKey={prevDate}
              summary={prevDay?.summary ?? EMPTY_SUMMARY}
              profile={profile}
              isLoading={!prevDay}
            />
            <DayEntriesList
              meals={prevDay?.meals ?? []}
              workouts={prevDay?.workouts ?? []}
              isLoading={!prevDay}
              onDeleteMeal={() => {}}
              onDeleteWorkout={() => {}}
            />
          </div>

          {/* Center Panel: Current Selected Day */}
          <div className="w-1/3 min-w-0 shrink-0 px-2 space-y-4">
            {error && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                <span>{error}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-destructive hover:text-destructive"
                  onClick={() => void fetchDay(selectedDate, { force: true })}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Повторить
                </Button>
              </div>
            )}

            <CalorieTelemetryCard
              dateKey={selectedDate}
              summary={currentDay?.summary ?? EMPTY_SUMMARY}
              profile={profile}
              isLoading={isLoading && !currentDay}
            />

            <DayEntriesList
              meals={currentDay?.meals ?? []}
              workouts={currentDay?.workouts ?? []}
              isLoading={isLoading && !currentDay}
              onDeleteMeal={(id) => void deleteMeal(id)}
              onDeleteWorkout={(id) => void deleteWorkout(id)}
            />
          </div>

          {/* Right Panel: Next Day */}
          <div className="w-1/3 min-w-0 shrink-0 px-2 space-y-4">
            {canGoNext ? (
              <>
                <CalorieTelemetryCard
                  dateKey={nextDate}
                  summary={nextDay?.summary ?? EMPTY_SUMMARY}
                  profile={profile}
                  isLoading={!nextDay}
                />
                <DayEntriesList
                  meals={nextDay?.meals ?? []}
                  workouts={nextDay?.workouts ?? []}
                  isLoading={!nextDay}
                  onDeleteMeal={() => {}}
                  onDeleteWorkout={() => {}}
                />
              </>
            ) : (
              <div />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
