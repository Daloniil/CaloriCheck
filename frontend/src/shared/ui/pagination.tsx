import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  page: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  compact?: boolean;
}

export function Pagination({
  page,
  totalItems,
  pageSize,
  onPageChange,
  compact = false,
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalPages <= 1) return null;

  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  return (
    <nav
      aria-label="Навигация по страницам"
      className={`flex items-center justify-between gap-2 ${
        compact ? 'pt-2 px-1' : 'pt-2'
      }`}
    >
      <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
        {start}–{end} из {totalItems}
      </span>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          aria-label="Предыдущая страница"
          className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground hover:border-primary/40 disabled:opacity-40 disabled:pointer-events-none transition-colors"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          {!compact && <span>Назад</span>}
        </button>

        <span className="px-1.5 font-mono text-xs tabular-nums text-muted-foreground">
          {safePage} / {totalPages}
        </span>

        <button
          type="button"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          aria-label="Следующая страница"
          className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground hover:border-primary/40 disabled:opacity-40 disabled:pointer-events-none transition-colors"
        >
          {!compact && <span>Вперёд</span>}
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </nav>
  );
}
