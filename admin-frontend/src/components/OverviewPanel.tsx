import { Activity, AlertTriangle, CheckCircle2, Clock, Cpu, Server } from 'lucide-react';
import { formatDuration, type OverviewData } from '../api';

export function OverviewPanel({ data }: { data: OverviewData | null }) {
  if (!data) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-24 rounded-lg border border-[#1c2333] bg-[#10141c] animate-pulse" />
        ))}
      </div>
    );
  }

  const s = data.stats_24h;
  const successRate =
    s.total_traces > 0 ? Math.round((s.done_traces / s.total_traces) * 100) : 100;

  return (
    <div className="space-y-4">
      {/* 24h KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>LLM запросов (24ч)</span>
            <Cpu className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-bold tabular-nums text-slate-100">{s.total_traces}</div>
          <p className="text-[11px] text-slate-500">
            Успешно: {s.done_traces} ({successRate}%)
          </p>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Среднее время LLM</span>
            <Clock className="h-4 w-4 text-sky-400" />
          </div>
          <div className="text-2xl font-bold tabular-nums text-slate-100">
            {formatDuration(s.avg_duration_ms)}
          </div>
          <p className="text-[11px] text-slate-500">В работе сейчас: {s.processing_traces}</p>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Событий в логах (24ч)</span>
            <Activity className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="text-2xl font-bold tabular-nums text-slate-100">{s.total_logs}</div>
          <p className="text-[11px] text-slate-500">Все микросервисы</p>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Ошибок (24ч)</span>
            <AlertTriangle
              className={`h-4 w-4 ${s.error_logs + s.error_traces > 0 ? 'text-red-400' : 'text-emerald-400'}`}
            />
          </div>
          <div
            className={`text-2xl font-bold tabular-nums ${
              s.error_logs + s.error_traces > 0 ? 'text-red-400' : 'text-emerald-400'
            }`}
          >
            {s.error_logs + s.error_traces}
          </div>
          <p className="text-[11px] text-slate-500">
            LLM: {s.error_traces} · HTTP/сервисы: {s.error_logs}
          </p>
        </div>
      </div>

      {/* Live Microservice Health Grid */}
      <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Server className="h-4 w-4 text-emerald-400" />
          Статус микросервисов
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {data.services.map((svc) => (
            <div
              key={svc.name}
              className="rounded-md border border-[#1f2738] bg-[#0a0d14] p-3 flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <p className="font-mono text-xs font-semibold text-slate-200 truncate">{svc.name}</p>
                <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                  {svc.latency_ms} ms
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold border ${
                  svc.status === 'up'
                    ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-400'
                    : 'border-red-500/30 bg-red-500/15 text-red-400'
                }`}
              >
                <CheckCircle2 className="h-3 w-3" />
                {svc.status.toUpperCase()}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
