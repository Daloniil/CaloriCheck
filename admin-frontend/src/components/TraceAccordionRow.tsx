import { useState } from 'react';
import {
  AlertCircle,
  Bell,
  Bot,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Database,
  FileJson,
  Loader2,
  Mic,
  ShieldCheck,
  Sparkles,
  Wrench,
  AudioLines,
} from 'lucide-react';
import { apiFetch, formatDuration, formatTime, type LLMTrace, type LLMTraceStep } from '../api';

interface TraceAccordionRowProps {
  trace: LLMTrace;
}

const STEP_META: Record<
  string,
  { label: string; color: string; bg: string; icon: typeof Bot }
> = {
  audio_received: { label: 'AUDIO', color: 'text-sky-400', bg: 'bg-sky-500/15 border-sky-500/30', icon: Mic },
  stt_whisper: { label: 'STT', color: 'text-indigo-400', bg: 'bg-indigo-500/15 border-indigo-500/30', icon: AudioLines },
  transcript_validate: { label: 'LAYER 1 · VALIDATE', color: 'text-teal-300', bg: 'bg-teal-500/15 border-teal-500/35', icon: Sparkles },
  llm_call: { label: 'LAYER 2 · LLM', color: 'text-emerald-400', bg: 'bg-emerald-500/15 border-emerald-500/30', icon: Bot },
  tool_call: { label: 'LAYER 2 · MCP', color: 'text-amber-400', bg: 'bg-amber-500/15 border-amber-500/30', icon: Wrench },
  llm_parse: { label: 'JSON', color: 'text-cyan-400', bg: 'bg-cyan-500/15 border-cyan-500/30', icon: FileJson },
  final_verify: { label: 'LAYER 3 · VERIFY', color: 'text-fuchsia-300', bg: 'bg-fuchsia-500/15 border-fuchsia-500/35', icon: ShieldCheck },
  diary_apply: { label: 'DIARY DB', color: 'text-emerald-300', bg: 'bg-emerald-500/15 border-emerald-500/30', icon: Database },
  web_push: { label: 'PUSH', color: 'text-violet-400', bg: 'bg-violet-500/15 border-violet-500/30', icon: Bell },
};

function StatusBadge({ status }: { status: string }) {
  if (status === 'done' || status === 'ok') {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-400">
        <CheckCircle2 className="h-3 w-3" />
        {status === 'done' ? 'Готово' : 'OK'}
      </span>
    );
  }
  if (status === 'processing') {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-400">
        <Loader2 className="h-3 w-3 animate-spin" />
        В работе
      </span>
    );
  }
  if (status === 'clarify' || status === 'warn') {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-400">
        <AlertCircle className="h-3 w-3" />
        {status === 'clarify' ? 'Уточнение' : 'WARN'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/15 px-2 py-0.5 text-[11px] font-semibold text-red-400">
      <AlertCircle className="h-3 w-3" />
      Ошибка
    </span>
  );
}

function isEmptyPayload(p: unknown): boolean {
  if (p == null) return true;
  if (typeof p === 'object' && !Array.isArray(p) && Object.keys(p as Record<string, unknown>).length === 0) {
    return true;
  }
  return false;
}

