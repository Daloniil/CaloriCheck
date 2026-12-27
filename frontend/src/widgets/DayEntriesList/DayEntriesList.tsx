import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Clock, Dumbbell, Flame, Mic, Trash2, Utensils, X } from 'lucide-react';
import type { MealEntry, WorkoutEntry } from '@/entities/diary/model/store';
import { Button } from '@/shared/ui/button';
import { Badge } from '@/shared/ui/badge';
import { Card } from '@/shared/ui/card';

interface DayEntriesListProps {
  meals: MealEntry[];
  workouts: WorkoutEntry[];
  isLoading: boolean;
  onDeleteMeal: (id: string) => void;
  onDeleteWorkout: (id: string) => void;
}

function formatTimeOnly(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  } catch {
    return '';
  }
}

interface SwipeableCardProps {
  onRequestDelete: () => void;
  onOpen: () => void;
  children: React.ReactNode;
}

function SwipeableCard({ onRequestDelete, onOpen, children }: SwipeableCardProps) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number; base: number; locked: 'x' | 'y' | null } | null>(null);
  const movedRef = useRef(false);

  const REVEAL_WIDTH = 92;

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    movedRef.current = false;
    startRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      base: offset,
      locked: null,
    };
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const st = startRef.current;
    if (!st || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - st.x;
    const dy = e.touches[0].clientY - st.y;

    if (!st.locked) {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        // Only intercept left-swipe (or closing an already-open delete tray); let right-swipe bubble to day carousel!
        if (dx < 0 || st.base < 0) {
          st.locked = 'x';
          setDragging(true);
          movedRef.current = true;
          e.stopPropagation();
        } else {
          return;
        }
      } else if (Math.abs(dy) > 8) {
        st.locked = 'y';
      }
    }

    if (st.locked === 'x') {
      e.stopPropagation();
      const next = Math.max(-REVEAL_WIDTH, Math.min(0, st.base + dx));
      setOffset(next);
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const st = startRef.current;
    startRef.current = null;
    setDragging(false);
    if (!st || st.locked !== 'x') return;
    e.stopPropagation();
    if (offset < -REVEAL_WIDTH * 0.45) {
      setOffset(-REVEAL_WIDTH);
    } else {
      setOffset(0);
    }
  };

  return (
    <div className="relative overflow-hidden rounded-lg">
      {/* Telegram-style red Delete action — hidden until actually swiped left */}
      <div
        className={`absolute inset-y-0 right-0 w-[92px] flex items-center justify-center bg-destructive transition-opacity duration-150 ${
          offset < -2 ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOffset(0);
            onRequestDelete();
          }}
          className="h-full w-full flex flex-col items-center justify-center gap-1 text-destructive-foreground text-[11px] font-semibold"
        >
          <Trash2 className="h-4 w-4" />
          Удалить
        </button>
      </div>

      {/* Sliding foreground card */}
      <div
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onClick={() => {
          if (movedRef.current) return;
          if (offset < 0) {
            setOffset(0);
            return;
          }
          onOpen();
        }}
        className={`relative z-10 cursor-pointer ${
          dragging ? '' : 'transition-transform duration-200 ease-out'
        }`}
        style={{ transform: `translateX(${offset}px)` }}
      >
        {children}
      </div>
    </div>
  );
}

type DetailTarget =
  | { kind: 'meal'; entry: MealEntry }
  | { kind: 'workout'; entry: WorkoutEntry };

type DeleteTarget =
  | { kind: 'meal'; id: string; title: string }
  | { kind: 'workout'; id: string; title: string };

export function DayEntriesList({
  meals,
  workouts,
  isLoading,
  onDeleteMeal,
  onDeleteWorkout,
}: DayEntriesListProps) {
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DeleteTarget | null>(null);
  const [mealsOpen, setMealsOpen] = useState(false);
  const [workoutsOpen, setWorkoutsOpen] = useState(false);

  const totalMealsKcal = Math.round(meals.reduce((s, m) => s + m.total_kcal, 0));
  const totalWorkoutsKcal = Math.round(workouts.reduce((s, w) => s + w.burned_kcal, 0));

  useEffect(() => {
    if (!detail && !pendingDelete) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingDelete(null);
        setDetail(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [detail, pendingDelete]);

  if (isLoading && meals.length === 0 && workouts.length === 0) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Загрузка записей">
        {[1, 2].map((i) => (
          <div key={i} className="h-20 rounded-lg border border-border bg-card animate-pulse" />
        ))}
      </div>
    );
  }

  if (meals.length === 0 && workouts.length === 0) {
    return (
      <Card role="status" className="p-6 text-center space-y-3">
        <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-primary/25 bg-primary/10 text-primary">
          <Mic className="h-4 w-4" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-semibold text-foreground">За этот день пока нет записей</p>
          <p className="text-xs text-muted-foreground">
            Нажми на сферу внизу и продиктуй голосом, например:
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-1.5 pt-1">
          <span className="rounded-sm border border-border bg-secondary/70 px-2.5 py-1 text-[11px] text-secondary-foreground">
            «200 г куриной грудки и гречка»
          </span>
          <span className="rounded-sm border border-border bg-secondary/70 px-2.5 py-1 text-[11px] text-secondary-foreground">
            «Бегал 40 минут сегодня»
          </span>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      {meals.length > 0 && (
        <section aria-labelledby="meals-heading" className="rounded-lg border border-border bg-card overflow-hidden">
          <button
            id="meals-heading"
            type="button"
            aria-expanded={mealsOpen}
            onClick={() => setMealsOpen((prev) => !prev)}
            className="w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-secondary/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-primary/25 bg-primary/10 text-primary">
                <Utensils className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-foreground tabular-nums">
                  Питание: <span className="text-primary">{totalMealsKcal} ккал</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Записей: {meals.length}
                </div>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${
                mealsOpen ? 'rotate-180 text-primary' : ''
              }`}
            />
          </button>

          <div
            className={`grid transition-[grid-template-rows] duration-250 ease-out ${
              mealsOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
            }`}
          >
            <div className="overflow-hidden">
              <ul role="list" className="space-y-2 p-3 pt-1 border-t border-border/60">
                {meals.map((meal) => {
                  const singleItem = meal.items.length === 1 ? meal.items[0] : null;
                  const displayName = singleItem ? singleItem.name : meal.title;
                  const displayGrams = singleItem ? Math.round(singleItem.grams) : null;
                  return (
                    <li key={meal.id}>
                      <SwipeableCard
                        onOpen={() => setDetail({ kind: 'meal', entry: meal })}
                        onRequestDelete={() => setPendingDelete({ kind: 'meal', id: meal.id, title: displayName })}
                      >
                        <Card className="p-3.5 space-y-2 bg-background hover:border-primary/35 transition-colors">
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <span className="text-sm font-semibold text-foreground break-words">
                                  {displayName}
                                </span>
                                {displayGrams != null && displayGrams > 0 && (
                                  <span className="text-xs text-muted-foreground tabular-nums shrink-0">
                                    {displayGrams} г
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2.5 text-xs tabular-nums font-medium">
                                <span className="text-primary">Б {Math.round(meal.protein_g)}г</span>
                                <span className="text-warning">Ж {Math.round(meal.fat_g)}г</span>
                                <span className="text-info">У {Math.round(meal.carbs_g)}г</span>
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <span className="text-sm font-bold tabular-nums text-foreground">
                                {Math.round(meal.total_kcal)}{' '}
                                <span className="text-[11px] font-normal text-muted-foreground">ккал</span>
                              </span>
                              <ChevronRight className="h-4 w-4 text-muted-foreground/70" />
                            </div>
                          </div>

                          {meal.items.length > 1 && (
                            <div className="border-t border-border/60 pt-2 space-y-1">
                              {meal.items.slice(0, 3).map((it, idx) => (
                                <div key={idx} className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                                  <span className="truncate pr-2 text-secondary-foreground">
                                    {it.name} <span className="text-muted-foreground">({Math.round(it.grams)} г)</span>
                                  </span>
                                  <span className="shrink-0">{Math.round(it.kcal)} ккал</span>
                                </div>
                              ))}
                              {meal.items.length > 3 && (
                                <p className="text-[11px] text-primary">
                                  + ещё {meal.items.length - 3} — нажми для деталей
                                </p>
                              )}
                            </div>
                          )}
                        </Card>
                      </SwipeableCard>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </section>
      )}

      {workouts.length > 0 && (
        <section aria-labelledby="workouts-heading" className="rounded-lg border border-warning/25 bg-card overflow-hidden">
          <button
            id="workouts-heading"
            type="button"
            aria-expanded={workoutsOpen}
            onClick={() => setWorkoutsOpen((prev) => !prev)}
            className="w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-secondary/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-warning/30 bg-warning/10 text-warning">
                <Dumbbell className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-foreground tabular-nums">
                  Тренировки: <span className="text-warning">−{totalWorkoutsKcal} ккал</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Записей: {workouts.length}
                </div>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${
                workoutsOpen ? 'rotate-180 text-warning' : ''
              }`}
            />
          </button>

          <div
            className={`grid transition-[grid-template-rows] duration-250 ease-out ${
              workoutsOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
            }`}
          >
            <div className="overflow-hidden">
              <ul role="list" className="space-y-2 p-3 pt-1 border-t border-border/60">
                {workouts.map((wk) => (
                  <li key={wk.id}>
                    <SwipeableCard
                      onOpen={() => setDetail({ kind: 'workout', entry: wk })}
                      onRequestDelete={() => setPendingDelete({ kind: 'workout', id: wk.id, title: wk.title })}
                    >
                      <Card className="p-3.5 flex items-center justify-between gap-3 bg-background border-warning/25 hover:border-warning/50 transition-colors">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="warning">{wk.category}</Badge>
                            <span className="text-sm font-semibold text-foreground truncate">{wk.title}</span>
                          </div>
                          <p className="text-xs text-muted-foreground tabular-nums">{wk.duration_min} мин</p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="inline-flex items-center gap-1 text-sm font-bold tabular-nums text-warning">
                            <Flame className="h-3.5 w-3.5" />−{Math.round(wk.burned_kcal)}
                          </span>
                          <ChevronRight className="h-4 w-4 text-muted-foreground/70" />
                        </div>
                      </Card>
                    </SwipeableCard>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* Entry Detail Modal rendered in document.body Portal so it stays strictly inside viewport */}
      {detail &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            onClick={() => setDetail(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md max-h-[82vh] flex flex-col rounded-xl border border-border bg-card shadow-2xl overflow-hidden animate-day-enter"
            >
              <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {detail.kind === 'workout' && (
                      <Badge variant="warning">{detail.entry.category}</Badge>
                    )}
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
                      <Clock className="h-3 w-3" />
                      {formatTimeOnly(detail.entry.created_at)}
                    </span>
                  </div>
                  <h3 className="mt-1.5 text-base font-semibold text-foreground break-words">
                    {detail.entry.title}
                  </h3>
                </div>
                <Button variant="ghost" size="icon" className="shrink-0" aria-label="Закрыть" onClick={() => setDetail(null)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>

              <div className="overflow-y-auto p-4 space-y-4">
                {detail.kind === 'meal' ? (
                  <>
                    <div className="grid grid-cols-4 gap-2 text-center tabular-nums">
                      <div className="rounded-md border border-border bg-background p-2.5">
                        <div className="text-[11px] text-muted-foreground">Ккал</div>
                        <div className="mt-0.5 text-sm font-bold text-foreground">
                          {Math.round(detail.entry.total_kcal)}
                        </div>
                      </div>
                      <div className="rounded-md border border-primary/25 bg-background p-2.5">
                        <div className="text-[11px] text-primary">Белки</div>
                        <div className="mt-0.5 text-sm font-bold text-primary">
                          {Math.round(detail.entry.protein_g)}г
                        </div>
                      </div>
                      <div className="rounded-md border border-warning/25 bg-background p-2.5">
                        <div className="text-[11px] text-warning">Жиры</div>
                        <div className="mt-0.5 text-sm font-bold text-warning">
                          {Math.round(detail.entry.fat_g)}г
                        </div>
                      </div>
                      <div className="rounded-md border border-info/25 bg-background p-2.5">
                        <div className="text-[11px] text-info">Углеводы</div>
                        <div className="mt-0.5 text-sm font-bold text-info">
                          {Math.round(detail.entry.carbs_g)}г
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Состав ({detail.entry.items.length})
                      </p>
                      <div className="space-y-2">
                        {detail.entry.items.map((it, idx) => (
                          <div key={idx} className="rounded-md border border-border bg-background p-3 space-y-1.5">
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-sm font-medium text-foreground break-words">{it.name}</span>
                              <span className="text-xs font-semibold tabular-nums text-foreground shrink-0">
                                {Math.round(it.kcal)} ккал
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-xs tabular-nums">
                              <span className="text-muted-foreground">{Math.round(it.grams)} г</span>
                              <span className="flex items-center gap-2 font-medium">
                                <span className="text-primary">Б {Math.round(it.protein_g)}</span>
                                <span className="text-warning">Ж {Math.round(it.fat_g)}</span>
                                <span className="text-info">У {Math.round(it.carbs_g)}</span>
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5 tabular-nums">
                    <div className="rounded-md border border-border bg-background p-3">
                      <div className="text-xs text-muted-foreground">Длительность</div>
                      <div className="mt-1 text-lg font-bold text-foreground">
                        {detail.entry.duration_min}{' '}
                        <span className="text-xs font-normal text-muted-foreground">мин</span>
                      </div>
                    </div>
                    <div className="rounded-md border border-warning/30 bg-background p-3">
                      <div className="text-xs text-warning">Сожжено</div>
                      <div className="mt-1 text-lg font-bold text-warning">
                        −{Math.round(detail.entry.burned_kcal)} <span className="text-xs font-normal">ккал</span>
                      </div>
                    </div>
                  </div>
                )}

                {detail.entry.raw_transcript && (
                  <div className="rounded-md border border-border/70 bg-secondary/40 px-3 py-2">
                    <p className="text-[11px] text-muted-foreground">Голосовая запись:</p>
                    <p className="mt-0.5 text-xs text-secondary-foreground italic break-words">
                      «{detail.entry.raw_transcript}»
                    </p>
                  </div>
                )}
              </div>

              <div className="border-t border-border p-3.5 flex items-center justify-between gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    const target: DeleteTarget = {
                      kind: detail.kind,
                      id: detail.entry.id,
                      title: detail.entry.title,
                    };
                    setDetail(null);
                    setPendingDelete(target);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Удалить
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setDetail(null)}>
                  Закрыть
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Delete Confirmation Dialog rendered in document.body Portal */}
      {pendingDelete &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            onClick={() => setPendingDelete(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-xs rounded-xl border border-border bg-card p-4 space-y-4 shadow-2xl animate-day-enter"
            >
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">Удалить запись?</h3>
                <p className="text-xs text-muted-foreground break-words">
                  «{pendingDelete.title}» будет удалена из дневника.
                </p>
              </div>
              <div className="flex items-center justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setPendingDelete(null)}>
                  Отмена
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    if (pendingDelete.kind === 'meal') onDeleteMeal(pendingDelete.id);
                    else onDeleteWorkout(pendingDelete.id);
                    setPendingDelete(null);
                  }}
                >
                  Удалить
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
