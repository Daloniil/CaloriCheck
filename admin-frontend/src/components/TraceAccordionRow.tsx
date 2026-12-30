import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  AudioLines,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Code2,
  Copy,
  Database,
  FileJson,
  Loader2,
  MessageSquareQuote,
  Mic,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { apiFetch, formatDuration, formatTime, type LLMTrace, type LLMTraceStep } from '../api';

interface TraceAccordionRowProps {
  trace: LLMTrace;
}

const STEP_META: Record<
  string,
  { label: string; short: string; color: string; bg: string; bar: string; icon: typeof Bot }
> = {
  audio_received: {
    label: 'Аудио',
    short: 'AUDIO',
    color: 'text-sky-300',
    bg: 'bg-sky-500/15 border-sky-500/30',
    bar: 'bg-sky-400',
    icon: Mic,
  },
  stt_whisper: {
    label: 'Whisper STT',
    short: 'STT',
    color: 'text-indigo-300',
    bg: 'bg-indigo-500/15 border-indigo-500/30',
    bar: 'bg-indigo-400',
    icon: AudioLines,
  },
  transcript_validate: {
    label: 'Слой 1 · Валидация',
    short: 'LAYER 1',
    color: 'text-teal-300',
    bg: 'bg-teal-500/15 border-teal-500/35',
    bar: 'bg-teal-400',
    icon: Sparkles,
  },
  llm_call: {
    label: 'Слой 2 · LLM',
    short: 'LLM',
    color: 'text-emerald-300',
    bg: 'bg-emerald-500/15 border-emerald-500/30',
    bar: 'bg-emerald-400',
    icon: Bot,
  },
  tool_call: {
    label: 'Слой 2 · MCP',
    short: 'MCP',
    color: 'text-amber-300',
    bg: 'bg-amber-500/15 border-amber-500/30',
    bar: 'bg-amber-400',
    icon: Wrench,
  },
  llm_parse: {
    label: 'Слой 2 · JSON',
    short: 'JSON',
    color: 'text-cyan-300',
    bg: 'bg-cyan-500/15 border-cyan-500/30',
    bar: 'bg-cyan-400',
    icon: FileJson,
  },
  final_verify: {
    label: 'Слой 3 · Проверка',
    short: 'LAYER 3',
    color: 'text-fuchsia-300',
    bg: 'bg-fuchsia-500/15 border-fuchsia-500/35',
    bar: 'bg-fuchsia-400',
    icon: ShieldCheck,
  },
  diary_apply: {
    label: 'Запись в БД',
    short: 'DIARY',
    color: 'text-emerald-300',
    bg: 'bg-emerald-500/15 border-emerald-500/30',
    bar: 'bg-emerald-300',
    icon: Database,
  },
  web_push: {
    label: 'Web Push',
    short: 'PUSH',
    color: 'text-violet-300',
    bg: 'bg-violet-500/15 border-violet-500/30',
    bar: 'bg-violet-400',
    icon: Bell,
  },
};

function asObj(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return v as Record<string, unknown>;
  }
  return {};
}

function isEmptyPayload(p: unknown): boolean {
  if (p == null) return true;
  if (typeof p === 'object' && !Array.isArray(p) && Object.keys(p as Record<string, unknown>).length === 0) {
    return true;
  }
  return false;
}

function StatusBadge({ status }: { status: string }) {
  if (status === 'done' || status === 'ok') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
        <CheckCircle2 className="h-3.5 w-3.5" />
        {status === 'done' ? 'Готово' : 'OK'}
      </span>
    );
  }
  if (status === 'processing') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/15 px-2.5 py-0.5 text-xs font-semibold text-sky-300">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        В работе
      </span>
    );
  }
  if (status === 'clarify' || status === 'warn') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
        <AlertCircle className="h-3.5 w-3.5" />
        {status === 'clarify' ? 'Уточнение' : 'Правки'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/15 px-2.5 py-0.5 text-xs font-semibold text-red-300">
      <AlertCircle className="h-3.5 w-3.5" />
      Ошибка
    </span>
  );
}

