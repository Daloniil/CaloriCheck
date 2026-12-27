import { useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { formatDuration, formatTime, type ServiceLogEntry } from '../api';

interface LogsPanelProps {
  logs: ServiceLogEntry[];
  serviceFilter: string;
  levelFilter: string;
  search: string;
  onServiceChange: (v: string) => void;
  onLevelChange: (v: string) => void;
  onSearchChange: (v: string) => void;
}

const SERVICES = ['', 'api-gateway', 'auth-service', 'diary-service', 'ai-orchestrator'];
const LEVELS = ['', 'info', 'warn', 'error'];

function levelStyle(level: string): string {
  if (level === 'error') return 'border-red-500/30 bg-red-500/15 text-red-400';
  if (level === 'warn') return 'border-amber-500/30 bg-amber-500/15 text-amber-400';
  return 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400';
}

function statusStyle(code?: number): string {
  if (!code) return 'text-slate-500';
  if (code >= 500) return 'text-red-400';
  if (code >= 400) return 'text-amber-400';
  return 'text-emerald-400';
}

export function LogsPanel({
  logs,
  serviceFilter,
  levelFilter,
  search,
  onServiceChange,
  onLevelChange,
  onSearchChange,
}: LogsPanelProps) {
  const [openId, setOpenId] = useState<number | null>(null);

  return (
    <div className="space-y-3">
      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#1c2333] bg-[#10141c] p-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Поиск по сообщению, пути, trace ID..."
            className="w-full rounded-md border border-[#232c3f] bg-[#090b0f] pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
          />
        </div>

        <select
          value={serviceFilter}
          onChange={(e) => onServiceChange(e.target.value)}
          className="rounded-md border border-[#232c3f] bg-[#090b0f] px-2.5 py-1.5 text-xs text-slate-200 focus:border-emerald-500/60 focus:outline-none"
        >
          {SERVICES.map((s) => (
            <option key={s || 'all'} value={s}>
              {s || 'Все сервисы'}
            </option>
          ))}
        </select>

        <select
          value={levelFilter}
          onChange={(e) => onLevelChange(e.target.value)}
          className="rounded-md border border-[#232c3f] bg-[#090b0f] px-2.5 py-1.5 text-xs text-slate-200 focus:border-emerald-500/60 focus:outline-none"
        >
          {LEVELS.map((l) => (
            <option key={l || 'all'} value={l}>
              {l ? l.toUpperCase() : 'Все уровни'}
            </option>
          ))}
        </select>
      </div>

      {/* Log Stream */}
      <div className="rounded-lg border border-[#1c2333] bg-[#10141c] overflow-hidden divide-y divide-[#181f2e]">
        {logs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">Логов по выбранному фильтру нет.</div>
        ) : (
          logs.map((entry) => {
            const isOpen = openId === entry.id;
            const hasMeta =
              entry.metadata && Object.keys(entry.metadata).length > 0;
            return (
              <div key={entry.id} className="text-xs">
                <button
                  type="button"
                  onClick={() => setOpenId(isOpen ? null : entry.id)}
                  className="w-full px-3.5 py-2.5 flex flex-wrap items-center gap-2.5 text-left hover:bg-[#141a26] transition-colors"
                >
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums w-32 shrink-0">
                    {formatTime(entry.created_at)}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase w-12 text-center shrink-0 ${levelStyle(
                      entry.level,
                    )}`}
                  >
                    {entry.level}
                  </span>
                  <span className="rounded bg-[#1a2234] px-2 py-0.5 font-mono text-[11px] text-sky-300 shrink-0">
                    {entry.service}
                  </span>
                  <span className="text-slate-100 font-mono break-words flex-1 min-w-[200px] leading-relaxed">
                    {entry.message}
                  </span>
                  <div className="flex items-center gap-3 shrink-0 font-mono text-[11px] tabular-nums">
                    {entry.status_code ? (
                      <span className={statusStyle(entry.status_code)}>{entry.status_code}</span>
                    ) : null}
                    {entry.duration_ms ? (
                      <span className="text-slate-400">{formatDuration(entry.duration_ms)}</span>
                    ) : null}
                    <ChevronDown
                      className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </div>
                </button>

                {isOpen && (
                  <div className="px-4 py-3 bg-[#080b10] border-t border-[#181f2e] font-mono text-[11px] text-slate-300 space-y-1.5">
                    <div className="flex flex-wrap gap-4 text-slate-400">
                      {entry.method && <span>Method: {entry.method}</span>}
                      {entry.path && <span>Path: {entry.path}</span>}
                      {entry.user_id && <span>User ID: {entry.user_id}</span>}
                      {entry.trace_id && <span>Trace ID: {entry.trace_id}</span>}
                    </div>
                    {hasMeta && (
                      <pre className="p-2 rounded bg-[#0d111a] border border-[#1d2434] overflow-x-auto">
                        {JSON.stringify(entry.metadata, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
