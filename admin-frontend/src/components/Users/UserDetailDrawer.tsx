import { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Crown,
  ExternalLink,
  History,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  apiFetch,
  formatDateShort,
  formatDuration,
  formatRelativeTime,
  formatTime,
  isUserTempBanned,
  type AdminUserItem,
  type LLMTrace,
  type PaginatedTracesResponse,
  type UserEntitlementsResponse,
} from '../../api';
import { TraceAccordionRow } from '../TraceAccordionRow';

interface UserDetailDrawerProps {
  user: AdminUserItem | null;
  onClose: () => void;
  onToggleLLM: (userId: string, enabled: boolean, reason: string) => Promise<void>;
  onOpenUserTraces: (user: AdminUserItem) => void;
  onRefreshUsers: () => void;
}

const ACTIVITY_LABELS: Record<string, string> = {
  sedentary: 'Сидячий',
  light: 'Лёгкий',
  moderate: 'Умеренный',
  active: 'Активный',
  very_active: 'Очень активный',
};

const TRACES_PAGE_SIZE = 20;

function getInitials(username: string): string {
  const clean = username.trim();
  if (!clean) return '?';
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function UserDetailDrawer({
  user,
  onClose,
  onToggleLLM,
  onOpenUserTraces,
  onRefreshUsers,
}: UserDetailDrawerProps) {
  const [reason, setReason] = useState('');
  const [toggling, setToggling] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  // Premium management state
  const [entData, setEntData] = useState<UserEntitlementsResponse | null>(null);
  const [grantPreset, setGrantPreset] = useState<'7d' | '30d' | 'custom' | 'lifetime'>('7d');
  const [grantCustomDate, setGrantCustomDate] = useState('');
  const [grantReason, setGrantReason] = useState('');
  const [premiumBusy, setPremiumBusy] = useState(false);
  const [premiumFeedback, setPremiumFeedback] = useState<string | null>(null);
  const [premiumError, setPremiumError] = useState<string | null>(null);

  // Lazy-loaded traces state
  const [traces, setTraces] = useState<LLMTrace[]>([]);
  const [tracesTotal, setTracesTotal] = useState(0);
  const [tracesHasMore, setTracesHasMore] = useState(false);
  const [tracesLoading, setTracesLoading] = useState(false);

  const loadTraces = useCallback(
    async (userId: string, nextOffset: number, append: boolean, signal?: AbortSignal) => {
      setTracesLoading(true);
      try {
        const res = await apiFetch<PaginatedTracesResponse>(
          `/api/admin/traces?user_id=${encodeURIComponent(userId)}&limit=${TRACES_PAGE_SIZE}&offset=${nextOffset}`,
          { signal },
        );
        setTraces((prev) => (append ? [...prev, ...res.traces] : res.traces));
        setTracesTotal(res.total);
        setTracesHasMore(res.has_more);
      } catch (err) {
        if ((err as Error).name !== 'AbortError' && !append) {
          setTraces([]);
          setTracesTotal(0);
          setTracesHasMore(false);
        }
      } finally {
        setTracesLoading(false);
      }
    },
    [],
  );

  // Close drawer on Escape
  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user, onClose]);

  const loadEntitlements = useCallback(async (userId: string, signal?: AbortSignal) => {
    try {
      const res = await apiFetch<UserEntitlementsResponse>(
        `/api/admin/users/${encodeURIComponent(userId)}/entitlements`,
        { signal },
      );
      setEntData(res);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setEntData(null);
      }
    }
  }, []);

  // Reset & lazy load traces + entitlements when selected user changes
  useEffect(() => {
    if (!user) return;
    setReason(user.llm_disabled_reason || '');
    setCopiedId(false);
    setGrantReason('');
    setGrantCustomDate('');
    setPremiumFeedback(null);
    setPremiumError(null);
    setEntData(null);
    setTraces([]);
    setTracesTotal(user.llm_total_requests);
    setTracesHasMore(false);

    const ctrl = new AbortController();
    void loadTraces(user.id, 0, false, ctrl.signal);
    void loadEntitlements(user.id, ctrl.signal);
    return () => ctrl.abort();
  }, [user?.id, loadTraces, loadEntitlements]);

  if (!user) return null;

  const tempBanned = isUserTempBanned(user);

  const handleGrantPremium = async () => {
    setPremiumBusy(true);
    setPremiumError(null);
    setPremiumFeedback(null);
    try {
      await apiFetch(`/api/admin/users/${encodeURIComponent(user.id)}/premium`, {
        method: 'POST',
        body: JSON.stringify({
          preset: grantPreset,
          ends_at: grantPreset === 'custom' ? grantCustomDate : undefined,
          reason: grantReason.trim(),
        }),
      });
      setGrantReason('');
      setPremiumFeedback('Premium-доступ успешно выдан.');
      await loadEntitlements(user.id);
      onRefreshUsers();
    } catch (err) {
      setPremiumError(err instanceof Error ? err.message : 'Не удалось выдать Premium');
    } finally {
      setPremiumBusy(false);
    }
  };

  const handleRevokePremium = async () => {
    setPremiumBusy(true);
    setPremiumError(null);
    setPremiumFeedback(null);
    try {
      const res = await apiFetch<{ warning?: string }>(
        `/api/admin/users/${encodeURIComponent(user.id)}/premium`,
        { method: 'DELETE' },
      );
      setPremiumFeedback(res.warning || 'Ручной Premium-доступ отозван.');
      await loadEntitlements(user.id);
      onRefreshUsers();
    } catch (err) {
      setPremiumError(err instanceof Error ? err.message : 'Не удалось отозвать Premium');
    } finally {
      setPremiumBusy(false);
    }
  };

  const handleToggle = async () => {
    setToggling(true);
    try {
      await onToggleLLM(user.id, !user.llm_enabled, !user.llm_enabled ? '' : reason);
    } finally {
      setToggling(false);
    }
  };

  const handleClearTempBan = async () => {
    setToggling(true);
    try {
      await onToggleLLM(user.id, true, '');
    } finally {
      setToggling(false);
    }
  };

  const handleCopyId = () => {
    void navigator.clipboard.writeText(user.id);
    setCopiedId(true);
    window.setTimeout(() => setCopiedId(false), 1600);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-xs"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Карточка пользователя ${user.username}`}
        className="relative z-10 w-full max-w-2xl h-full bg-[#0b0e14] border-l border-[#1c2436] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#1a2233] flex items-center justify-between gap-4 bg-[#0e121b]">
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              aria-hidden="true"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-emerald-500/35 bg-emerald-500/15 font-mono text-sm font-semibold text-emerald-300"
            >
              {getInitials(user.username)}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-100 truncate">{user.username}</h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold border ${
                    !user.llm_enabled
                      ? 'border-red-500/30 bg-red-500/15 text-red-300'
                      : tempBanned
                        ? 'border-amber-500/35 bg-amber-500/15 text-amber-300'
                        : 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                  }`}
                >
                  {!user.llm_enabled
                    ? 'LLM Выкл'
                    : tempBanned
                      ? 'Временный бан'
                      : 'LLM Вкл'}
                </span>
                {user.security_strikes_24h > 0 && (
                  <span className="inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-xs text-amber-300">
                    {user.security_strikes_24h} страйк. / 24ч
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 mt-0.5">
                <span className="font-mono text-xs text-slate-400 truncate">{user.id}</span>
                <button
                  type="button"
                  onClick={handleCopyId}
                  aria-label="Скопировать UUID пользователя"
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-[#171f30] hover:text-emerald-300 transition-colors shrink-0"
                >
                  {copiedId ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть панель пользователя"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#232c3f] bg-[#10141c] text-slate-300 hover:bg-[#171f30] hover:text-slate-100 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* General KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-3.5">
              <p className="text-xs text-slate-400">Регистрация</p>
              <p className="font-mono text-sm font-semibold text-slate-100 mt-1">
                {formatDateShort(user.created_at)}
              </p>
            </div>
            <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-3.5">
              <p className="text-xs text-slate-400">Активность</p>
              <p className="text-sm font-semibold text-slate-100 mt-1">
                {formatRelativeTime(user.last_active_at)}
              </p>
            </div>
            <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-3.5">
              <p className="text-xs text-slate-400">Дневник</p>
              <p className="font-mono text-sm font-semibold text-slate-100 mt-1 tabular-nums">
                {user.meals_count} еды · {user.workouts_count} тр.
              </p>
            </div>
            <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-3.5">
              <p className="text-xs text-slate-400">LLM запросы</p>
              <p className="font-mono text-sm font-semibold text-slate-100 mt-1 tabular-nums">
                {user.llm_total_requests}{' '}
                <span
                  className={`text-xs font-normal ${
                    user.llm_error_requests > 0 ? 'text-red-400' : 'text-slate-400'
                  }`}
                >
                  ({user.llm_error_requests} err)
                </span>
              </p>
            </div>
          </div>

          {/* Structured Profile Details */}
          <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-5 gap-y-3 rounded-lg border border-[#1c2333] bg-[#10141c] p-4">
            <div>
              <dt className="text-xs text-slate-400">Антропометрия</dt>
              <dd className="text-sm font-medium text-slate-100 mt-0.5 tabular-nums">
                {user.sex === 'female' ? 'Ж' : 'М'}, {user.age} лет · {user.height_cm} см /{' '}
                {user.weight_kg} кг
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Уровень активности</dt>
              <dd className="text-sm font-medium text-slate-100 mt-0.5">
                {ACTIVITY_LABELS[user.activity_level] || user.activity_level}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Цель (дефицит)</dt>
              <dd className="text-sm font-medium font-mono text-slate-100 mt-0.5 tabular-nums">
                {user.goal_deficit_kcal} ккал
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Часовой пояс</dt>
              <dd className="text-sm font-mono text-slate-200 mt-0.5">{user.timezone}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Активных сессий</dt>
              <dd className="text-sm font-mono text-slate-200 mt-0.5 tabular-nums">
                {user.active_sessions}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Среднее время LLM</dt>
              <dd className="text-sm font-mono text-slate-200 mt-0.5 tabular-nums">
                {formatDuration(user.llm_avg_duration_ms)}
              </dd>
            </div>
          </dl>

          {/* Premium & Subscription Management Card */}
          <div className="rounded-lg border border-sky-500/30 bg-[#10141c] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Crown className={`h-4 w-4 ${user.is_pro ? 'text-sky-400' : 'text-slate-400'}`} />
                <h3 className="text-sm font-semibold text-slate-100">
                  Подписка и Premium
                </h3>
                <span
                  className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                    user.is_pro
                      ? 'border-sky-500/35 bg-sky-500/15 text-sky-300'
                      : 'border-slate-600/40 bg-slate-800/60 text-slate-300'
                  }`}
                >
                  {user.is_pro
                    ? user.plan_is_lifetime
                      ? 'Pro · Бессрочно'
                      : user.plan_source === 'admin'
                        ? 'Pro · Admin Grant'
                        : user.plan_source === 'gift'
                          ? 'Pro · Gift'
                          : user.plan_status === 'trialing'
                            ? 'Pro · Trial'
                            : `Pro · ${user.plan_provider}`
                    : 'Free'}
                </span>
                {user.plan_ends_at && !user.plan_is_lifetime && (
                  <span className="font-mono text-xs text-slate-400">
                    до {formatDateShort(user.plan_ends_at)}
                  </span>
                )}
              </div>
              {user.plan_source === 'admin' && (
                <button
                  type="button"
                  disabled={premiumBusy}
                  onClick={() => void handleRevokePremium()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/15 px-3 text-xs font-semibold text-red-300 hover:bg-red-500/25 disabled:opacity-50 transition-colors shrink-0"
                >
                  <Ban className="h-3.5 w-3.5" />
                  Отозвать грант
                </button>
              )}
            </div>

            {user.has_active_stripe && (
              <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                У пользователя есть активная подписка Stripe — отзыв ручного гранта не отменит её автоматически.
              </p>
            )}

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: '7d', label: '7 дней' },
                    { id: '30d', label: '30 дней' },
                    { id: 'custom', label: 'Своя дата' },
                    { id: 'lifetime', label: 'Бессрочно' },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setGrantPreset(p.id)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      grantPreset === p.id
                        ? 'border-sky-500/50 bg-sky-500/20 text-sky-200'
                        : 'border-[#232c3f] bg-[#090b0f] text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
                {grantPreset === 'custom' && (
                  <input
                    type="date"
                    value={grantCustomDate}
                    onChange={(e) => setGrantCustomDate(e.target.value)}
                    className="h-7 rounded-md border border-[#232c3f] bg-[#090b0f] px-2.5 text-xs text-slate-100 focus:border-sky-500/60 focus:outline-none"
                  />
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={grantReason}
                  onChange={(e) => setGrantReason(e.target.value)}
                  placeholder="Причина / комментарий (опционально)..."
                  className="h-9 flex-1 rounded-lg border border-[#232c3f] bg-[#090b0f] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={premiumBusy || (grantPreset === 'custom' && !grantCustomDate)}
                  onClick={() => void handleGrantPremium()}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-sky-400 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-300 disabled:opacity-50 transition-colors shrink-0"
                >
                  <Crown className="h-3.5 w-3.5" />
                  Выдать Premium
                </button>
              </div>

              {premiumError && <p className="text-xs text-red-400">{premiumError}</p>}
              {premiumFeedback && <p className="text-xs text-emerald-300">{premiumFeedback}</p>}
            </div>

            {entData && entData.audit_logs.length > 0 && (
              <div className="border-t border-[#1c2333] pt-3 space-y-1.5">
                <p className="flex items-center gap-1.5 text-xs font-medium text-slate-400">
                  <History className="h-3.5 w-3.5" />
                  Журнал действий (Audit Log)
                </p>
                <div className="space-y-1 max-h-32 overflow-y-auto text-xs">
                  {entData.audit_logs.map((a) => (
                    <div
                      key={a.id}
                      className="flex items-center justify-between gap-2 rounded bg-[#090b0f] px-2.5 py-1.5 text-slate-300"
                    >
                      <span className="truncate">
                        <span className="font-mono text-sky-300">{a.admin_actor}</span> ·{' '}
                        {a.action === 'grant_premium'
                          ? 'Выдал Premium'
                          : a.action === 'revoke_premium'
                            ? 'Отозвал Premium'
                            : a.action}
                        {typeof a.details?.reason === 'string' && a.details.reason
                          ? ` (${a.details.reason})`
                          : ''}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 shrink-0">
                        {formatTime(a.created_at)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* LLM Access Control Card */}
          <div
            className={`rounded-lg border p-4 space-y-3.5 ${
              !user.llm_enabled
                ? 'border-red-500/35 bg-red-950/20'
                : tempBanned
                  ? 'border-amber-500/35 bg-amber-950/20'
                  : 'border-[#1d283a] bg-[#10141c]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {!user.llm_enabled ? (
                  <ShieldAlert className="h-4.5 w-4.5 text-red-400" />
                ) : tempBanned ? (
                  <ShieldAlert className="h-4.5 w-4.5 text-amber-400" />
                ) : (
                  <CheckCircle2 className="h-4.5 w-4.5 text-emerald-400" />
                )}
                <h3 className="text-sm font-semibold text-slate-100">
                  Доступ к LLM (
                  {!user.llm_enabled
                    ? 'Отключён'
                    : tempBanned
                      ? `Временный бан до ${formatTime(user.llm_banned_until)}`
                      : 'Разрешён'}
                  )
                </h3>
              </div>
              {user.llm_updated_at && (
                <span className="font-mono text-xs text-slate-400">
                  Обновлено: {formatTime(user.llm_updated_at)}
                </span>
              )}
            </div>

            {tempBanned && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                <div className="space-y-0.5 text-xs text-amber-200">
                  <p className="font-medium">
                    {user.llm_ban_reason || 'Автоматическая блокировка за попытки обхода ограничений ИИ.'}
                  </p>
                  <p className="text-amber-300/80 font-mono">
                    Действует до: {formatTime(user.llm_banned_until)} · Страйков за 24ч:{' '}
                    {user.security_strikes_24h}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={toggling}
                  onClick={() => void handleClearTempBan()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-60 transition-colors shrink-0"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {toggling ? 'Снимаю...' : 'Снять бан досрочно'}
                </button>
              </div>
            )}

            {user.llm_enabled ? (
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  aria-label="Причина отключения LLM"
                  placeholder="Причина отключения (опционально, видна пользователю)..."
                  className="h-10 flex-1 rounded-lg border border-[#232c3f] bg-[#090b0f] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-red-500/60 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={toggling}
                  onClick={() => void handleToggle()}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-red-500/40 bg-red-500/15 px-4 text-sm font-semibold text-red-300 hover:bg-red-500/25 disabled:opacity-60 transition-colors shrink-0"
                >
                  <Ban className="h-4 w-4" />
                  {toggling ? 'Сохраняю...' : 'Отключить LLM'}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-red-200/90 leading-relaxed">
                  {user.llm_disabled_reason
                    ? `Причина: ${user.llm_disabled_reason}`
                    : 'Пользователь получает 403 при попытке отправить голосовой или текстовый запрос в LLM.'}
                </p>
                <button
                  type="button"
                  disabled={toggling}
                  onClick={() => void handleToggle()}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60 transition-colors shrink-0"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {toggling ? 'Сохраняю...' : 'Включить доступ в LLM'}
                </button>
              </div>
            )}
          </div>

          {/* User LLM Requests */}
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1a2233] pb-3">
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Cpu className="h-4 w-4 text-emerald-400" />
                Запросы в LLM
                <span className="font-mono text-xs rounded bg-[#141a26] border border-[#232c3f] px-2 py-0.5 text-slate-300 tabular-nums">
                  {tracesTotal}
                </span>
              </div>

              <button
                type="button"
                onClick={() => onOpenUserTraces(user)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-emerald-400 hover:bg-emerald-500/10 hover:text-emerald-300 transition-colors"
              >
                Открыть в Трейсах
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </div>

            {tracesLoading && traces.length === 0 ? (
              <div className="space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-16 rounded-lg border border-[#1c2333] bg-[#10141c] animate-pulse"
                  />
                ))}
              </div>
            ) : traces.length === 0 ? (
              <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-10 text-center text-sm text-slate-400">
                У этого пользователя пока нет LLM-запросов.
              </div>
            ) : (
              <div className="space-y-3">
                {traces.map((t) => (
                  <TraceAccordionRow key={t.id} trace={t} />
                ))}
                {tracesHasMore && (
                  <button
                    type="button"
                    disabled={tracesLoading}
                    onClick={() => void loadTraces(user.id, traces.length, true)}
                    className="h-10 w-full rounded-lg border border-[#232c3f] bg-[#10141c] text-sm font-medium text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50 transition-colors"
                  >
                    {tracesLoading
                      ? 'Загрузка...'
                      : `Загрузить ещё (${traces.length} из ${tracesTotal})`}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
