export type AdminSection = 'traces' | 'users' | 'gifts';

export interface AdminSummary {
  traces_total: number;
  error_traces_24h: number;
  total_users: number;
  llm_disabled_users: number;
  active_gift_codes?: number;
}

export interface TraceStats {
  total: number;
  done: number;
  processing: number;
  clarify: number;
  error: number;
  avg_duration_ms: number;
  p95_duration_ms: number;
}

export interface UserStats {
  total_users: number;
  llm_enabled_count: number;
  llm_disabled_count: number;
  active_24h: number;
  active_7d: number;
}

export interface PaginatedTracesResponse {
  traces: LLMTrace[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface PaginatedUsersResponse {
  users: AdminUserItem[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface AdminUserItem {
  id: string;
  username: string;
  email?: string;
  name?: string;
  created_at: string;
  llm_enabled: boolean;
  llm_disabled_reason: string;
  llm_updated_at?: string;
  llm_banned_until?: string;
  llm_ban_reason: string;
  security_strikes_24h: number;
  is_pro: boolean;
  plan_source: 'admin' | 'subscription' | 'gift' | 'none';
  plan_status: string;
  plan_provider: string;
  plan_ends_at?: string | null;
  plan_is_lifetime: boolean;
  has_active_stripe: boolean;
  age: number;
  height_cm: number;
  weight_kg: number;
  sex: string;
  activity_level: string;
  goal_deficit_kcal: number;
  timezone: string;
  meals_count: number;
  workouts_count: number;
  llm_total_requests: number;
  llm_done_requests: number;
  llm_error_requests: number;
  llm_avg_duration_ms: number;
  active_sessions: number;
  last_llm_at?: string;
  last_meal_at?: string;
  last_active_at?: string;
}

export interface GiftCodeItem {
  id: string;
  code: string;
  duration_days: number;
  max_uses: number;
  used_count: number;
  campaign_tag: string;
  expires_at?: string | null;
  is_revoked: boolean;
  status: 'active' | 'redeemed' | 'expired' | 'revoked';
  created_by_admin: string;
  created_at: string;
  redeemed_by?: string;
  redeemed_at?: string | null;
}

export interface GiftCodesResponse {
  codes: GiftCodeItem[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
  stats: {
    active: number;
    redeemed: number;
    expired: number;
    revoked: number;
  };
}

export interface EntitlementHistoryItem {
  id: string;
  source: string;
  starts_at: string;
  ends_at?: string | null;
  is_lifetime: boolean;
  granted_by_admin: string;
  reason: string;
  revoked_at?: string | null;
  created_at: string;
}

export interface AdminAuditLogItem {
  id: number;
  admin_actor: string;
  action: string;
  target_user_id?: string | null;
  target_label: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface UserEntitlementsResponse {
  entitlement: {
    is_pro: boolean;
    source: string;
    provider: string;
    status: string;
    ends_at?: string | null;
    is_lifetime: boolean;
    has_active_stripe: boolean;
    admin_grant_reason?: string;
  };
  history: EntitlementHistoryItem[];
  audit_logs: AdminAuditLogItem[];
}

export interface LLMTraceStep {
  id: number;
  trace_id: string;
  step_order: number;
  step_type: string;
  name: string;
  status: string;
  started_at: string;
  duration_ms: number;
  input_payload: unknown;
  output_payload: unknown;
  error_text?: string;
}

export interface LLMTrace {
  id: string;
  job_id: string;
  user_id: string;
  username: string;
  status: 'processing' | 'done' | 'clarify' | 'error';
  transcript: string;
  model: string;
  started_at: string;
  finished_at?: string;
  total_duration_ms: number;
  step_count: number;
  error_text?: string;
  result_summary?: Record<string, unknown>;
  steps?: LLMTraceStep[];
}

const TOKEN_KEY = 'caloricheck_admin_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, { ...init, headers });
  if (res.status === 401 || res.status === 403) {
    setToken(null);
    throw new Error('UNAUTHORIZED');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export function formatDuration(ms: number): string {
  if (!ms || ms < 0) return '0 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTime(iso?: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function formatDateShort(iso?: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function isUserTempBanned(user: Pick<AdminUserItem, 'llm_banned_until'>): boolean {
  if (!user.llm_banned_until) return false;
  const ts = Date.parse(user.llm_banned_until);
  return !Number.isNaN(ts) && ts > Date.now();
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return 'никогда';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diffMs) || diffMs < 0) return 'только что';
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return `${sec} сек назад`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} мин назад`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs} ч назад`;
  const days = Math.floor(hrs / 24);
  return `${days} д назад`;
}
