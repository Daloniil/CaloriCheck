import { useState } from 'react';
import {
  Activity,
  ChevronRight,
  Cpu,
  Loader2,
  RotateCcw,
  Search,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  formatDateShort,
  formatDuration,
  formatRelativeTime,
  formatTime,
  isUserTempBanned,
  type AdminUserItem,
  type UserStats,
} from '../../api';
import { PaginationBar } from '../Common/PaginationBar';
import { UserDetailDrawer } from './UserDetailDrawer';

interface UsersPageProps {
  users: AdminUserItem[];
  stats: UserStats | null;
  total: number;
  limit: number;
  offset: number;
  loading: boolean;
  search: string;
  llmFilter: string;
  planFilter: string;
  activityFilter: string;
  sortBy: string;
  onSearchChange: (v: string) => void;
  onLlmFilterChange: (v: string) => void;
  onPlanFilterChange: (v: string) => void;
  onActivityFilterChange: (v: string) => void;
  onSortByChange: (v: string) => void;
  onPageChange: (nextOffset: number) => void;
  onLimitChange: (nextLimit: number) => void;
  onToggleLLM: (userId: string, enabled: boolean, reason: string) => Promise<void>;
  onOpenUserTraces: (user: AdminUserItem) => void;
  onRefreshUsers: () => void;
}

const AVATAR_TONES = [
  'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  'border-sky-500/35 bg-sky-500/15 text-sky-300',
  'border-teal-500/35 bg-teal-500/15 text-teal-300',
  'border-amber-500/35 bg-amber-500/15 text-amber-300',
  'border-slate-500/35 bg-slate-500/15 text-slate-200',
];

function getInitials(username: string): string {
  const clean = username.trim();
  if (!clean) return '?';
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function getAvatarTone(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length];
}