function JsonBlock({ title, data }: { title: string; data: unknown }) {
  const [copied, setCopied] = useState(false);
  if (isEmptyPayload(data)) return null;
  const formatted = JSON.stringify(data, null, 2);

  return (
    <div className="rounded-md border border-[#1f2636] bg-[#07090d] overflow-hidden">
      <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-[#1a202e] bg-[#0c1018]">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          {title}
        </span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(formatted);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
          className="inline-flex items-center gap-1 text-[10px] text-slate-400 hover:text-emerald-400"
        >
          <Copy className="h-3 w-3" />
          {copied ? 'Скопировано' : 'JSON'}
        </button>
      </div>
      <pre className="p-2.5 text-[11px] leading-relaxed font-mono text-slate-300 overflow-x-auto max-h-72 overflow-y-auto">
        {formatted}
      </pre>
    </div>
  );
}

function StepRow({ step, totalMs }: { step: LLMTraceStep; totalMs: number }) {
  const [expanded, setExpanded] = useState(
    step.step_type === 'transcript_validate' ||
      step.step_type === 'final_verify' ||
      step.step_type === 'tool_call' ||
      step.status === 'error',
  );
  const meta = STEP_META[step.step_type] ?? {
    label: step.step_type.toUpperCase(),
    color: 'text-slate-300',
    bg: 'bg-slate-500/15 border-slate-500/30',
    icon: Bot,
  };
  const Icon = meta.icon;
  const pct = totalMs > 0 ? Math.max(2, Math.min(100, Math.round((step.duration_ms / totalMs) * 100))) : 0;

  return (
    <div className="relative pl-6 pb-3 last:pb-0">
      {/* Vertical timeline connector */}
      <span className="absolute left-[11px] top-6 bottom-0 w-px bg-[#1f2636] last:hidden" />
      <span
        className={`absolute left-0 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border ${meta.bg} ${meta.color}`}
      >
        <Icon className="h-3 w-3" />
      </span>

      <div className="rounded-lg border border-[#1e2534] bg-[#0d111a] overflow-hidden">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-[#131926] transition-colors"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono text-[10px] text-slate-500 tabular-nums">
              #{step.step_order}
            </span>
            <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${meta.bg} ${meta.color}`}>
              {meta.label}
            </span>
            <span className="text-xs font-medium text-slate-100 truncate">{step.name}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {step.duration_ms > 0 && (
              <div className="hidden sm:flex items-center gap-2">
                <div className="w-20 h-1.5 rounded-full bg-[#1a2232] overflow-hidden">
                  <div
                    className={`h-full rounded-full ${step.status === 'error' ? 'bg-red-400' : 'bg-emerald-400'}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums w-16 text-right">
                  {formatDuration(step.duration_ms)}
                </span>
              </div>
            )}
            <StatusBadge status={step.status} />
            <ChevronDown
              className={`h-3.5 w-3.5 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
            />
          </div>
        </button>

        {expanded && (
          <div className="px-3 pb-3 pt-1 border-t border-[#182030] space-y-2.5">
            {step.error_text && (
              <div className="rounded border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-xs text-red-300 font-mono">
                {step.error_text}
              </div>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
              <JsonBlock title="Input" data={step.input_payload} />
              <JsonBlock title="Output" data={step.output_payload} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function TraceAccordionRow({ trace }: TraceAccordionRowProps) {
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState<LLMTraceStep[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next) {
      setLoading(true);
      setErr(null);
      try {
        const detail = await apiFetch<LLMTrace>(`/api/admin/traces/${trace.id}`);
        setSteps(detail.steps ?? []);
      } catch (e) {
        setErr(e instanceof Error ? e.message : 'Не удалось загрузить шаги');
      } finally {
        setLoading(false);
      }
    }
  };

  const summaryText =
    typeof trace.result_summary?.summary === 'string' ? trace.result_summary.summary : '';

  return (
    <div className="rounded-lg border border-[#1c2333] bg-[#10141c] overflow-hidden transition-colors hover:border-[#2a344a]">
      {/* Accordion Header Row */}
      <button
        type="button"
        onClick={() => void toggle()}
        className="w-full px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left"
      >
        <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-slate-400 mt-0.5 sm:mt-0 transition-transform duration-200 ${
              open ? 'rotate-180 text-emerald-400' : ''
            }`}
          />
          <StatusBadge status={trace.status} />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-slate-100 truncate">
              {trace.transcript ? `«${trace.transcript}»` : 'Обработка голосового сообщения...'}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
              <span className="font-mono">{formatTime(trace.started_at)}</span>
              {trace.username && <span className="text-sky-400">@{trace.username}</span>}
              {trace.model && <span className="font-mono text-slate-500">{trace.model}</span>}
              {summaryText && <span className="text-emerald-400 truncate max-w-md">{summaryText}</span>}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4 pl-7 sm:pl-0 shrink-0 tabular-nums">
          <span className="text-xs text-slate-400">
            Шагов: <strong className="text-slate-200">{trace.step_count}</strong>
          </span>
          <span className="inline-flex items-center gap-1 font-mono text-xs text-slate-300 w-20 justify-end">
            <Clock className="h-3.5 w-3.5 text-slate-500" />
            {trace.total_duration_ms > 0 ? formatDuration(trace.total_duration_ms) : '—'}
          </span>
        </div>
      </button>

      {/* Accordion Expanded Pipeline Body */}
      {open && (
        <div className="border-t border-[#1b2232] bg-[#0a0d14] px-4 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pb-2 border-b border-[#161c2a]">
            <div className="flex flex-wrap items-center gap-3 font-mono">
              <span>Trace ID: {trace.id}</span>
              <span>Job ID: {trace.job_id}</span>
            </div>
            <button
              type="button"
              onClick={async () => {
                setLoading(true);
                try {
                  const detail = await apiFetch<LLMTrace>(`/api/admin/traces/${trace.id}`);
                  setSteps(detail.steps ?? []);
                } finally {
                  setLoading(false);
                }
              }}
              className="text-emerald-400 hover:text-emerald-300 font-medium"
            >
              Обновить шаги
            </button>
          </div>

          {trace.error_text && (
            <div className="rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-300 font-mono">
              {trace.error_text}
            </div>
          )}

          {loading && !steps ? (
            <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              Загружаю шаги выполнения...
            </div>
          ) : err ? (
            <p className="text-xs text-red-400">{err}</p>
          ) : !steps || steps.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">Шаги ещё не записаны.</p>
          ) : (
            <div className="pt-1">
              {steps.map((step) => (
                <StepRow
                  key={step.id}
                  step={step}
                  totalMs={Math.max(trace.total_duration_ms, 1)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
