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

interface DiaryState {
  selectedDate: string;
  dayData: DayData | null;
  dayCache: Record<string, DayData>;
  history: HistoryDay[];
  rangeHistory: HistoryDay[];
  isLoading: boolean;
  isRangeLoading: boolean;
  error: string | null;
  rangeError: string | null;
  pendingDraft: AIParsedDraft | null;
  setSelectedDate: (date: string) => void;
  fetchDay: (date?: string) => Promise<void>;
  prefetchDay: (date: string) => Promise<void>;
  fetchHistory: (from?: string, to?: string) => Promise<void>;
  fetchRangeHistory: (from: string, to: string) => Promise<void>;
  deleteMeal: (id: string) => Promise<void>;
  deleteWorkout: (id: string) => Promise<void>;
  setPendingDraft: (draft: AIParsedDraft | null) => void;
  confirmDraft: (draft: AIParsedDraft) => Promise<void>;
}

let latestRangeReqKey = '';

export const useDiaryStore = create<DiaryState>((set, get) => ({
  selectedDate: todayISO(),
  dayData: null,
  dayCache: {},
  history: [],
  rangeHistory: [],
  isLoading: false,
  isRangeLoading: false,
  error: null,
  rangeError: null,
  pendingDraft: null,

  setSelectedDate: (date) => {
    const cached = get().dayCache[date] ?? null;
    set({ selectedDate: date, dayData: cached ?? get().dayData, isLoading: !cached });
    if (!cached) {
      void get().fetchDay(date);
    }
  },

  fetchDay: async (dateArg) => {
    const date = dateArg ?? get().selectedDate;
    const hasCached = Boolean(get().dayCache[date]);
    set({ isLoading: !hasCached, error: null });
    try {
      const data = await apiRequest<DayData>(`/api/diary/day?date=${encodeURIComponent(date)}`);
      set((s) => ({
        dayCache: { ...s.dayCache, [date]: data },
        dayData: s.selectedDate === date ? data : s.dayData,
        isLoading: false,
      }));
    } catch (e) {
      set({
        isLoading: false,
        error: e instanceof Error ? e.message : 'Не удалось загрузить данные за день',
      });
    }
  },

  prefetchDay: async (date) => {
    if (get().dayCache[date]) return;
    try {
      const data = await apiRequest<DayData>(`/api/diary/day?date=${encodeURIComponent(date)}`);
      set((s) => ({ dayCache: { ...s.dayCache, [date]: data } }));
    } catch {
      // Best-effort prefetch
    }
  },

  fetchHistory: async (from, to) => {
    try {
      const qs =
        from && to
          ? `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
          : 'days=90';
      const data = await apiRequest<{ days: HistoryDay[] }>(`/api/diary/history?${qs}`);
      set({ history: data.days });
    } catch {
      // Keep previous history on transient error
    }
  },

  fetchRangeHistory: async (from, to) => {
    const reqKey = `${from}:${to}`;
    latestRangeReqKey = reqKey;
    set({ isRangeLoading: true, rangeError: null });
    try {
      const data = await apiRequest<{ days: HistoryDay[] }>(
        `/api/diary/history?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      );
      if (latestRangeReqKey === reqKey) {
        set({ rangeHistory: data.days, isRangeLoading: false });
      }
    } catch (e) {
      if (latestRangeReqKey === reqKey) {
        set({
          isRangeLoading: false,
          rangeError: e instanceof Error ? e.message : 'Не удалось загрузить статистику',
        });
      }
    }
  },

  deleteMeal: async (id) => {
    await apiRequest(`/api/diary/meals/${id}`, { method: 'DELETE' });
    await get().fetchDay();
  },

  deleteWorkout: async (id) => {
    await apiRequest(`/api/diary/workouts/${id}`, { method: 'DELETE' });
    await get().fetchDay();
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
    await get().fetchDay(draft.entry_date);
  },
}));
