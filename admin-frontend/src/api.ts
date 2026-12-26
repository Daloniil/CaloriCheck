export interface ServiceHealthItem {
  name: string;
  status: 'up' | 'degraded' | 'down';
  latency_ms: number;
  detail?: string;
}

export interface OverviewData {
  services: ServiceHealthItem[];
  stats_24h: {
    total_traces: number;
    done_traces: number;
    error_traces: number;
    processing_traces: number;
    avg_duration_ms: number;
    total_logs: number;
    error_logs: number;
  };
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

export interface ServiceLogEntry {
  id: number;
  created_at: string;
  service: string;
  level: string;
  message: string;
  method?: string;
  path?: string;
  status_code?: number;
  duration_ms?: number;
  user_id?: string;
  trace_id?: string;
  metadata?: Record<string, unknown>;
}

const TOKEN_KEY = 'caloricheck_admin_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY) || localStorage.getItem('caloricheck_token');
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
  if (res.status === 401) {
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
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTime(iso: string): string {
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
