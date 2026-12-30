import { create } from 'zustand';
import { apiRequest } from '@/shared/api/client';
import { todayISO } from '@/shared/lib/dates';

export interface MealItem {
  name: string;
  brand?: string;
  source?: string;
  grams: number;
  kcal: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
  kcal_100g?: number;
  protein_100g?: number;
  fat_100g?: number;
  carbs_100g?: number;
}

export interface MealEntry {
  id: string;
  entry_date: string;
  meal_type: string;
  title: string;
  total_kcal: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
  items: MealItem[];
  raw_transcript: string;
  created_at: string;
}

export interface WorkoutEntry {
  id: string;
  entry_date: string;
  title: string;
  category: string;
  duration_min: number;
  burned_kcal: number;
  metadata: Record<string, unknown>;
  raw_transcript: string;
  created_at: string;
}

export interface HealthMetrics {
  steps: number;
  active_kcal: number;
  source?: string;
  updated_at?: string;
}

export interface DaySummary {
  eaten_kcal: number;
  burned_kcal: number;
  active_kcal?: number;
  steps?: number;
  net_kcal: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
}

export interface DayData {
  date: string;
  meals: MealEntry[];
  workouts: WorkoutEntry[];
  health?: HealthMetrics | null;
  summary: DaySummary;
}

export interface HistoryDay {
  date: string;
  eaten_kcal: number;
  burned_kcal: number;
  active_kcal?: number;
  steps?: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
}

export interface AIParsedDraft {
  transcript: string;
  entry_date: string;
  date_label: string;
  meals: Array<{
    meal_type: string;
    title: string;
    items: MealItem[];
  }>;
  workouts: Array<{
    title: string;
    category: string;
    duration_min: number;
    burned_kcal: number;
    metadata?: Record<string, unknown>;
  }>;
  meal_updates?: Array<{
    id: string;
    meal_type: string;
    title: string;
    change_summary?: string;
    items: MealItem[];
  }>;
  meal_deletes?: Array<{
    id: string;
    title: string;
  }>;
  workout_updates?: Array<{
    id: string;
    title: string;
    category: string;
    duration_min: number;
    burned_kcal: number;
    metadata?: Record<string, unknown>;
    change_summary?: string;
  }>;
  workout_deletes?: Array<{
    id: string;
    title: string;
  }>;
  assistant_note: string;
}

export interface FetchOptions {
  force?: boolean;
}

const DAY_TTL_TODAY_MS = 60 * 1000; // 1 min for today (Apple Health / other devices)
const DAY_TTL_PAST_MS = 10 * 60 * 1000; // 10 min for past days
const MONTH_TTL_CURRENT_MS = 5 * 60 * 1000; // 5 min for current month summary
const MONTH_TTL_PAST_MS = 30 * 60 * 1000; // 30 min for past months
const MAX_CACHED_DAYS = 60;

// Module-level in-flight deduplication maps & epoch guard against logout races
const inflightDays = new Map<string, Promise<DayData | null>>();
const inflightMonths = new Map<string, Promise<void>>();
let storeEpoch = 0;

export function getMonthKey(isoDate: string): string {
  return isoDate.slice(0, 7);
}

function getMonthBounds(monthKey: string): { from: string; to: string } {
  const [y, m] = monthKey.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    from: `${monthKey}-01`,
    to: `${monthKey}-${String(lastDay).padStart(2, '0')}`,
  };
}