function CopyButton({ text, label = 'Копировать' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
      className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-slate-300 hover:bg-[#1a2234] hover:text-emerald-300 transition-colors"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? 'Скопировано' : label}
    </button>
  );
}

function JsonBlock({ title, data }: { title: string; data: unknown }) {
  if (isEmptyPayload(data)) return null;
  const formatted = JSON.stringify(data, null, 2);

  return (
    <div className="rounded-lg border border-[#1f2738] bg-[#070a10] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[#182030] bg-[#0c111b]">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          {title}
        </span>
        <CopyButton text={formatted} label="JSON" />
      </div>
      <pre className="p-3 text-[11px] leading-relaxed font-mono text-slate-300 overflow-x-auto max-h-72 overflow-y-auto whitespace-pre-wrap break-words">
        {formatted}
      </pre>
    </div>
  );
}

/** Human-readable summary of a single pipeline step so you don't have to parse raw JSON by eye. */
function StepDigest({ step }: { step: LLMTraceStep }) {
  const inp = asObj(step.input_payload);
  const out = asObj(step.output_payload);

  if (step.step_type === 'audio_received') {
    const kb = inp.bytes ? `${(Number(inp.bytes) / 1024).toFixed(1)} КБ` : '';
    return (
      <p className="text-xs text-slate-300">
        Аудио {kb} · формат <span className="font-mono text-slate-200">{String(inp.format || '—')}</span> · TZ{' '}
        <span className="font-mono text-slate-200">{String(inp.timezone || '—')}</span> · вес{' '}
        <span className="font-mono text-slate-200">{String(inp.weight_kg || '—')} кг</span>
      </p>
    );
  }

  if (step.step_type === 'stt_whisper') {
    const tr = String(out.transcript || '');
    return (
      <div className="space-y-1">
        <p className="text-[11px] text-slate-400">Распознано моделью Whisper ({String(inp.model || 'small')}):</p>
        <p className="text-xs text-slate-100 whitespace-pre-wrap break-words rounded-md bg-[#090d14] border border-[#1a2233] px-3 py-2">
          {tr || '(пустой текст)'}
        </p>
      </div>
    );
  }

  if (step.step_type === 'transcript_validate') {
    const norm = String(out.normalized_text || '');
    const corrections = Array.isArray(out.corrections) ? (out.corrections as string[]) : [];
    const reason = String(out.reason || '');
    return (
      <div className="space-y-2">
        {norm && (
          <div className="rounded-md bg-teal-500/10 border border-teal-500/25 px-3 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-teal-300 mb-1">
              Нормализованный текст для Слоя 2
            </p>
            <p className="text-xs text-slate-100 whitespace-pre-wrap break-words leading-relaxed">{norm}</p>
          </div>
        )}
        {corrections.length > 0 && (
          <ul className="space-y-1">
            {corrections.map((c, idx) => (
              <li key={idx} className="text-xs text-slate-300 flex items-start gap-1.5">
                <span className="text-teal-400 mt-0.5">•</span>
                <span>{c}</span>
              </li>
            ))}
          </ul>
        )}
        {reason && <p className="text-xs text-amber-300">{reason}</p>}
      </div>
    );
  }

  if (step.step_type === 'llm_call') {
    const calls = Array.isArray(out.tool_calls) ? (out.tool_calls as Array<Record<string, unknown>>) : [];
    if (calls.length > 0) {
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-400">Вызвал инструменты:</span>
          {calls.map((c, i) => (
            <span
              key={i}
              className="inline-flex items-center gap-1 rounded bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 font-mono text-[11px] text-amber-300"
            >
              <Wrench className="h-3 w-3" />
              {String(c.name || 'tool')}
            </span>
          ))}
        </div>
      );
    }
    return <p className="text-xs text-emerald-300">Сформировал финальный ответ для разбора JSON.</p>;
  }

  if (step.step_type === 'tool_call') {
    const argPairs = Object.entries(inp)
      .slice(0, 4)
      .map(([k, v]) => `${k}=${typeof v === 'string' ? `"${v}"` : JSON.stringify(v)}`);
    return (
      <div className="text-xs text-slate-300 space-y-1">
        {argPairs.length > 0 && (
          <p className="font-mono text-[11px] text-slate-400 break-words">
            Аргументы: <span className="text-slate-200">{argPairs.join(', ')}</span>
          </p>
        )}
      </div>
    );
  }

  if (step.step_type === 'final_verify') {
    const approved = Boolean(out.approved);
    const corrected = Boolean(out.corrected_applied);
    const issues = Array.isArray(out.issues) ? (out.issues as string[]) : [];
    const mathFlags = Array.isArray(inp.math_flags) ? (inp.math_flags as string[]) : [];
    return (
      <div className="space-y-1.5 text-xs">
        <p className={approved && !corrected ? 'text-emerald-300' : 'text-amber-300'}>
          {approved && !corrected
            ? 'Ответ прошёл все проверки (КБЖУ, математика, русский язык) без замечаний.'
            : corrected
              ? 'Найдены расхождения — Слой 3 автоматически исправил JSON перед записью.'
              : 'Есть замечания аудитора.'}
        </p>
        {mathFlags.length > 0 && (
          <div className="text-[11px] text-amber-300/90">
            Авто-проверка: {mathFlags.join(' · ')}
          </div>
        )}
        {issues.length > 0 && (
          <ul className="space-y-0.5 text-slate-300">
            {issues.map((iss, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <span className="text-fuchsia-400">•</span>
                <span>{iss}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  if (step.step_type === 'diary_apply') {
    const summary = String(out.summary || '');
    const count = Number(out.applied_count || 0);
    return (
      <p className="text-xs text-slate-200">
        Применено операций: <strong>{count}</strong>
        {summary ? <> · <span className="text-emerald-300">{summary}</span></> : null}
      </p>
    );
  }

  if (step.step_type === 'web_push') {
    const body = String(inp.body || '');
    return (
      <p className="text-xs text-slate-300">
        Уведомление: <span className="text-slate-100">«{body || '—'}»</span> · HTTP{' '}
        <span className="font-mono">{String(out.http_status || '—')}</span>
      </p>
    );
  }

  return null;
}

function StepRow({ step, totalMs }: { step: LLMTraceStep; totalMs: number }) {
  const [showJson, setShowJson] = useState(step.status === 'error');
  const meta = STEP_META[step.step_type] ?? {
    label: step.step_type,
    short: step.step_type.toUpperCase(),
    color: 'text-slate-300',
    bg: 'bg-slate-500/15 border-slate-500/30',
    bar: 'bg-slate-400',
    icon: Bot,
  };
  const Icon = meta.icon;
  const pct = totalMs > 0 ? Math.max(2, Math.min(100, Math.round((step.duration_ms / totalMs) * 100))) : 0;
  const hasJson = !isEmptyPayload(step.input_payload) || !isEmptyPayload(step.output_payload);

  return (
    <div className="relative pl-8 pb-3 last:pb-0">
      <span className="absolute left-[13px] top-7 bottom-0 w-px bg-[#1f2738]" />
      <span
        className={`absolute left-0 top-1 flex h-7 w-7 items-center justify-center rounded-full border ${meta.bg} ${meta.color}`}
      >
        <Icon className="h-3.5 w-3.5" />
      </span>

      <div className="rounded-lg border border-[#1d2536] bg-[#0e131d] p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">#{step.step_order}</span>
            <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${meta.bg} ${meta.color}`}>
              {meta.short}
            </span>
            <span className="text-xs font-semibold text-slate-100">{step.name}</span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {step.duration_ms > 0 && (
              <div className="hidden sm:flex items-center gap-2">
                <div className="w-20 h-1.5 rounded-full bg-[#1a2233] overflow-hidden">
                  <div className={`h-full rounded-full ${meta.bar}`} style={{ width: `${pct}%` }} />
                </div>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums w-16 text-right">
                  {formatDuration(step.duration_ms)}
                </span>
              </div>
            )}
            {step.duration_ms > 0 && (
              <span className="sm:hidden font-mono text-[11px] text-slate-400 tabular-nums">
                {formatDuration(step.duration_ms)}
              </span>
            )}
            <StatusBadge status={step.status} />
            {hasJson && (
              <button
                type="button"
                onClick={() => setShowJson((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-mono transition-colors ${
                  showJson
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-[#252f44] bg-[#090d14] text-slate-400 hover:text-slate-200'
                }`}
              >
                <Code2 className="h-3 w-3" />
                JSON
              </button>
            )}
          </div>
        </div>

        <StepDigest step={step} />

        {step.error_text && (
          <div className="rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-300 font-mono whitespace-pre-wrap break-words">
            {step.error_text}
          </div>
        )}

        {showJson && hasJson && (
          <div className="pt-1 grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            <JsonBlock title="Input JSON" data={step.input_payload} />
            <JsonBlock title="Output JSON" data={step.output_payload} />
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

  const fetchSteps = async () => {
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
  };

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next) {
      await fetchSteps();
    }
  };

  // Extract raw Whisper transcript & Layer 1 normalized text from steps for clear side-by-side analysis
  const analysis = useMemo(() => {
    if (!steps) return null;
    const sttStep = steps.find((s) => s.step_type === 'stt_whisper');
    const l1Step = steps.find((s) => s.step_type === 'transcript_validate');
    const l3Step = steps.find((s) => s.step_type === 'final_verify');

    const rawWhisper =
      String(asObj(sttStep?.output_payload).transcript || '') ||
      String(asObj(l1Step?.input_payload).raw_transcript || '') ||
      trace.transcript;
    const normalized = String(asObj(l1Step?.output_payload).normalized_text || '') || trace.transcript;
    const corrections = Array.isArray(asObj(l1Step?.output_payload).corrections)
      ? (asObj(l1Step?.output_payload).corrections as string[])
      : [];
    const l3Out = asObj(l3Step?.output_payload);
    const l3Approved = l3Step ? Boolean(l3Out.approved) : null;
    const l3Corrected = l3Step ? Boolean(l3Out.corrected_applied) : false;

    return { rawWhisper, normalized, corrections, l3Approved, l3Corrected };
  }, [steps, trace.transcript]);

  const summaryText =
    typeof trace.result_summary?.summary === 'string' ? trace.result_summary.summary : '';
  const detailNote =
    typeof trace.result_summary?.detail === 'string' ? trace.result_summary.detail : '';

  return (
    <div
      className={`rounded-xl border transition-colors overflow-hidden ${
        open
          ? 'border-emerald-500/40 bg-[#111622] shadow-[0_8px_32px_rgba(0,0,0,0.4)]'
          : 'border-[#1d2536] bg-[#10141d] hover:border-[#2c3852]'
      }`}
    >
      {/* Accordion Header — FULL readable user speech, never truncated into 1 line */}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => void toggle()}
        className="w-full px-5 py-4 text-left space-y-2.5"
      >
        {/* Top Meta Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 ${
                open ? 'rotate-180 text-emerald-400' : ''
              }`}
            />
            <StatusBadge status={trace.status} />
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              {formatTime(trace.started_at)}
            </span>
            {trace.username && (
              <span className="rounded-md bg-sky-500/10 border border-sky-500/20 px-2 py-0.5 text-xs font-medium text-sky-300">
                @{trace.username}
              </span>
            )}
            {trace.model && (
              <span className="hidden md:inline-block rounded-md bg-[#161d2c] px-2 py-0.5 font-mono text-xs text-slate-400">
                {trace.model}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs tabular-nums">
            <span className="text-slate-400">
              Шагов: <strong className="text-slate-100">{trace.step_count}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#0a0e16] border border-[#1d2536] px-2.5 py-1 font-mono text-xs text-slate-200">
              <Clock className="h-3.5 w-3.5 text-emerald-400" />
              {trace.total_duration_ms > 0 ? formatDuration(trace.total_duration_ms) : '—'}
            </span>
          </div>
        </div>

        {/* Full User Speech Text — multi-line, crisp, comfortable to read */}
        <div className="pl-6 space-y-1.5">
          <p className="text-[15px] leading-relaxed font-medium text-slate-50 whitespace-pre-wrap break-words">
            {trace.transcript ? `«${trace.transcript}»` : 'Обработка голосового сообщения...'}
          </p>

          {(summaryText || detailNote) && (
            <p className={`text-xs ${summaryText ? 'text-emerald-400' : 'text-amber-300'}`}>
              {summaryText || detailNote}
            </p>
          )}
        </div>
      </button>

      {/* Accordion Expanded Content */}
      {open && (
        <div className="border-t border-[#1d2536] bg-[#0a0d14] px-4 py-4 space-y-4">
          {/* Full Transcript & Layer 1 Comparison Card */}
          <div className="rounded-xl border border-[#1f283b] bg-[#101520] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <MessageSquareQuote className="h-4 w-4 text-emerald-400" />
                Полный текст запроса пользователя
              </div>
              <div className="flex items-center gap-1">
                <CopyButton text={analysis?.rawWhisper || trace.transcript || ''} label="Копировать текст" />
                <button
                  type="button"
                  onClick={() => void fetchSteps()}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-emerald-400 hover:bg-[#1a2234]"
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                  Обновить
                </button>
              </div>
            </div>

            {analysis && analysis.rawWhisper && analysis.normalized && analysis.rawWhisper !== analysis.normalized ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-lg border border-[#222c40] bg-[#090c12] p-3 space-y-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
                    Исходный текст (Whisper)
                  </span>
                  <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
                    {analysis.rawWhisper}
                  </p>
                </div>
                <div className="rounded-lg border border-teal-500/30 bg-teal-500/5 p-3 space-y-1">
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-teal-300">
                    <ArrowRight className="h-3 w-3" />
                    После валидации (Слой 1)
                  </span>
                  <p className="text-sm text-slate-50 leading-relaxed whitespace-pre-wrap break-words">
                    {analysis.normalized}
                  </p>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-[#222c40] bg-[#090c12] p-3">
                <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap break-words">
                  {analysis?.rawWhisper || trace.transcript || 'Текст ещё не расшифрован'}
                </p>
              </div>
            )}

            {analysis && analysis.corrections.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {analysis.corrections.map((c, idx) => (
                  <span
                    key={idx}
                    className="rounded-md bg-teal-500/10 border border-teal-500/25 px-2 py-0.5 text-[11px] text-teal-200"
                  >
                    {c}
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1a2233] text-[11px] text-slate-500 font-mono">
              <span>Trace: {trace.id}</span>
              <span>Job: {trace.job_id}</span>
            </div>
          </div>

          {trace.error_text && (
            <div className="rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300 font-mono whitespace-pre-wrap break-words">
              {trace.error_text}
            </div>
          )}

          {/* Step-by-step Execution Timeline */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Пошаговое выполнение ({steps ? steps.length : trace.step_count})
            </h3>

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
        </div>
      )}
    </div>
  );
}
