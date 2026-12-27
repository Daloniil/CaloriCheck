import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Cpu,
  LogOut,
  RefreshCw,
  ScrollText,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  apiFetch,
  getToken,
  setToken,
  type LLMTrace,
  type OverviewData,
  type ServiceLogEntry,
} from './api';
import { TraceAccordionRow } from './components/TraceAccordionRow';
import { LogsPanel } from './components/LogsPanel';
import { OverviewPanel } from './components/OverviewPanel';

type Tab = 'traces' | 'logs' | 'overview';

function LoginView({ onSuccess }: { onSuccess: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Неверный логин или пароль');
      }
      setToken(data.access_token);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка входа');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-[#090b0f]">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-xl border border-[#1c2333] bg-[#10141c] p-6 space-y-4"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-emerald-500/35 bg-emerald-500/15 text-emerald-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-slate-100">CaloriCheck Admin</h1>
            <p className="text-xs text-slate-400">Observability · Logs · LLM Traces</p>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Логин</label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Логин администратора"
              className="w-full rounded-md border border-[#232c3f] bg-[#090b0f] px-3 py-2 text-sm text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Пароль</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-md border border-[#232c3f] bg-[#090b0f] px-3 py-2 text-sm text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
        </div>

        {error && (
          <p className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-emerald-500 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60 transition-colors"
        >
          {busy ? 'Вход...' : 'Войти в админку'}
        </button>
      </form>
    </div>
  );
}

export function App() {
  const [authed, setAuthed] = useState(() => Boolean(getToken()));
  const [tab, setTab] = useState<Tab>('traces');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [traces, setTraces] = useState<LLMTrace[]>([]);
  const [traceStatus, setTraceStatus] = useState('');
  const [traceSearch, setTraceSearch] = useState('');

  const [logs, setLogs] = useState<ServiceLogEntry[]>([]);
  const [logService, setLogService] = useState('');
  const [logLevel, setLogLevel] = useState('');
  const [logSearch, setLogSearch] = useState('');

  const loadData = useCallback(async () => {
    if (!authed) return;
    setRefreshing(true);
    try {
      const traceQs = new URLSearchParams({ limit: '50' });
      if (traceStatus) traceQs.set('status', traceStatus);
      if (traceSearch) traceQs.set('q', traceSearch);

      const logQs = new URLSearchParams({ limit: '150' });
      if (logService) logQs.set('service', logService);
      if (logLevel) logQs.set('level', logLevel);
      if (logSearch) logQs.set('q', logSearch);

      const [ov, tr, lg] = await Promise.all([
        apiFetch<OverviewData>('/api/admin/overview'),
        apiFetch<{ traces: LLMTrace[] }>(`/api/admin/traces?${traceQs.toString()}`),
        apiFetch<{ logs: ServiceLogEntry[] }>(`/api/admin/logs?${logQs.toString()}`),
      ]);
      setOverview(ov);
      setTraces(tr.traces);
      setLogs(lg.logs);
    } catch (e) {
      if (e instanceof Error && e.message === 'UNAUTHORIZED') {
        setAuthed(false);
      }
    } finally {
      setRefreshing(false);
    }
  }, [authed, traceStatus, traceSearch, logService, logLevel, logSearch]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!authed || !autoRefresh) return;
    const id = window.setInterval(() => void loadData(), 5000);
    return () => window.clearInterval(id);
  }, [authed, autoRefresh, loadData]);

  if (!authed) {
    return <LoginView onSuccess={() => setAuthed(true)} />;
  }

  return (
    <div className="min-h-screen bg-[#090b0f] text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#1c2333] bg-[#090b0f]/90 backdrop-blur-md">
        <div className="mx-auto max-w-6xl px-4 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/35 bg-emerald-500/15 text-emerald-400">
              <Cpu className="h-4 w-4" />
            </div>
            <div>
              <span className="text-sm font-semibold tracking-tight text-slate-100">
                CaloriCheck Observability
              </span>
              <span className="hidden sm:inline-block ml-2 rounded bg-[#141a26] px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                ADMIN
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                autoRefresh
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
                  : 'border-[#232c3f] bg-[#10141c] text-slate-400'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
                }`}
              />
              Live 5s
            </button>

            <button
              type="button"
              onClick={() => void loadData()}
              aria-label="Обновить"
              className="inline-flex items-center gap-1.5 rounded-md border border-[#232c3f] bg-[#10141c] px-2.5 py-1.5 text-xs text-slate-300 hover:border-emerald-500/40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-emerald-400' : ''}`} />
              <span className="hidden sm:inline">Обновить</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setToken(null);
                setAuthed(false);
              }}
              aria-label="Выйти"
              className="inline-flex items-center gap-1 rounded-md border border-[#232c3f] bg-[#10141c] px-2.5 py-1.5 text-xs text-slate-400 hover:text-red-400"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-5 space-y-5">
        {/* Tabs */}
        <nav className="flex items-center gap-1.5 border-b border-[#1c2333] pb-3">
          {(
            [
              { id: 'traces', label: 'LLM Трейсы', icon: Cpu, count: traces.length },
              { id: 'logs', label: 'Логи сервисов', icon: ScrollText, count: logs.length },
              { id: 'overview', label: 'Система', icon: Activity },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/35'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#10141c] border border-transparent'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
                {'count' in item && (
                  <span className="rounded bg-[#090b0f] px-1.5 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Tab Content */}
        {tab === 'traces' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl border border-[#1d2536] bg-[#10141d] p-3.5">
              <div className="relative flex-1">
                <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={traceSearch}
                  onChange={(e) => setTraceSearch(e.target.value)}
                  placeholder="Поиск по тексту пользователя, логину или Job ID..."
                  className="w-full rounded-lg border border-[#253047] bg-[#090b0f] pl-9 pr-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { value: '', label: 'Все' },
                    { value: 'done', label: 'Готово' },
                    { value: 'processing', label: 'В работе' },
                    { value: 'clarify', label: 'Уточнение' },
                    { value: 'error', label: 'Ошибки' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value || 'all'}
                    type="button"
                    onClick={() => setTraceStatus(opt.value)}
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors border ${
                      traceStatus === opt.value
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-[#232d42] bg-[#0a0d14] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {traces.length === 0 ? (
              <div className="rounded-xl border border-[#1d2536] bg-[#10141d] p-12 text-center space-y-1.5">
                <p className="text-sm font-semibold text-slate-200">Трейсов пока нет</p>
                <p className="text-xs text-slate-400">
                  Надиктуй что-нибудь в CaloriCheck — полный текст и каждый шаг LLM появятся здесь автоматически.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {traces.map((t) => (
                  <TraceAccordionRow key={t.id} trace={t} />
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'logs' && (
          <LogsPanel
            logs={logs}
            serviceFilter={logService}
            levelFilter={logLevel}
            search={logSearch}
            onServiceChange={setLogService}
            onLevelChange={setLogLevel}
            onSearchChange={setLogSearch}
          />
        )}

        {tab === 'overview' && <OverviewPanel data={overview} />}
      </main>
    </div>
  );
}
