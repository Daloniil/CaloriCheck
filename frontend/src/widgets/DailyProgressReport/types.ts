export type ReportPeriod = 7 | 14 | 30;

export interface DailyReportMetrics {
  report_date?: string;
  period_days?: number;
  daily_target_kcal?: number;
  protein_target_g?: number;
  logged_days?: number;
  days_logged_14d?: number;
  consistency_pct?: number;
  current_streak_days?: number;
  avg_kcal?: number;
  avg_kcal_14d?: number;
  median_kcal?: number;
  min_kcal?: number;
  max_kcal?: number;
  avg_delta_vs_target?: number;
  days_in_target?: number;
  days_over_target?: number;
  days_under_target?: number;
  avg_protein_g?: number;
  avg_protein_14d?: number;
  avg_fat_g?: number;
  avg_carbs_g?: number;
  protein_pct?: number;
  fat_pct?: number;
  carbs_pct?: number;
  days_hit_protein?: number;
  weekday_avg_kcal?: number;
  weekend_avg_kcal?: number;
  weekend_delta_kcal?: number;
  trend_kcal_delta?: number;
  trend_protein_delta?: number;
  workout_days?: number;
  total_burned_kcal?: number;
  avg_steps?: number;
  today_eaten_kcal?: number;
  today_protein_g?: number;
  today_burned_kcal?: number;
}

export interface DailyProReport {
  id: string;
  report_date: string;
  period_days: number;
  content: string;
  metrics?: DailyReportMetrics;
  created_at: string;
}

export interface DailyReportStatusResponse {
  is_pro: boolean;
  report_date: string;
  used_today: boolean;
  can_generate: boolean;
  report: DailyProReport | null;
}

export interface ActiveReportJob {
  jobId: string;
  periodDays: ReportPeriod;
  progress: number;
  nextCap: number;
  stageLabel: string;
  stepCurrent: number;
  stepTotal: number;
  startedAt: number;
}

export function getAvgKcal(m?: DailyReportMetrics): number {
  return m?.avg_kcal ?? m?.avg_kcal_14d ?? 0;
}

export function getAvgProtein(m?: DailyReportMetrics): number {
  return m?.avg_protein_g ?? m?.avg_protein_14d ?? 0;
}

export function getLoggedDays(m?: DailyReportMetrics): number {
  return m?.logged_days ?? m?.days_logged_14d ?? 0;
}

export function formatReportDate(iso: string): string {
  try {
    const [y, m, d] = iso.split('-').map(Number);
    return new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(new Date(y, m - 1, d));
  } catch {
    return iso;
  }
}

export function formatReportShortDate(iso: string): string {
  try {
    const [y, m, d] = iso.split('-').map(Number);
    return new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'short',
    }).format(new Date(y, m - 1, d));
  } catch {
    return iso;
  }
}