export function UsersPage({
  users,
  stats,
  total,
  limit,
  offset,
  loading,
  search,
  llmFilter,
  planFilter,
  activityFilter,
  sortBy,
  onSearchChange,
  onLlmFilterChange,
  onPlanFilterChange,
  onActivityFilterChange,
  onSortByChange,
  onPageChange,
  onLimitChange,
  onToggleLLM,
  onOpenUserTraces,
  onRefreshUsers,
}: UsersPageProps) {
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const selectedUser = users.find((u) => u.id === selectedUserId) ?? null;

  const hasActiveFilters =
    search.trim() !== '' ||
    llmFilter !== 'all' ||
    planFilter !== 'all' ||
    activityFilter !== 'all' ||
    sortBy !== 'last_active';

  const resetFilters = () => {
    onSearchChange('');
    onLlmFilterChange('all');
    onPlanFilterChange('all');
    onActivityFilterChange('all');
    onSortByChange('last_active');
  };

  const quickToggle = async (e: React.MouseEvent, u: AdminUserItem) => {
    e.stopPropagation();
    setBusyUserId(u.id);
    try {
      await onToggleLLM(u.id, !u.llm_enabled, '');
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Server-calculated KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Всего пользователей</p>
            <p className="text-2xl font-bold tabular-nums text-slate-100 leading-none">
              {stats ? stats.total_users.toLocaleString('ru-RU') : '—'}
            </p>
            <p className="text-[11px] text-slate-500">Зарегистрировано в БД</p>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-500/25 bg-sky-500/10 text-sky-400">
            <Users className="h-4 w-4" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Доступ в LLM</p>
            <p className="text-2xl font-bold tabular-nums text-emerald-400 leading-none">
              {stats ? stats.llm_enabled_count.toLocaleString('ru-RU') : '—'}
            </p>
            <p className="text-[11px] text-slate-400">
              Отключено:{' '}
              <span
                className={`font-mono font-semibold ${
                  (stats?.llm_disabled_count ?? 0) > 0 ? 'text-red-400' : 'text-slate-300'
                }`}
              >
                {stats?.llm_disabled_count ?? 0}
              </span>
            </p>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
            <ShieldCheck className="h-4 w-4" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Активны за 24ч</p>
            <p className="text-2xl font-bold tabular-nums text-slate-100 leading-none">
              {stats ? stats.active_24h.toLocaleString('ru-RU') : '—'}
            </p>
            <p className="text-[11px] text-slate-500">Запросы в LLM</p>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
            <Activity className="h-4 w-4" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Активны за 7 дней</p>
            <p className="text-2xl font-bold tabular-nums text-slate-100 leading-none">
              {stats ? stats.active_7d.toLocaleString('ru-RU') : '—'}
            </p>
            <p className="text-[11px] text-slate-500">Уникальных за неделю</p>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-500/25 bg-sky-500/10 text-sky-400">
            <Cpu className="h-4 w-4" />
          </div>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[#1c2333] bg-[#10141c] p-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Поиск пользователей"
            placeholder="Поиск по логину, email или UUID..."
            className="h-9 w-full rounded-lg border border-[#232c3f] bg-[#090b0f] pl-9 pr-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Очистить поиск"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-[#171f30] hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <select
          aria-label="Фильтр по тарифу"
          value={planFilter}
          onChange={(e) => onPlanFilterChange(e.target.value)}
          className="h-9 rounded-lg border border-[#232c3f] bg-[#090b0f] pl-3 pr-7 text-xs text-slate-200 focus:border-emerald-500/60 focus:outline-none"
        >
          <option value="all">Тариф: Все</option>
          <option value="free">Free</option>
          <option value="trial">Trial</option>
          <option value="active_pro">Active Pro</option>
          <option value="admin_grant">Admin Grant</option>
          <option value="gift">Gift</option>
        </select>

        <select
          aria-label="Фильтр по доступу к LLM"
          value={llmFilter}
          onChange={(e) => onLlmFilterChange(e.target.value)}
          className="h-9 rounded-lg border border-[#232c3f] bg-[#090b0f] pl-3 pr-7 text-xs text-slate-200 focus:border-emerald-500/60 focus:outline-none"
        >
          <option value="all">LLM: Все</option>
          <option value="enabled">LLM: Вкл</option>
          <option value="disabled">LLM: Выкл</option>
        </select>

        <select
          aria-label="Фильтр по активности"
          value={activityFilter}
          onChange={(e) => onActivityFilterChange(e.target.value)}
          className="h-9 rounded-lg border border-[#232c3f] bg-[#090b0f] pl-3 pr-7 text-xs text-slate-200 focus:border-emerald-500/60 focus:outline-none"
        >
          <option value="all">Активность: Все</option>
          <option value="active_7d">Активные (7д)</option>
          <option value="active_30d">Активные (30д)</option>
          <option value="inactive">Неактивные (&gt;7д)</option>
        </select>

        <select
          aria-label="Сортировка пользователей"
          value={sortBy}
          onChange={(e) => onSortByChange(e.target.value)}
          className="h-9 rounded-lg border border-[#232c3f] bg-[#090b0f] pl-3 pr-7 text-xs text-slate-200 focus:border-emerald-500/60 focus:outline-none"
        >
          <option value="last_active">Сорт: Активность</option>
          <option value="llm_requests">Сорт: Запросы LLM</option>
          <option value="meals_count">Сорт: Записи еды</option>
          <option value="created_at">Сорт: Регистрация</option>
          <option value="username">Сорт: Логин (А–Я)</option>
        </select>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253047] bg-[#090b0f] px-3 text-xs font-medium text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300 transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Сбросить
          </button>
        )}
      </div>

      {/* Users Table */}
      <div className="rounded-lg border border-[#1c2333] bg-[#10141c] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#1c2333] bg-[#0c1018] text-[11px] uppercase tracking-wider text-slate-400 whitespace-nowrap">
                <th className="py-3 px-4 font-semibold">Пользователь</th>
                <th className="py-3 px-3 font-semibold">Тариф</th>
                <th className="py-3 px-3 font-semibold">Профиль</th>
                <th className="py-3 px-3 text-right font-semibold">Дневник</th>
                <th className="py-3 px-3 text-right font-semibold">LLM</th>
                <th className="py-3 px-3 font-semibold">Активность</th>
                <th className="py-3 px-3 font-semibold">Доступ</th>
                <th className="py-3 px-4 text-right font-semibold">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#171e2d]">
              {loading && users.length === 0 ? (
                Array.from({ length: 5 }).map((_, idx) => (
                  <tr key={idx}>
                    <td colSpan={8} className="px-5 py-4">
                      <div className="h-10 rounded-md bg-[#161d2c] animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-14 px-5 text-center space-y-2">
                    <p className="text-sm font-medium text-slate-300">
                      Пользователи по выбранным фильтрам не найдены
                    </p>
                    {hasActiveFilters && (
                      <button
                        type="button"
                        onClick={resetFilters}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253047] bg-[#090b0f] px-3.5 text-xs font-medium text-emerald-300 hover:border-emerald-500/40"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Сбросить фильтры
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                users.map((u) => {
                  const isBusy = busyUserId === u.id;
                  return (
                    <tr
                      key={u.id}
                      onClick={() => setSelectedUserId(u.id)}
                      className="cursor-pointer hover:bg-[#141b29] transition-colors group"
                    >
                      <td className="py-3 px-4 max-w-[230px]">
                        <div className="flex items-center gap-2.5">
                          <div
                            aria-hidden="true"
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border font-mono text-[11px] font-semibold ${getAvatarTone(
                              u.id,
                            )}`}
                          >
                            {getInitials(u.username)}
                          </div>
                          <div className="min-w-0">
                            <div
                              title={u.username}
                              className="text-sm font-semibold text-slate-100 group-hover:text-emerald-300 transition-colors truncate"
                            >
                              {u.username}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 mt-0.5 whitespace-nowrap">
                              {u.id.slice(0, 8)} · {formatDateShort(u.created_at)}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                            u.is_pro
                              ? u.plan_source === 'admin'
                                ? 'border-purple-500/35 bg-purple-500/15 text-purple-300'
                                : u.plan_source === 'gift'
                                  ? 'border-amber-500/35 bg-amber-500/15 text-amber-300'
                                  : 'border-sky-500/35 bg-sky-500/15 text-sky-300'
                              : 'border-slate-600/40 bg-slate-800/60 text-slate-400'
                          }`}
                        >
                          {u.is_pro
                            ? u.plan_is_lifetime
                              ? 'Lifetime'
                              : u.plan_source === 'admin'
                                ? 'Admin Pro'
                                : u.plan_source === 'gift'
                                  ? 'Gift Pro'
                                  : u.plan_status === 'trialing'
                                    ? 'Trial'
                                    : 'Pro'
                            : 'Free'}
                        </span>
                        {u.is_pro && !u.plan_is_lifetime && u.plan_ends_at && (
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                            до {formatDateShort(u.plan_ends_at)}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="text-slate-200 tabular-nums">
                          {u.sex === 'female' ? 'Ж' : 'М'}, {u.age}л · {u.weight_kg} кг /{' '}
                          {u.height_cm} см
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          {u.timezone} · дефицит {u.goal_deficit_kcal}
                        </div>
                      </td>

                      <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="text-slate-100 font-medium">{u.meals_count} еды</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {u.workouts_count} трен.
                        </div>
                      </td>

                      <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="text-slate-100 font-semibold">{u.llm_total_requests}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {u.llm_error_requests > 0 ? (
                            <span className="text-red-400 font-medium">
                              {u.llm_error_requests} err
                            </span>
                          ) : (
                            <span>0 err</span>
                          )}
                          {u.llm_avg_duration_ms > 0
                            ? ` · ${formatDuration(u.llm_avg_duration_ms)}`
                            : ''}
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="text-slate-200">{formatRelativeTime(u.last_active_at)}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          сессий: <span className="font-mono text-slate-300">{u.active_sessions}</span>
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={u.llm_enabled}
                          aria-label={`Доступ к LLM для ${u.username}: ${
                            u.llm_enabled ? 'включён' : 'отключён'
                          }`}
                          disabled={isBusy}
                          onClick={(e) => void quickToggle(e, u)}
                          className="inline-flex h-8 items-center gap-2 rounded-lg border border-transparent px-1.5 -ml-1.5 hover:bg-[#1a2234] disabled:opacity-50 transition-colors"
                        >
                          <span
                            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                              u.llm_enabled
                                ? 'border-emerald-500/50 bg-emerald-500/25'
                                : 'border-red-500/45 bg-red-500/15'
                            }`}
                          >
                            <span
                              className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-full shadow-xs transition-transform ${
                                u.llm_enabled
                                  ? 'translate-x-4.5 bg-emerald-400'
                                  : 'translate-x-0.5 bg-red-400'
                              }`}
                            >
                              {isBusy && (
                                <Loader2 className="h-2.5 w-2.5 animate-spin text-slate-950" />
                              )}
                            </span>
                          </span>
                          <span
                            className={`text-xs font-semibold ${
                              u.llm_enabled ? 'text-emerald-300' : 'text-red-300'
                            }`}
                          >
                            {u.llm_enabled ? 'Вкл' : 'Выкл'}
                          </span>
                        </button>
                        {isUserTempBanned(u) ? (
                          <div className="mt-0.5 text-[11px] font-mono text-amber-300">
                            Бан до {formatTime(u.llm_banned_until)}
                          </div>
                        ) : u.security_strikes_24h > 0 ? (
                          <div className="mt-0.5 text-[11px] font-mono text-amber-400/80">
                            {u.security_strikes_24h} страйк. / 24ч
                          </div>
                        ) : null}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedUserId(u.id);
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#243047] bg-[#0a0d14] px-3 text-xs font-medium text-slate-200 hover:border-emerald-500/45 hover:text-emerald-300 transition-colors"
                        >
                          Детали
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <PaginationBar
        total={total}
        limit={limit}
        offset={offset}
        loading={loading}
        pageSizeOptions={[15, 25, 50, 100]}
        onPageChange={onPageChange}
        onLimitChange={onLimitChange}
      />

      {/* User Detail Slide-over Drawer */}
      <UserDetailDrawer
        user={selectedUser}
        onClose={() => setSelectedUserId(null)}
        onToggleLLM={onToggleLLM}
        onRefreshUsers={onRefreshUsers}
        onOpenUserTraces={(u) => {
          setSelectedUserId(null);
          onOpenUserTraces(u);
        }}
      />
    </div>
  );
}
