import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationBarProps {
  total: number;
  limit: number;
  offset: number;
  loading?: boolean;
  pageSizeOptions?: number[];
  onPageChange: (nextOffset: number) => void;
  onLimitChange?: (nextLimit: number) => void;
}

export function PaginationBar({
  total,
  limit,
  offset,
  loading = false,
  pageSizeOptions = [25, 50, 100],
  onPageChange,
  onLimitChange,
}: PaginationBarProps) {
  const currentPage = Math.floor(offset / limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + limit);

  const canPrev = offset > 0 && !loading;
  const canNext = offset + limit < total && !loading;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1c2333] bg-[#10141c] px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-4 text-slate-300">
        <span className="font-mono text-xs sm:text-sm tabular-nums text-slate-300">
          {total === 0 ? '0 записей' : `${from}–${to} из ${total.toLocaleString('ru-RU')}`}
        </span>
        {onLimitChange && (
          <label className="inline-flex items-center gap-2 text-xs text-slate-400">
            <span>На странице:</span>
            <select
              value={limit}
              disabled={loading}
              onChange={(e) => onLimitChange(Number(e.target.value))}
              className="h-9 rounded-lg border border-[#232c3f] bg-[#090b0f] px-2.5 font-mono text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!canPrev}
          onClick={() => onPageChange(Math.max(0, offset - limit))}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#232c3f] bg-[#090b0f] px-3 text-xs font-medium text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
          Назад
        </button>

        <span className="px-2.5 font-mono text-xs text-slate-300 tabular-nums">
          {currentPage} / {totalPages}
        </span>

        <button
          type="button"
          disabled={!canNext}
          onClick={() => onPageChange(offset + limit)}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#232c3f] bg-[#090b0f] px-3 text-xs font-medium text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          Вперёд
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
