import { useEffect, useRef } from 'react';

interface WheelPickerProps {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}

const ITEM_HEIGHT = 36;

export function WheelPicker({
  label,
  unit,
  value,
  min,
  max,
  step = 1,
  onChange,
}: WheelPickerProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrollTimerRef = useRef<number | null>(null);
  const isProgrammaticRef = useRef(false);

  const count = Math.round((max - min) / step) + 1;
  const items = Array.from({ length: count }, (_, i) => Number((min + i * step).toFixed(1)));
  const selectedIndex = Math.max(
    0,
    Math.min(items.length - 1, Math.round((value - min) / step)),
  );

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const targetTop = selectedIndex * ITEM_HEIGHT;
    if (Math.abs(el.scrollTop - targetTop) > 2) {
      isProgrammaticRef.current = true;
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
      window.setTimeout(() => {
        isProgrammaticRef.current = false;
      }, 260);
    }
  }, [selectedIndex]);

  const handleScroll = () => {
    if (isProgrammaticRef.current) return;
    const el = listRef.current;
    if (!el) return;
    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current);
    }
    scrollTimerRef.current = window.setTimeout(() => {
      const idx = Math.max(0, Math.min(items.length - 1, Math.round(el.scrollTop / ITEM_HEIGHT)));
      const nextVal = items[idx];
      if (nextVal !== value) {
        onChange(nextVal);
      }
    }, 60);
  };

  return (
    <div className="flex flex-col items-center space-y-1.5 select-none">
      <span className="text-[11px] font-medium text-muted-foreground">
        {label} <span className="opacity-70">({unit})</span>
      </span>

      <div className="relative h-[108px] w-full overflow-hidden rounded-md border border-border bg-background">
        {/* Center selection highlight bar */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-1 top-1/2 -translate-y-1/2 h-[36px] rounded-sm border border-primary/30 bg-primary/10"
        />
        {/* Top & bottom fade masks */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-8 bg-gradient-to-b from-background to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-8 bg-gradient-to-t from-background to-transparent"
        />

        <div
          ref={listRef}
          onScroll={handleScroll}
          role="listbox"
          aria-label={`${label} (${unit})`}
          className="h-full w-full overflow-y-auto overflow-x-hidden touch-pan-y overscroll-contain no-scrollbar snap-y snap-mandatory py-[36px]"
        >
          {items.map((num, idx) => {
            const isSelected = idx === selectedIndex;
            return (
              <button
                key={num}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(num);
                  listRef.current?.scrollTo({ top: idx * ITEM_HEIGHT, behavior: 'smooth' });
                }}
                className={`h-[36px] w-full snap-center flex items-center justify-center tabular-nums transition-colors duration-150 ${
                  isSelected
                    ? 'text-[15px] font-bold text-primary'
                    : 'text-xs text-muted-foreground/75 hover:text-foreground'
                }`}
              >
                {num}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
