import { useEffect, useState } from 'react';

export function formatFastEta(
  elapsedSec: number,
  displayPct: number,
  priorTotalSec: number,
): string {
  if (displayPct >= 90) return 'Почти готово…';
  const frac = Math.max(0.08, Math.min(0.95, displayPct / 100));

  // Blend fast prior with observed pace so ETA is immediately useful and never jumps wildly
  const observedTotal = elapsedSec > 1 ? elapsedSec / frac : priorTotalSec;
  const weight = Math.min(0.75, Math.max(0, (elapsedSec - 1) / (priorTotalSec * 0.9)));
  const estTotal = priorTotalSec * (1 - weight) + observedTotal * weight;
  const remaining = Math.max(2, Math.min(120, Math.round(estTotal - elapsedSec)));

  if (remaining < 60) return `~${remaining} сек`;
  const m = Math.floor(remaining / 60);
  const s = remaining % 60;
  return s > 0 ? `~${m} мин ${s} с` : `~${m} мин`;
}

export function formatElapsed(elapsedSec: number): string {
  const sec = Math.max(0, Math.floor(elapsedSec));
  if (sec < 60) return `${sec} с`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function useSmoothJobProgress(
  active: boolean,
  progress: number | undefined,
  nextCap: number | undefined,
  startedAt: number | undefined,
  priorTotalSec = 8,
) {
  const [visualPct, setVisualPct] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!active) {
      setVisualPct(0);
      return;
    }
    setNowMs(Date.now());
    setVisualPct((prev) => Math.max(prev, progress ?? 8));
  }, [active, progress]);

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
      setVisualPct((prev) => {
        const floor = progress ?? 8;
        const cap = Math.max(floor, nextCap ?? Math.min(98, floor + 14));
        const base = Math.max(prev, floor);
        if (base >= cap) return base;
        const step = Math.max(0.35, (cap - base) * 0.14);
        return Math.min(cap, base + step);
      });
    }, 250);
    return () => window.clearInterval(id);
  }, [active, progress, nextCap]);

  const shownPct = Math.min(99, Math.max(1, Math.round(visualPct || progress || 8)));
  const elapsedSec = startedAt ? Math.max(0, Math.floor((nowMs - startedAt) / 1000)) : 0;
  const etaText = formatFastEta(elapsedSec, shownPct, priorTotalSec);

  return { shownPct, elapsedSec, etaText };
}
