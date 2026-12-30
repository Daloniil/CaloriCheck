import { create } from 'zustand';
import { ApiError, apiRequest } from '@/shared/api/client';
import { useDiaryStore, type AIParsedDraft } from '@/entities/diary/model/store';
import { useSubscriptionStore } from '@/entities/subscription/model/store';
import {
  useDailyReportStore,
  type ServerReportJobPayload,
} from '@/entities/diary/model/reportStore';
import {
  countOfflineVoices,
  enqueueOfflineVoice,
  listOfflineVoices,
  removeOfflineVoice,
} from '@/shared/lib/offlineVoiceQueue';

export interface NotificationItem {
  id: string;
  kind: 'done' | 'clarify' | 'error';
  title: string;
  detail: string;
  createdAt: string;
  read: boolean;
  entryDate?: string;
  draft?: AIParsedDraft;
}

export interface ActiveJobProgress {
  jobId?: string;
  progress: number;
  nextCap: number;
  stageLabel: string;
  stepCurrent: number;
  stepTotal: number;
  startedAt: number;
}

interface JobStartResponse {
  job_id: string;
  job_type?: string;
  status: 'processing';
  progress?: number;
  next_cap?: number;
  stage_label?: string;
  step_current?: number;
  step_total?: number;
  created_at_ms?: number;
}

interface JobPollResponse {
  job_id: string;
  job_type?: string;
  status: 'processing' | 'done' | 'clarify' | 'error';
  progress?: number;
  next_cap?: number;
  stage_label?: string;
  step_current?: number;
  step_total?: number;
  entry_date?: string;
  entry_dates?: string[];
  summary?: string;
  detail?: string;
  transcript?: string;
  result?: AIParsedDraft;
  created_at_ms?: number;
}

interface VoiceQueueState {
  pendingCount: number;
  offlineCount: number;
  activeProgress: ActiveJobProgress | null;
  activeToast: NotificationItem | null;
  notifications: NotificationItem[];
  submitVoiceBlob: (blob: Blob, timezone: string, weightKg: number) => void;
  resumeActiveJobs: () => Promise<void>;
  syncOfflineCount: () => Promise<void>;
  flushOfflineQueue: () => Promise<void>;
  dismissToast: () => void;
  markAllRead: () => void;
  clearNotifications: () => void;
}

const STORAGE_KEY = 'caloricheck_notifications_v1';
const ACTIVE_VOICE_JOB_KEY = 'caloricheck_active_voice_job_v1';
const MAX_STALE_JOB_MS = 5 * 60 * 1000;

function loadNotifications(): NotificationItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 40) : [];
  } catch {
    return [];
  }
}

function saveNotifications(list: NotificationItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 40)));
  } catch {
    // Ignore storage quota errors
  }
}

