import { AlertTriangle, CheckCircle2, Clock, Cpu, Search, X } from 'lucide-react';
import { formatDuration, type LLMTrace, type TraceStats } from '../../api';
import { PaginationBar } from '../Common/PaginationBar';
import { TraceAccordionRow } from '../TraceAccordionRow';

interface TracesPageProps {
  traces: LLMTrace[];
  stats: TraceStats | null;
  total: number;
  limit: number;
  offset: number;
  loading: boolean;
  status: string;
  search: string;
  userIdFilter: string;
  usernameFilter?: string;
  onStatusChange: (v: string) => void;
  onSearchChange: (v: string) => void;
  onClearUserFilter: () => void;
  onPageChange: (nextOffset: number) => void;
  onLimitChange: (nextLimit: number) => void;
}

export function TracesPage({
  traces,
  stats,
  total,
  limit,
  offset,
  loading,
  status,
  search,
  userIdFilter,
  usernameFilter,
  onStatusChange,
  onSearchChange,
  onClearUserFilter,
  onPageChange,
  onLimitChange,
}: TracesPageProps) {
  return (
    <div className="space-y-5">
      {/* Server-calculated Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-5 flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-400">Всего трейсов</p>
            <p className="text-3xl font-bold tabular-nums text-slate-100 leading-none">
              {stats ? stats.total.toLocaleString('ru-RU') : '—'}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
            <Cpu className="h-5 w-5" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-5 flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-400">Успешных</p>
            <p className="text-3xl font-bold tabular-nums text-emerald-400 leading-none">
              {stats ? stats.done.toLocaleString('ru-RU') : '—'}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
            <CheckCircle2 className="h-5 w-5" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-5 flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-400">С ошибкой</p>
            <p
              className={`text-3xl font-bold tabular-nums leading-none ${
                (stats?.error ?? 0) > 0 ? 'text-red-400' : 'text-slate-300'
              }`}
            >
              {stats ? stats.error.toLocaleString('ru-RU') : '—'}
            </p>
          </div>
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
              (stats?.error ?? 0) > 0
                ? 'border-red-500/30 bg-red-500/10 text-red-400'
                : 'border-[#232c3f] bg-[#0a0d14] text-slate-500'
            }`}
          >
            <AlertTriangle className="h-5 w-5" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-5 flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-400">Длительность (avg / p95)</p>
            <p className="text-3xl font-bold tabular-nums text-sky-300 leading-none">
              {stats ? formatDuration(stats.avg_duration_ms) : '—'}
            </p>
            {stats && stats.p95_duration_ms > 0 && (
              <p className="text-xs font-mono text-slate-400 tabular-nums">
                p95: {formatDuration(stats.p95_duration_ms)}
              </p>
            )}
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-sky-500/25 bg-sky-500/10 text-sky-400">
            <Clock className="h-5 w-5" />
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-3 rounded-lg border border-[#1d2536] bg-[#10141d] p-4">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Поиск по трейсам"
            placeholder="Поиск по тексту пользователя, логину или Job ID..."
            className="h-10 w-full rounded-lg border border-[#253047] bg-[#090b0f] pl-10 pr-9 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Очистить поиск"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-[#171f30] hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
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
              onClick={() => onStatusChange(opt.value)}
              className={`h-10 rounded-lg px-3.5 text-xs font-medium transition-colors border ${
                status === opt.value
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#232d42] bg-[#0a0d14] text-slate-300 hover:border-[#32405e] hover:text-slate-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Active user filter banner */}
      {userIdFilter && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          <span>
            Фильтр по пользователю:{' '}
            <strong className="font-mono text-emerald-300">
              {usernameFilter || userIdFilter}
            </strong>
          </span>
          <button
            type="button"
            onClick={onClearUserFilter}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium bg-[#090b0f]/70 text-slate-200 hover:text-white transition-colors"
          >
            <X className="h-3.5 w-3.5" />
            Сбросить
          </button>
        </div>
      )}

      {/* Trace Accordion List */}
      {loading && traces.length === 0 ? (
        <div className="space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-20 rounded-xl border border-[#1d2536] bg-[#10141d] animate-pulse"
            />
          ))}
        </div>
      ) : traces.length === 0 ? (
        <div className="rounded-xl border border-[#1d2536] bg-[#10141d] p-12 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-200">Трейсов не найдено</p>
          <p className="text-xs text-slate-400">
            Попробуй ослабить фильтры или отправь голосовой/текстовый запрос в CaloriCheck.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {traces.map((t) => (
            <TraceAccordionRow key={t.id} trace={t} />
          ))}
        </div>
      )}

      <PaginationBar
        total={total}
        limit={limit}
        offset={offset}
        loading={loading}
        pageSizeOptions={[15, 25, 50, 100]}
        onPageChange={onPageChange}
        onLimitChange={onLimitChange}
      />
    </div>
  );
}
