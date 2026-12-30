import { create } from 'zustand';
import { ApiError, apiRequest } from '@/shared/api/client';
import { todayISO } from '@/shared/lib/dates';
import type {
  ActiveReportJob,
  DailyProReport,
  DailyReportStatusResponse,
  ReportPeriod,
} from '@/widgets/DailyProgressReport/types';

export interface ServerReportJobPayload {
  job_id: string;
  job_type?: string;
  status: 'processing' | 'done' | 'clarify' | 'error';
  period_days?: number;
  progress?: number;
  next_cap?: number;
  stage_label?: string;
  step_current?: number;
  step_total?: number;
  summary?: string;
  detail?: string;
  created_at_ms?: number;
  result?: {
    report?: DailyProReport | null;
    period_days?: number;
  };
}

interface DailyReportState {
  todayReport: DailyProReport | null;
  journal: DailyProReport[];
  usedToday: boolean;
  activeJob: ActiveReportJob | null;
  justFinishedReport: DailyProReport | null;
  error: string | null;
  loadStatusAndJournal: (today?: string) => Promise<void>;
  startReportGeneration: (timezone: string, periodDays: ReportPeriod) => Promise<void>;
  resumeActiveReportJob: (serverJobs?: ServerReportJobPayload[]) => Promise<void>;
  clearJustFinished: () => void;
  clearError: () => void;
}

const REPORT_JOB_STORAGE_KEY = 'caloricheck_active_report_job_v1';
const MAX_STALE_MS = 5 * 60 * 1000;