function loadStoredVoiceJob(): ActiveJobProgress | null {
  try {
    const raw = localStorage.getItem(ACTIVE_VOICE_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveJobProgress;
    if (!parsed?.jobId || typeof parsed.startedAt !== 'number') return null;
    if (Date.now() - parsed.startedAt > MAX_STALE_JOB_MS) {
      localStorage.removeItem(ACTIVE_VOICE_JOB_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredVoiceJob(job: ActiveJobProgress | null): void {
  try {
    if (!job || !job.jobId) {
      localStorage.removeItem(ACTIVE_VOICE_JOB_KEY);
    } else {
      localStorage.setItem(ACTIVE_VOICE_JOB_KEY, JSON.stringify(job));
    }
  } catch {
    // Ignore storage errors
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

let autoDismissTimer: number | null = null;
let isFlushingOffline = false;
const watchingVoiceJobs = new Set<string>();

const initialStoredJob = loadStoredVoiceJob();

export const useVoiceQueueStore = create<VoiceQueueState>((set, get) => {
  const pushNotice = (item: Omit<NotificationItem, 'id' | 'createdAt' | 'read'>) => {
    if (autoDismissTimer !== null) {
      window.clearTimeout(autoDismissTimer);
      autoDismissTimer = null;
    }
    const notice: NotificationItem = {
      ...item,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      read: false,
    };
    set((s) => {
      const nextList = [notice, ...s.notifications].slice(0, 40);
      saveNotifications(nextList);
      return { notifications: nextList, activeToast: notice };
    });
    autoDismissTimer = window.setTimeout(() => {
      set((s) => (s.activeToast?.id === notice.id ? { activeToast: null } : s));
    }, 4500);
  };

  const trackVoiceJob = async (
    jobId: string,
    initial: ActiveJobProgress,
    alreadyCounted: boolean,
  ): Promise<void> => {
    if (watchingVoiceJobs.has(jobId)) return;
    watchingVoiceJobs.add(jobId);

    const jobWithId: ActiveJobProgress = { ...initial, jobId };
    saveStoredVoiceJob(jobWithId);
    set((s) => ({
      pendingCount: alreadyCounted ? Math.max(1, s.pendingCount) : s.pendingCount + 1,
      activeProgress: jobWithId,
    }));

    const handleJobUpdate = async (job: JobPollResponse): Promise<boolean> => {
      if (job.status === 'processing') {
        set((s) => {
          const nextProg: ActiveJobProgress = {
            jobId,
            progress: Math.max(s.activeProgress?.progress ?? 10, job.progress ?? 14),
            nextCap: job.next_cap ?? Math.min(98, (job.progress ?? 14) + 14),
            stageLabel: job.stage_label || s.activeProgress?.stageLabel || 'Обрабатываю…',
            stepCurrent: job.step_current ?? s.activeProgress?.stepCurrent ?? 1,
            stepTotal: job.step_total ?? 4,
            startedAt: job.created_at_ms || initial.startedAt,
          };
          saveStoredVoiceJob(nextProg);
          return { activeProgress: nextProg };
        });
        return false;
      }

      saveStoredVoiceJob(null);

      if (job.status === 'done') {
        const diary = useDiaryStore.getState();
        const targetDate = job.entry_date || diary.selectedDate;
        const allDates = Array.from(
          new Set([targetDate, ...(job.entry_dates ?? [])].filter(Boolean)),
        );
        diary.setSelectedDate(targetDate);
        await Promise.all(allDates.map((d) => diary.fetchDay(d, { force: true })));
        pushNotice({
          kind: 'done',
          title: 'Добавлено',
          detail: job.summary || 'Дневник обновлён',
          entryDate: targetDate,
        });
        useSubscriptionStore.getState().triggerPostRecordUpsell();
        return true;
      }

      if (job.status === 'clarify') {
        pushNotice({
          kind: 'clarify',
          title: 'Нужно уточнение',
          detail: job.detail || 'Не удалось распознать продукты',
          entryDate: job.entry_date,
          draft: job.result,
        });
        return true;
      }

      pushNotice({
        kind: 'error',
        title: 'Ошибка обработки',
        detail: job.detail || 'Не удалось обработать запись',
      });
      return true;
    };

    try {
      // 1. Prefer real-time SSE stream
      try {
        const tok = localStorage.getItem('caloricheck_token');
        const sseResp = await fetch(`/api/ai/jobs/${jobId}/stream`, {
          headers: tok ? { Authorization: `Bearer ${tok}` } : {},
        });
        if (sseResp.status === 404) {
          saveStoredVoiceJob(null);
          return;
        }
        if (sseResp.ok && sseResp.body) {
          const reader = sseResp.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const chunks = buf.split('\n\n');
            buf = chunks.pop() ?? '';
            for (const chunk of chunks) {
              const line = chunk.split('\n').find((l) => l.startsWith('data: '));
              if (!line) continue;
              try {
                const job = JSON.parse(line.slice(6)) as JobPollResponse;
                if (await handleJobUpdate(job)) {
                  reader.cancel().catch(() => {});
                  return;
                }
              } catch {
                // Ignore malformed SSE frame
              }
            }
          }
        }
      } catch {
        // Mobile network switch or background tab closed SSE — seamlessly fall back to polling
      }

      // 2. Fallback polling every 1.2s
      let consecutiveErrors = 0;
      for (let attempt = 0; attempt < 90; attempt++) {
        try {
          const job = await apiRequest<JobPollResponse>(`/api/ai/jobs/${jobId}`);
          consecutiveErrors = 0;
          if (await handleJobUpdate(job)) return;
        } catch (pollErr) {
          if (pollErr instanceof ApiError && pollErr.status === 404) {
            saveStoredVoiceJob(null);
            return;
          }
          consecutiveErrors++;
          if (consecutiveErrors >= 5) {
            throw pollErr;
          }
        }
        await sleep(1200);
      }

      saveStoredVoiceJob(null);
      pushNotice({
        kind: 'error',
        title: 'Превышено время ожидания',
        detail: 'Сервер обрабатывает запись слишком долго. Проверь дневник через минуту.',
      });
    } catch (err) {
      saveStoredVoiceJob(null);
      pushNotice({
        kind: 'error',
        title: 'Ошибка отправки',
        detail: err instanceof Error ? err.message : 'Нет связи с сервером',
      });
    } finally {
      watchingVoiceJobs.delete(jobId);
      set((s) => {
        const nextPending = Math.max(0, s.pendingCount - 1);
        return {
          pendingCount: nextPending,
          activeProgress: nextPending === 0 ? null : s.activeProgress,
        };
      });
    }
  };

  return {
    pendingCount: initialStoredJob ? 1 : 0,
    offlineCount: 0,
    activeProgress: initialStoredJob,
    activeToast: null,
    notifications: loadNotifications(),

    syncOfflineCount: async () => {
      const cnt = await countOfflineVoices();
      set({ offlineCount: cnt });
    },

    flushOfflineQueue: async () => {
      if (isFlushingOffline) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      isFlushingOffline = true;
      try {
        const queued = await listOfflineVoices();
        set({ offlineCount: queued.length });
        if (queued.length === 0) return;

        for (const item of queued) {
          if (typeof navigator !== 'undefined' && !navigator.onLine) break;
          await removeOfflineVoice(item.id);
          set((s) => ({ offlineCount: Math.max(0, s.offlineCount - 1) }));
          get().submitVoiceBlob(item.blob, item.timezone, item.weightKg);
        }
      } finally {
        isFlushingOffline = false;
        const remaining = await countOfflineVoices();
        set({ offlineCount: remaining });
      }
    },

    resumeActiveJobs: async () => {
      // 1. Immediately attach to any locally persisted voice job (handles reload while running or just finished)
      const stored = loadStoredVoiceJob();
      if (stored?.jobId && !watchingVoiceJobs.has(stored.jobId)) {
        // Already counted in initial state if activeProgress matches stored.jobId
        const isAlreadyCounted =
          get().pendingCount > 0 && get().activeProgress?.jobId === stored.jobId;
        void trackVoiceJob(stored.jobId, stored, isAlreadyCounted);
      }

      // 2. Query server for any active jobs (voice + daily_report) across devices / tabs
      let serverJobs: ServerReportJobPayload[] = [];
      try {
        const res = await apiRequest<{ jobs: ServerReportJobPayload[] }>('/api/ai/jobs/active');
        serverJobs = Array.isArray(res.jobs) ? res.jobs : [];
      } catch {
        // Offline or transient error — localStorage fallback above still handles recovery
      }

      for (const j of serverJobs) {
        if ((j.job_type === 'voice' || !j.job_type) && j.status === 'processing' && j.job_id) {
          if (!watchingVoiceJobs.has(j.job_id)) {
            void trackVoiceJob(
              j.job_id,
              {
                jobId: j.job_id,
                progress: j.progress ?? 15,
                nextCap: j.next_cap ?? 35,
                stageLabel: j.stage_label || 'Обрабатываю запись…',
                stepCurrent: j.step_current ?? 1,
                stepTotal: j.step_total ?? 4,
                startedAt: j.created_at_ms || Date.now(),
              },
              false,
            );
          }
        }
      }

      // 3. Hand off any daily_report active jobs to reportStore
      await useDailyReportStore.getState().resumeActiveReportJob(serverJobs);
    },

    dismissToast: () => {
      if (autoDismissTimer !== null) {
        window.clearTimeout(autoDismissTimer);
        autoDismissTimer = null;
      }
      set({ activeToast: null });
    },

    markAllRead: () => {
      set((state) => {
        const updated = state.notifications.map((n) => (n.read ? n : { ...n, read: true }));
        saveNotifications(updated);
        return { notifications: updated };
      });
    },

    clearNotifications: () => {
      saveNotifications([]);
      set({ notifications: [], activeToast: null });
    },

    submitVoiceBlob: (blob, timezone, weightKg) => {
      if (autoDismissTimer !== null) {
        window.clearTimeout(autoDismissTimer);
        autoDismissTimer = null;
      }

      // Offline-first: if offline right now, persist audio blob in IndexedDB and auto-send once online
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        void (async () => {
          try {
            await enqueueOfflineVoice(blob, timezone, weightKg);
            const cnt = await countOfflineVoices();
            set({ offlineCount: cnt });
            pushNotice({
              kind: 'clarify',
              title: 'Сохранено офлайн',
              detail: 'Отправим запись автоматически, когда появится интернет.',
            });
          } catch {
            pushNotice({
              kind: 'error',
              title: 'Нет сети',
              detail: 'Не удалось сохранить запись в офлайн-очередь.',
            });
          }
        })();
        return;
      }

      const jobStartedAt = Date.now();
      set((s) => ({
        pendingCount: s.pendingCount + 1,
        activeToast: null,
        activeProgress: {
          progress: 8,
          nextCap: 22,
          stageLabel: 'Отправляю аудио…',
          stepCurrent: 1,
          stepTotal: 4,
          startedAt: jobStartedAt,
        },
      }));

      void (async () => {
        let uploaded = false;
        try {
          const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
          const form = new FormData();
          form.append('audio', blob, `voice.${ext}`);
          form.append('timezone', timezone);
          form.append('weight_kg', String(weightKg));

          // 1. Upload audio -> returns 202 Accepted immediately
          const started = await apiRequest<JobStartResponse>('/api/ai/parse-voice', {
            method: 'POST',
            body: form,
          });
          uploaded = true;

          await trackVoiceJob(
            started.job_id,
            {
              jobId: started.job_id,
              progress: Math.max(12, started.progress ?? 12),
              nextCap: started.next_cap ?? 28,
              stageLabel: started.stage_label || 'Распознаю речь…',
              stepCurrent: started.step_current ?? 1,
              stepTotal: started.step_total ?? 4,
              startedAt: started.created_at_ms || jobStartedAt,
            },
            true,
          );
        } catch (err) {
          const isTransientNetwork =
            !uploaded &&
            (!(err instanceof ApiError) || err.status >= 502 || err.status === 0);
          if (isTransientNetwork) {
            try {
              await enqueueOfflineVoice(blob, timezone, weightKg);
              const cnt = await countOfflineVoices();
              set({ offlineCount: cnt });
              pushNotice({
                kind: 'clarify',
                title: 'Сохранено в очередь',
                detail: 'Нет связи с сервером — отправим автоматически, когда сеть вернётся.',
              });
            } catch {
              pushNotice({
                kind: 'error',
                title: 'Ошибка отправки',
                detail: err instanceof Error ? err.message : 'Нет связи с сервером',
              });
            }
          } else {
            pushNotice({
              kind: 'error',
              title: 'Ошибка отправки',
              detail: err instanceof Error ? err.message : 'Нет связи с сервером',
            });
          }

          if (!uploaded) {
            set((s) => {
              const nextPending = Math.max(0, s.pendingCount - 1);
              return {
                pendingCount: nextPending,
                activeProgress: nextPending === 0 ? null : s.activeProgress,
              };
            });
          }
        }
      })();
    },
  };
});