export function enumerateMonths(fromIso: string, toIso: string): string[] {
  const [start, end] = fromIso <= toIso ? [fromIso, toIso] : [toIso, fromIso];
  const [y1, m1] = start.split('-').map(Number);
  const [y2, m2] = end.split('-').map(Number);
  const months: string[] = [];
  let y = y1;
  let m = m1;
  while (y < y2 || (y === y2 && m <= m2)) {
    months.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return months;
}

function isNextMonth(prevKey: string, nextKey: string): boolean {
  const [y1, m1] = prevKey.split('-').map(Number);
  const [y2, m2] = nextKey.split('-').map(Number);
  const expectedY = m1 === 12 ? y1 + 1 : y1;
  const expectedM = m1 === 12 ? 1 : m1 + 1;
  return y2 === expectedY && m2 === expectedM;
}

function isDayFresh(date: string, fetchedAt: number | undefined, now: number): boolean {
  if (!fetchedAt) return false;
  const ttl = date === todayISO() ? DAY_TTL_TODAY_MS : DAY_TTL_PAST_MS;
  return now - fetchedAt < ttl;
}

function isMonthFresh(monthKey: string, fetchedAt: number | undefined, now: number): boolean {
  if (!fetchedAt) return false;
  const ttl = monthKey === getMonthKey(todayISO()) ? MONTH_TTL_CURRENT_MS : MONTH_TTL_PAST_MS;
  return now - fetchedAt < ttl;
}

function pruneDayCache(
  cache: Record<string, DayData>,
  fetchedAt: Record<string, number>,
  keepDate: string,
): { dayCache: Record<string, DayData>; dayFetchedAt: Record<string, number> } {
  const keys = Object.keys(cache);
  if (keys.length <= MAX_CACHED_DAYS) {
    return { dayCache: cache, dayFetchedAt: fetchedAt };
  }
  const sorted = keys
    .filter((k) => k !== keepDate)
    .sort((a, b) => (fetchedAt[b] ?? 0) - (fetchedAt[a] ?? 0));
  const keepSet = new Set([keepDate, ...sorted.slice(0, MAX_CACHED_DAYS - 1)]);
  const nextCache: Record<string, DayData> = {};
  const nextFetchedAt: Record<string, number> = {};
  for (const k of keepSet) {
    if (cache[k]) nextCache[k] = cache[k];
    if (fetchedAt[k]) nextFetchedAt[k] = fetchedAt[k];
  }
  return { dayCache: nextCache, dayFetchedAt: nextFetchedAt };
}

function syncDayIntoHistory(
  historyByDate: Record<string, HistoryDay>,
  date: string,
  data: DayData,
): Record<string, HistoryDay> {
  const effectiveBurn = Math.max(data.summary.burned_kcal, data.summary.active_kcal ?? 0);
  const hasActivity =
    data.summary.eaten_kcal > 0 || effectiveBurn > 0 || (data.summary.steps ?? 0) > 0;

  if (!hasActivity) {
    if (!(date in historyByDate)) return historyByDate;
    const next = { ...historyByDate };
    delete next[date];
    return next;
  }

  return {
    ...historyByDate,
    [date]: {
      date,
      eaten_kcal: data.summary.eaten_kcal,
      burned_kcal: effectiveBurn,
      active_kcal: data.summary.active_kcal,
      steps: data.summary.steps,
      protein_g: data.summary.protein_g,
      fat_g: data.summary.fat_g,
      carbs_g: data.summary.carbs_g,
    },
  };
}

interface DiaryState {
  selectedDate: string;
  dayData: DayData | null;
  dayCache: Record<string, DayData>;
  dayFetchedAt: Record<string, number>;
  historyByDate: Record<string, HistoryDay>;
  loadedMonths: Record<string, number>;
  loadingMonths: Record<string, boolean>;
  isLoading: boolean;
  error: string | null;
  rangeError: string | null;
  pendingDraft: AIParsedDraft | null;
  setSelectedDate: (date: string) => void;
  fetchDay: (date?: string, options?: FetchOptions) => Promise<void>;
  prefetchDay: (date: string) => Promise<void>;
  ensureMonthLoaded: (monthKey: string, options?: FetchOptions) => Promise<void>;
  ensureRangeLoaded: (from: string, to: string, options?: FetchOptions) => Promise<void>;
  deleteMeal: (id: string) => Promise<void>;
  deleteWorkout: (id: string) => Promise<void>;
  setPendingDraft: (draft: AIParsedDraft | null) => void;
  confirmDraft: (draft: AIParsedDraft) => Promise<void>;
  reset: () => void;
}

export const useDiaryStore = create<DiaryState>((set, get) => ({
  selectedDate: todayISO(),
  dayData: null,
  dayCache: {},
  dayFetchedAt: {},
  historyByDate: {},
  loadedMonths: {},
  loadingMonths: {},
  isLoading: false,
  error: null,
  rangeError: null,
  pendingDraft: null,

  setSelectedDate: (date) => {
    const state = get();
    const cached = state.dayCache[date] ?? null;
    set({
      selectedDate: date,
      dayData: cached ?? state.dayData,
      isLoading: !cached,
      error: null,
    });
  },

  fetchDay: async (dateArg, options) => {
    const date = dateArg ?? get().selectedDate;
    const force = Boolean(options?.force);
    const state = get();
    const now = Date.now();
    const hasCached = Boolean(state.dayCache[date]);

    if (!force && hasCached && isDayFresh(date, state.dayFetchedAt[date], now)) {
      if (state.selectedDate === date) {
        set({ dayData: state.dayCache[date], isLoading: false, error: null });
      }
      return;
    }

    const existing = inflightDays.get(date);
    if (existing && !force) {
      if (state.selectedDate === date && !hasCached) {
        set({ isLoading: true, error: null });
      }
      await existing;
      return;
    }

    if (state.selectedDate === date) {
      set({ isLoading: !hasCached, error: null });
    }

    const epoch = storeEpoch;
    const req = (async (): Promise<DayData | null> => {
      try {
        const data = await apiRequest<DayData>(`/api/diary/day?date=${encodeURIComponent(date)}`);
        if (epoch !== storeEpoch) return null;
        const ts = Date.now();
        set((s) => {
          const nextCache = { ...s.dayCache, [date]: data };
          const nextFetchedAt = { ...s.dayFetchedAt, [date]: ts };
          const pruned = pruneDayCache(nextCache, nextFetchedAt, s.selectedDate);
          return {
            dayCache: pruned.dayCache,
            dayFetchedAt: pruned.dayFetchedAt,
            dayData: s.selectedDate === date ? data : s.dayData,
            historyByDate: syncDayIntoHistory(s.historyByDate, date, data),
            isLoading: s.selectedDate === date ? false : s.isLoading,
            error: s.selectedDate === date ? null : s.error,
          };
        });
        return data;
      } catch (e) {
        if (epoch !== storeEpoch) return null;
        set((s) => ({
          isLoading: s.selectedDate === date ? false : s.isLoading,
          error:
            s.selectedDate === date
              ? e instanceof Error
                ? e.message
                : 'Не удалось загрузить данные за день'
              : s.error,
        }));
        return null;
      }
    })();

    inflightDays.set(date, req);
    try {
      await req;
    } finally {
      if (inflightDays.get(date) === req) {
        inflightDays.delete(date);
      }
    }
  },

  prefetchDay: async (date) => {
    const state = get();
    const now = Date.now();
    if (state.dayCache[date] && isDayFresh(date, state.dayFetchedAt[date], now)) return;
    if (inflightDays.has(date)) return;

    const epoch = storeEpoch;
    const req = (async (): Promise<DayData | null> => {
      try {
        const data = await apiRequest<DayData>(`/api/diary/day?date=${encodeURIComponent(date)}`);
        if (epoch !== storeEpoch) return null;
        const ts = Date.now();
        set((s) => {
          const nextCache = { ...s.dayCache, [date]: data };
          const nextFetchedAt = { ...s.dayFetchedAt, [date]: ts };
          const pruned = pruneDayCache(nextCache, nextFetchedAt, s.selectedDate);
          return {
            dayCache: pruned.dayCache,
            dayFetchedAt: pruned.dayFetchedAt,
            dayData: s.selectedDate === date ? data : s.dayData,
            historyByDate: syncDayIntoHistory(s.historyByDate, date, data),
            isLoading: s.selectedDate === date ? false : s.isLoading,
          };
        });
        return data;
      } catch {
        // Best-effort prefetch
        return null;
      }
    })();

    inflightDays.set(date, req);
    try {
      await req;
    } finally {
      if (inflightDays.get(date) === req) {
        inflightDays.delete(date);
      }
    }
  },

  ensureMonthLoaded: async (monthKey, options) => {
    const bounds = getMonthBounds(monthKey);
    await get().ensureRangeLoaded(bounds.from, bounds.to, options);
  },

  ensureRangeLoaded: async (from, to, options) => {
    const force = Boolean(options?.force);
    const months = enumerateMonths(from, to);
    const now = Date.now();
    const state = get();

    const waitPromises: Promise<void>[] = [];
    const missingMonths: string[] = [];

    for (const m of months) {
      const inflight = inflightMonths.get(m);
      if (inflight && !force) {
        waitPromises.push(inflight);
        continue;
      }
      if (!force && isMonthFresh(m, state.loadedMonths[m], now)) {
        continue;
      }
      missingMonths.push(m);
    }

    if (missingMonths.length === 0) {
      if (waitPromises.length > 0) {
        await Promise.all(waitPromises);
      }
      return;
    }

    // Coalesce contiguous missing months into minimal range requests
    const segments: string[][] = [];
    for (const m of missingMonths) {
      const last = segments[segments.length - 1];
      if (last && isNextMonth(last[last.length - 1], m)) {
        last.push(m);
      } else {
        segments.push([m]);
      }
    }

    const epoch = storeEpoch;
    const segmentPromises = segments.map((seg) => {
      const qs =
        seg.length === 1
          ? `month=${encodeURIComponent(seg[0])}`
          : `from=${encodeURIComponent(getMonthBounds(seg[0]).from)}&to=${encodeURIComponent(
              getMonthBounds(seg[seg.length - 1]).to,
            )}`;

      set((s) => {
        const nextLoading = { ...s.loadingMonths };
        for (const m of seg) nextLoading[m] = true;
        return { loadingMonths: nextLoading, rangeError: null };
      });

      const req = (async () => {
        try {
          const data = await apiRequest<{ days: HistoryDay[] }>(`/api/diary/history?${qs}`);
          if (epoch !== storeEpoch) return;
          const ts = Date.now();
          const segSet = new Set(seg);
          set((s) => {
            const nextHistory: Record<string, HistoryDay> = {};
            // Keep existing days outside fetched months; replace days inside fetched months
            for (const [d, item] of Object.entries(s.historyByDate)) {
              if (!segSet.has(getMonthKey(d))) {
                nextHistory[d] = item;
              }
            }
            for (const item of data.days) {
              nextHistory[item.date] = item;
            }
            const nextLoaded = { ...s.loadedMonths };
            const nextLoading = { ...s.loadingMonths };
            for (const m of seg) {
              nextLoaded[m] = ts;
              delete nextLoading[m];
            }
            return {
              historyByDate: nextHistory,
              loadedMonths: nextLoaded,
              loadingMonths: nextLoading,
              rangeError: null,
            };
          });
        } catch (e) {
          if (epoch !== storeEpoch) return;
          set((s) => {
            const nextLoading = { ...s.loadingMonths };
            for (const m of seg) delete nextLoading[m];
            return {
              loadingMonths: nextLoading,
              rangeError: e instanceof Error ? e.message : 'Не удалось загрузить статистику',
            };
          });
        }
      })();

      for (const m of seg) {
        inflightMonths.set(m, req);
      }
      return req.finally(() => {
        for (const m of seg) {
          if (inflightMonths.get(m) === req) {
            inflightMonths.delete(m);
          }
        }
      });
    });

    await Promise.all([...waitPromises, ...segmentPromises]);
  },

  deleteMeal: async (id) => {
    await apiRequest(`/api/diary/meals/${id}`, { method: 'DELETE' });
    await get().fetchDay(undefined, { force: true });
  },

  deleteWorkout: async (id) => {
    await apiRequest(`/api/diary/workouts/${id}`, { method: 'DELETE' });
    await get().fetchDay(undefined, { force: true });
  },

  setPendingDraft: (draft) => set({ pendingDraft: draft }),

  confirmDraft: async (draft) => {
    for (const meal of draft.meals) {
      if (meal.items.length === 0) continue;
      await apiRequest('/api/diary/meals', {
        method: 'POST',
        body: JSON.stringify({
          entry_date: draft.entry_date,
          meal_type: meal.meal_type || 'meal',
          title: meal.title,
          items: meal.items,
          raw_transcript: draft.transcript,
        }),
      });
    }
    for (const workout of draft.workouts) {
      await apiRequest('/api/diary/workouts', {
        method: 'POST',
        body: JSON.stringify({
          entry_date: draft.entry_date,
          title: workout.title,
          category: workout.category || 'general',
          duration_min: workout.duration_min,
          burned_kcal: workout.burned_kcal,
          metadata: workout.metadata || {},
          raw_transcript: draft.transcript,
        }),
      });
    }
    for (const upd of draft.meal_updates ?? []) {
      await apiRequest(`/api/diary/meals/${upd.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          meal_type: upd.meal_type || 'meal',
          title: upd.title,
          items: upd.items,
        }),
      });
    }
    for (const del of draft.meal_deletes ?? []) {
      await apiRequest(`/api/diary/meals/${del.id}`, { method: 'DELETE' });
    }
    for (const wUpd of draft.workout_updates ?? []) {
      await apiRequest(`/api/diary/workouts/${wUpd.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: wUpd.title,
          category: wUpd.category || 'general',
          duration_min: wUpd.duration_min,
          burned_kcal: wUpd.burned_kcal,
          metadata: wUpd.metadata || {},
        }),
      });
    }
    for (const wDel of draft.workout_deletes ?? []) {
      await apiRequest(`/api/diary/workouts/${wDel.id}`, { method: 'DELETE' });
    }
    set({ pendingDraft: null, selectedDate: draft.entry_date });
    await get().fetchDay(draft.entry_date, { force: true });
  },

  reset: () => {
    storeEpoch++;
    inflightDays.clear();
    inflightMonths.clear();
    set({
      selectedDate: todayISO(),
      dayData: null,
      dayCache: {},
      dayFetchedAt: {},
      historyByDate: {},
      loadedMonths: {},
      loadingMonths: {},
      isLoading: false,
      error: null,
      rangeError: null,
      pendingDraft: null,
    });
  },
}));