function loadStoredReportJob(): ActiveReportJob | null {
  try {
    const raw = localStorage.getItem(REPORT_JOB_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveReportJob;
    if (!parsed?.jobId || typeof parsed.startedAt !== 'number') return null;
    if (Date.now() - parsed.startedAt > MAX_STALE_MS) {
      localStorage.removeItem(REPORT_JOB_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredReportJob(job: ActiveReportJob | null): void {
  try {
    if (!job) {
      localStorage.removeItem(REPORT_JOB_STORAGE_KEY);
    } else {
      localStorage.setItem(REPORT_JOB_STORAGE_KEY, JSON.stringify(job));
    }
  } catch {
    // Ignore storage errors
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function normalizePeriod(val: unknown, fallback: ReportPeriod = 14): ReportPeriod {
  return val === 7 || val === 14 || val === 30 ? val : fallback;
}

const watchingReportJobs = new Set<string>();

export const useDailyReportStore = create<DailyReportState>((set, get) => {
  const trackReportJob = (initialJob: ActiveReportJob) => {
    if (watchingReportJobs.has(initialJob.jobId)) return;
    watchingReportJobs.add(initialJob.jobId);

    saveStoredReportJob(initialJob);
    set({ activeJob: initialJob, error: null });

    void (async () => {
      try {
        const handleUpdate = async (job: ServerReportJobPayload): Promise<boolean> => {
          if (job.status === 'processing') {
            set((s) => {
              const prev = s.activeJob ?? initialJob;
              const nextJob: ActiveReportJob = {
                jobId: initialJob.jobId,
                periodDays: normalizePeriod(
                  job.period_days ?? job.result?.period_days,
                  prev.periodDays,
                ),
                progress: Math.max(prev.progress, job.progress ?? 12),
                nextCap: job.next_cap ?? Math.min(98, (job.progress ?? 12) + 15),
                stageLabel: job.stage_label || prev.stageLabel || 'Формирую разбор…',
                stepCurrent: job.step_current ?? prev.stepCurrent ?? 1,
                stepTotal: job.step_total ?? 4,
                startedAt: job.created_at_ms || prev.startedAt,
              };
              saveStoredReportJob(nextJob);
              return { activeJob: nextJob };
            });
            return false;
          }

          if (job.status === 'done') {
            const report = job.result?.report ?? null;
            saveStoredReportJob(null);
            if (report) {
              set((s) => ({
                activeJob: null,
                todayReport: report,
                usedToday: true,
                journal: [report, ...s.journal.filter((r) => r.id !== report.id)],
                justFinishedReport: report,
                error: null,
              }));
            } else {
              set({ activeJob: null, error: null });
              await get().loadStatusAndJournal();
            }
            return true;
          }

          // error or clarify
          saveStoredReportJob(null);
          set({
            activeJob: null,
            error: job.detail || 'Не удалось сформировать разбор питания',
          });
          return true;
        };

        // 1. Prefer real-time SSE stream
        try {
          const tok = localStorage.getItem('caloricheck_token');
          const sseResp = await fetch(`/api/ai/jobs/${initialJob.jobId}/stream`, {
            headers: tok ? { Authorization: `Bearer ${tok}` } : {},
          });
          if (sseResp.status === 404) {
            saveStoredReportJob(null);
            set({ activeJob: null });
            await get().loadStatusAndJournal();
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
                  const job = JSON.parse(line.slice(6)) as ServerReportJobPayload;
                  if (await handleUpdate(job)) {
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
          // Fall back to polling
        }

        // 2. Fallback polling every 1.5s
        let consecutiveErrors = 0;
        for (let attempt = 0; attempt < 90; attempt++) {
          try {
            const job = await apiRequest<ServerReportJobPayload>(
              `/api/ai/jobs/${initialJob.jobId}`,
            );
            consecutiveErrors = 0;
            if (await handleUpdate(job)) return;
          } catch (pollErr) {
            if (pollErr instanceof ApiError && pollErr.status === 404) {
              saveStoredReportJob(null);
              set({ activeJob: null });
              await get().loadStatusAndJournal();
              return;
            }
            consecutiveErrors++;
            if (consecutiveErrors >= 5) {
              throw pollErr;
            }
          }
          await sleep(1500);
        }

        saveStoredReportJob(null);
        set({
          activeJob: null,
          error: 'Превышено время ожидания формирования отчёта. Проверь журнал через минуту.',
        });
      } catch (err) {
        saveStoredReportJob(null);
        set({
          activeJob: null,
          error: err instanceof Error ? err.message : 'Не удалось сформировать разбор',
        });
      } finally {
        watchingReportJobs.delete(initialJob.jobId);
      }
    })();
  };

  return {
    todayReport: null,
    journal: [],
    usedToday: false,
    activeJob: loadStoredReportJob(),
    justFinishedReport: null,
    error: null,

    clearJustFinished: () => set({ justFinishedReport: null }),
    clearError: () => set({ error: null }),

    loadStatusAndJournal: async (today = todayISO()) => {
      try {
        const [statusRes, listRes] = await Promise.all([
          apiRequest<DailyReportStatusResponse>(
            `/api/coach/daily-report?date=${encodeURIComponent(today)}`,
          ),
          apiRequest<{ reports: DailyProReport[] }>('/api/coach/daily-reports?limit=30'),
        ]);
        set({
          todayReport: statusRes.report,
          usedToday: statusRes.used_today,
          journal: listRes.reports || [],
        });
      } catch {
        // Silent
      }
    },

    startReportGeneration: async (timezone, periodDays) => {
      if (get().activeJob) return;
      const startedAt = Date.now();
      const optimistic: ActiveReportJob = {
        jobId: '',
        periodDays,
        progress: 8,
        nextCap: 24,
        stageLabel: 'Запускаю анализ…',
        stepCurrent: 1,
        stepTotal: 4,
        startedAt,
      };
      set({ activeJob: optimistic, error: null });

      try {
        const res = await apiRequest<
          ServerReportJobPayload & { report?: DailyProReport }
        >('/api/ai/coach/daily-report', {
          method: 'POST',
          body: JSON.stringify({ timezone, period_days: periodDays }),
        });

        // Backwards-compatible synchronous response fallback
        if (res.report && !res.job_id) {
          saveStoredReportJob(null);
          set((s) => ({
            activeJob: null,
            todayReport: res.report!,
            usedToday: true,
            journal: [res.report!, ...s.journal.filter((r) => r.id !== res.report!.id)],
            justFinishedReport: res.report!,
          }));
          return;
        }

        if (!res.job_id) {
          throw new Error('Некорректный ответ сервера');
        }

        const job: ActiveReportJob = {
          jobId: res.job_id,
          periodDays: normalizePeriod(res.period_days, periodDays),
          progress: Math.max(10, res.progress ?? 10),
          nextCap: res.next_cap ?? 28,
          stageLabel: res.stage_label || 'Собираю историю дневника…',
          stepCurrent: res.step_current ?? 1,
          stepTotal: res.step_total ?? 4,
          startedAt: res.created_at_ms || startedAt,
        };
        trackReportJob(job);
      } catch (err) {
        saveStoredReportJob(null);
        set({
          activeJob: null,
          error: err instanceof Error ? err.message : 'Не удалось сформировать разбор',
        });
      }
    },

    resumeActiveReportJob: async (serverJobs) => {
      // 1. Check server-discovered active report job first
      const serverReportJob = serverJobs?.find(
        (j) => j.job_type === 'daily_report' && j.status === 'processing' && j.job_id,
      );
      if (serverReportJob) {
        trackReportJob({
          jobId: serverReportJob.job_id,
          periodDays: normalizePeriod(
            serverReportJob.period_days ?? serverReportJob.result?.period_days,
            14,
          ),
          progress: serverReportJob.progress ?? 15,
          nextCap: serverReportJob.next_cap ?? 35,
          stageLabel: serverReportJob.stage_label || 'AI формирует разбор питания…',
          stepCurrent: serverReportJob.step_current ?? 1,
          stepTotal: serverReportJob.step_total ?? 4,
          startedAt: serverReportJob.created_at_ms || Date.now(),
        });
        return;
      }

      // 2. Otherwise check persisted localStorage job (may still be processing or just finished while away)
      const stored = loadStoredReportJob();
      if (stored && stored.jobId) {
        trackReportJob(stored);
      }
    },
  };
});
