import { create } from 'zustand';
import { apiRequest } from '@/shared/api/client';
import { useDiaryStore, type AIParsedDraft } from '@/entities/diary/model/store';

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
  progress: number;
  nextCap: number;
  stageLabel: string;
  stepCurrent: number;
  stepTotal: number;
  startedAt: number;
}

interface JobStartResponse {
  job_id: string;
  status: 'processing';
  progress?: number;
  next_cap?: number;
  stage_label?: string;
  step_current?: number;
  step_total?: number;
}

interface JobPollResponse {
  job_id: string;
  status: 'processing' | 'done' | 'clarify' | 'error';
  progress?: number;
  next_cap?: number;
  stage_label?: string;
  step_current?: number;
  step_total?: number;
  entry_date?: string;
  summary?: string;
  detail?: string;
  transcript?: string;
  result?: AIParsedDraft;
}

interface VoiceQueueState {
  pendingCount: number;
  activeProgress: ActiveJobProgress | null;
  activeToast: NotificationItem | null;
  notifications: NotificationItem[];
  submitVoiceBlob: (blob: Blob, timezone: string, weightKg: number) => void;
  dismissToast: () => void;
  markAllRead: () => void;
  clearNotifications: () => void;
}

const STORAGE_KEY = 'caloricheck_notifications_v1';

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

let autoDismissTimer: number | null = null;

export const useVoiceQueueStore = create<VoiceQueueState>((set) => ({
  pendingCount: 0,
  activeProgress: null,
  activeToast: null,
  notifications: loadNotifications(),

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

    const jobStartedAt = Date.now();
    set((s) => ({
      pendingCount: s.pendingCount + 1,
      activeToast: null,
      activeProgress: {
        progress: 5,
        nextCap: 14,
        stageLabel: 'Отправляю аудио…',
        stepCurrent: 1,
        stepTotal: 6,
        startedAt: jobStartedAt,
      },
    }));

    void (async () => {
      const pushNotice = (item: Omit<NotificationItem, 'id' | 'createdAt' | 'read'>) => {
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

      try {
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        const form = new FormData();
        form.append('audio', blob, `voice.${ext}`);
        form.append('timezone', timezone);
        form.append('weight_kg', String(weightKg));

        // 1. Upload audio -> returns 202 Accepted immediately (< 1s, never times out on mobile/Cloudflare)
        const started = await apiRequest<JobStartResponse>('/api/ai/parse-voice', {
          method: 'POST',
          body: form,
        });

        set((s) => ({
          activeProgress: {
            progress: Math.max(s.activeProgress?.progress ?? 5, started.progress ?? 10),
            nextCap: started.next_cap ?? 20,
            stageLabel: started.stage_label || 'Распознаю речь…',
            stepCurrent: started.step_current ?? 1,
            stepTotal: started.step_total ?? 6,
            startedAt: jobStartedAt,
          },
        }));

        // 2. Poll lightweight job status every 2s (up to 3 minutes, tolerating brief network blips)
        let consecutiveErrors = 0;
        for (let attempt = 0; attempt < 90; attempt++) {
          await sleep(2000);
          try {
            const job = await apiRequest<JobPollResponse>(`/api/ai/jobs/${started.job_id}`);
            consecutiveErrors = 0;

            if (job.status === 'processing') {
              set((s) => ({
                activeProgress: {
                  progress: Math.max(s.activeProgress?.progress ?? 8, job.progress ?? 12),
                  nextCap: job.next_cap ?? Math.min(98, (job.progress ?? 12) + 12),
                  stageLabel: job.stage_label || s.activeProgress?.stageLabel || 'Обрабатываю…',
                  stepCurrent: job.step_current ?? s.activeProgress?.stepCurrent ?? 2,
                  stepTotal: job.step_total ?? 6,
                  startedAt: jobStartedAt,
                },
              }));
              continue;
            }

            if (job.status === 'done') {
              const diary = useDiaryStore.getState();
              const targetDate = job.entry_date || diary.selectedDate;
              diary.setSelectedDate(targetDate);
              await diary.fetchDay(targetDate);
              pushNotice({
                kind: 'done',
                title: 'Добавлено',
                detail: job.summary || 'Дневник обновлён',
                entryDate: targetDate,
              });
              return;
            }

            if (job.status === 'clarify') {
              pushNotice({
                kind: 'clarify',
                title: 'Нужно уточнение',
                detail: job.detail || 'Не удалось распознать продукты',
                entryDate: job.entry_date,
                draft: job.result,
              });
              return;
            }

            pushNotice({
              kind: 'error',
              title: 'Ошибка обработки',
              detail: job.detail || 'Не удалось обработать запись',
            });
            return;
          } catch (pollErr) {
            consecutiveErrors++;
            if (consecutiveErrors >= 5) {
              throw pollErr;
            }
          }
        }

        pushNotice({
          kind: 'error',
          title: 'Превышено время ожидания',
          detail: 'Сервер обрабатывает запись слишком долго. Проверь дневник через минуту.',
        });
      } catch (err) {
        pushNotice({
          kind: 'error',
          title: 'Ошибка отправки',
          detail: err instanceof Error ? err.message : 'Нет связи с сервером',
        });
      } finally {
        set((s) => {
          const nextPending = Math.max(0, s.pendingCount - 1);
          return {
            pendingCount: nextPending,
            activeProgress: nextPending === 0 ? null : s.activeProgress,
          };
        });
      }
    })();
  },
}));
