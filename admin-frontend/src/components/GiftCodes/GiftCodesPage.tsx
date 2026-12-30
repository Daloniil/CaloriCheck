import { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Gift,
  Loader2,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  apiFetch,
  formatDateShort,
  formatTime,
  type GiftCodeItem,
  type GiftCodesResponse,
} from '../../api';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';

interface GiftCodesPageProps {
  onMutated: () => void;
}

const STATUS_BADGE: Record<GiftCodeItem['status'], { label: string; cls: string }> = {
  active: {
    label: 'Активен',
    cls: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  },
  redeemed: {
    label: 'Активирован',
    cls: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
  },
  expired: {
    label: 'Истёк',
    cls: 'border-slate-500/35 bg-slate-500/15 text-slate-300',
  },
  revoked: {
    label: 'Отозван',
    cls: 'border-red-500/35 bg-red-500/15 text-red-300',
  },
};

export function GiftCodesPage({ onMutated }: GiftCodesPageProps) {
  const [codes, setCodes] = useState<GiftCodeItem[]>([]);
  const [stats, setStats] = useState({ active: 0, redeemed: 0, expired: 0, revoked: 0 });
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);

  // Generator form
  const [count, setCount] = useState(1);
  const [durationDays, setDurationDays] = useState(7);
  const [maxUses, setMaxUses] = useState(1);
  const [expiresAt, setExpiresAt] = useState('');
  const [campaignTag, setCampaignTag] = useState('');
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [freshCodes, setFreshCodes] = useState<GiftCodeItem[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadCodes = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        status: statusFilter,
        limit: '100',
      });
      if (debouncedSearch) qs.set('q', debouncedSearch);
      const res = await apiFetch<GiftCodesResponse>(`/api/admin/gift-codes?${qs.toString()}`);
      setCodes(res.codes);
      setStats(res.stats);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, debouncedSearch]);

  useEffect(() => {
    void loadCodes();
  }, [loadCodes]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    setGenError(null);
    try {
      const res = await apiFetch<{ codes: GiftCodeItem[]; count: number }>(
        '/api/admin/gift-codes',
        {
          method: 'POST',
          body: JSON.stringify({
            count,
            duration_days: durationDays,
            max_uses: maxUses,
            expires_at: expiresAt || undefined,
            campaign_tag: campaignTag.trim(),
          }),
        },
      );
      setFreshCodes(res.codes);
      void loadCodes();
      onMutated();
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Не удалось сгенерировать коды');
    } finally {
      setGenerating(false);
    }
  };

  const handleRevoke = async (item: GiftCodeItem) => {
    setRevokingId(item.id);
    try {
      await apiFetch(`/api/admin/gift-codes/${encodeURIComponent(item.id)}/revoke`, {
        method: 'POST',
      });
      setFreshCodes((prev) => prev.filter((c) => c.id !== item.id));
      void loadCodes();
      onMutated();
    } finally {
      setRevokingId(null);
    }
  };

  const copyText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
  };

  const exportCsv = (list: GiftCodeItem[], filename: string) => {
    const header =
      'code,duration_days,max_uses,used_count,status,campaign_tag,expires_at,redeemed_by,redeemed_at';
    const rows = list.map((c) =>
      [
        c.code,
        c.duration_days,
        c.max_uses,
        c.used_count,
        c.status,
        `"${(c.campaign_tag || '').replace(/"/g, '""')}"`,
        c.expires_at || '',
        c.redeemed_by || '',
        c.redeemed_at || '',
      ].join(','),
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* KPI Cards — unified design with UsersPage */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Активные коды</p>
            <p className="text-2xl font-bold tabular-nums text-emerald-400 leading-none">
              {stats.active}
            </p>
            <p className="text-[11px] text-slate-500">Доступны к активации</p>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
            <Sparkles className="h-4 w-4" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Активированы</p>
            <p className="text-2xl font-bold tabular-nums text-sky-400 leading-none">
              {stats.redeemed}
            </p>
            <p className="text-[11px] text-slate-500">Использовано юзерами</p>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-500/25 bg-sky-500/10 text-sky-400">
            <CheckCircle2 className="h-4 w-4" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Истекли</p>
            <p className="text-2xl font-bold tabular-nums text-slate-200 leading-none">
              {stats.expired}
            </p>
            <p className="text-[11px] text-slate-500">Просроченные коды</p>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-500/25 bg-slate-500/10 text-slate-400">
            <Clock className="h-4 w-4" />
          </div>
        </div>

        <div className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Отозваны</p>
            <p className="text-2xl font-bold tabular-nums text-red-400 leading-none">
              {stats.revoked}
            </p>
            <p className="text-[11px] text-slate-500">Отменены вручную</p>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-500/25 bg-red-500/10 text-red-400">
            <Ban className="h-4 w-4" />
          </div>
        </div>
      </div>

      {/* Compact Generator Card */}
      <form
        onSubmit={handleGenerate}
        className="rounded-lg border border-[#1c2333] bg-[#10141c] p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
            <Gift className="h-3.5 w-3.5 text-emerald-400" />
            Генерация гифт-кодов
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 items-end">
          <label className="flex flex-col gap-1 text-[11px] text-slate-400">
            <span>Кол-во (1–100)</span>
            <input
              type="number"
              min={1}
              max={100}
              value={count}
              onChange={(e) => setCount(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
              className="h-9 w-full rounded-lg border border-[#232c3f] bg-[#090b0f] px-3 text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px] text-slate-400">
            <span>Срок Pro (дней)</span>
            <input
              type="number"
              min={1}
              max={3650}
              value={durationDays}
              onChange={(e) => setDurationDays(Math.max(1, Number(e.target.value) || 7))}
              className="h-9 w-full rounded-lg border border-[#232c3f] bg-[#090b0f] px-3 text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px] text-slate-400">
            <span>Лимит активаций</span>
            <input
              type="number"
              min={1}
              max={1000}
              value={maxUses}
              onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))}
              className="h-9 w-full rounded-lg border border-[#232c3f] bg-[#090b0f] px-3 text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px] text-slate-400">
            <span>Годен до (опц.)</span>
            <input
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className="h-9 w-full rounded-lg border border-[#232c3f] bg-[#090b0f] px-2.5 text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px] text-slate-400">
            <span>Кампания / метка</span>
            <input
              type="text"
              value={campaignTag}
              onChange={(e) => setCampaignTag(e.target.value)}
              placeholder="influencer_jan"
              className="h-9 w-full rounded-lg border border-[#232c3f] bg-[#090b0f] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
            />
          </label>

          <button
            type="submit"
            disabled={generating}
            className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60 transition-colors whitespace-nowrap"
          >
            {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            Создать ({count})
          </button>
        </div>

        {genError && (
          <p role="alert" className="text-xs text-red-400">
            {genError}
          </p>
        )}

        {freshCodes.length > 0 && (
          <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/20 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-emerald-300">
                Сгенерировано кодов: {freshCodes.length}
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      'fresh-all',
                      freshCodes.map((c) => c.code).join('\n'),
                    )
                  }
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                >
                  {copiedKey === 'fresh-all' ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedKey === 'fresh-all' ? 'Скопировано' : 'Скопировать все'}
                </button>
                <button
                  type="button"
                  onClick={() => exportCsv(freshCodes, 'generated-gift-codes.csv')}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#253047] bg-[#090b0f] px-2.5 text-[11px] font-medium text-slate-200 hover:border-emerald-500/40"
                >
                  <Download className="h-3 w-3" />
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() => setFreshCodes([])}
                  aria-label="Скрыть сгенерированные коды"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171f30] hover:text-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
              {freshCodes.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => copyText(c.id, c.code)}
                  className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-[#090b0f] px-2 py-1 font-mono text-xs text-emerald-200 hover:border-emerald-400"
                >
                  {c.code}
                  {copiedKey === c.id ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3 opacity-60" />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </form>

      {/* Filter & Export Bar */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[#1c2333] bg-[#10141c] p-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск по коду, кампании или пользователю..."
            className="h-9 w-full rounded-lg border border-[#232c3f] bg-[#090b0f] pl-9 pr-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Очистить поиск"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-9 rounded-lg border border-[#232c3f] bg-[#090b0f] pl-3 pr-7 text-xs text-slate-200 focus:border-emerald-500/60 focus:outline-none"
        >
          <option value="all">Статус: Все</option>
          <option value="active">Активные</option>
          <option value="redeemed">Активированы</option>
          <option value="expired">Истекли</option>
          <option value="revoked">Отозваны</option>
        </select>

        {codes.length > 0 && (
          <button
            type="button"
            onClick={() => exportCsv(codes, 'gift-codes.csv')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253047] bg-[#090b0f] px-3 text-xs font-medium text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300 transition-colors whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Экспорт CSV
          </button>
        )}
      </div>

      {/* Gift Codes Table */}
      <div className="rounded-lg border border-[#1c2333] bg-[#10141c] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#1c2333] bg-[#0c1018] text-[11px] uppercase tracking-wider text-slate-400 whitespace-nowrap">
                <th className="py-3 px-4 font-semibold">Код</th>
                <th className="py-3 px-3 font-semibold">Срок / Лимит</th>
                <th className="py-3 px-3 font-semibold">Кампания</th>
                <th className="py-3 px-3 font-semibold">Статус</th>
                <th className="py-3 px-3 font-semibold">Активирован</th>
                <th className="py-3 px-4 text-right font-semibold">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#171e2d]">
              {loading && codes.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-xs text-slate-400">
                    Загрузка кодов...
                  </td>
                </tr>
              ) : codes.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-xs text-slate-400">
                    Гифт-коды не найдены
                  </td>
                </tr>
              ) : (
                codes.map((c) => {
                  const badge = STATUS_BADGE[c.status];
                  return (
                    <tr key={c.id} className="hover:bg-[#141b29] transition-colors">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-sm font-semibold text-slate-100">
                            {c.code}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyText(c.id, c.code)}
                            aria-label="Скопировать код"
                            className="rounded p-1 text-slate-400 hover:bg-[#1a2234] hover:text-emerald-300"
                          >
                            {copiedKey === c.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          Создан {formatDateShort(c.created_at)}
                          {c.expires_at ? ` · до ${formatDateShort(c.expires_at)}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                        <div className="text-slate-200">{c.duration_days} дн. Pro</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {c.used_count} / {c.max_uses} исп.
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-300 whitespace-nowrap">
                        {c.campaign_tag || <span className="text-slate-600">—</span>}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {c.redeemed_by ? (
                          <div>
                            <div className="font-medium text-slate-100">{c.redeemed_by}</div>
                            <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                              {formatTime(c.redeemed_at || undefined)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {c.status === 'active' ? (
                          <button
                            type="button"
                            disabled={revokingId === c.id}
                            onClick={() => void handleRevoke(c)}
                            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-red-500/35 bg-red-500/10 px-2.5 text-[11px] font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                          >
                            <Ban className="h-3 w-3" />
                            Отозвать
                          </button>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
