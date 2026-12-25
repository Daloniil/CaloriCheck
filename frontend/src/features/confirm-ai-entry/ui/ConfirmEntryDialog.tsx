import { useEffect, useState } from 'react';
import { Calendar, Check, Dumbbell, Flame, Pencil, Trash2, Utensils, X } from 'lucide-react';
import type { AIParsedDraft } from '@/entities/diary/model/store';
import { Button } from '@/shared/ui/button';
import { Badge } from '@/shared/ui/badge';
import { Input } from '@/shared/ui/input';

interface ConfirmEntryDialogProps {
  draft: AIParsedDraft | null;
  onCancel: () => void;
  onConfirm: (edited: AIParsedDraft) => Promise<void>;
}

export function ConfirmEntryDialog({ draft, onCancel, onConfirm }: ConfirmEntryDialogProps) {
  const [edited, setEdited] = useState<AIParsedDraft | null>(draft);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setEdited(draft ? structuredClone(draft) : null);
  }, [draft]);

  useEffect(() => {
    if (!edited) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [edited, isSaving, onCancel]);

  if (!edited) return null;

  const mealUpdates = edited.meal_updates ?? [];
  const mealDeletes = edited.meal_deletes ?? [];
  const workoutUpdates = edited.workout_updates ?? [];
  const workoutDeletes = edited.workout_deletes ?? [];

  const updateItemGrams = (mealIdx: number, itemIdx: number, grams: number) => {
    setEdited((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      const item = next.meals[mealIdx].items[itemIdx];
      const safeGrams = Math.max(0, grams);
      const prevGrams = item.grams || 100;
      const k100 = item.kcal_100g || (item.kcal / prevGrams) * 100;
      const p100 = item.protein_100g || (item.protein_g / prevGrams) * 100;
      const f100 = item.fat_100g || (item.fat_g / prevGrams) * 100;
      const c100 = item.carbs_100g || (item.carbs_g / prevGrams) * 100;
      item.grams = safeGrams;
      item.kcal = Math.round((k100 * safeGrams) / 10) / 10;
      item.protein_g = Math.round((p100 * safeGrams) / 10) / 10;
      item.fat_g = Math.round((f100 * safeGrams) / 10) / 10;
      item.carbs_g = Math.round((c100 * safeGrams) / 10) / 10;
      return next;
    });
  };

  const removeItem = (mealIdx: number, itemIdx: number) => {
    setEdited((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      next.meals[mealIdx].items.splice(itemIdx, 1);
      return next;
    });
  };

  const removeWorkout = (wkIdx: number) => {
    setEdited((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      next.workouts.splice(wkIdx, 1);
      return next;
    });
  };

  const removeAction = (
    key: 'meal_updates' | 'meal_deletes' | 'workout_updates' | 'workout_deletes',
    idx: number,
  ) => {
    setEdited((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      next[key]?.splice(idx, 1);
      return next;
    });
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onConfirm(edited);
    } finally {
      setIsSaving(false);
    }
  };

  const hasAnyAction =
    edited.meals.some((m) => m.items.length > 0) ||
    edited.workouts.length > 0 ||
    mealUpdates.length > 0 ||
    mealDeletes.length > 0 ||
    workoutUpdates.length > 0 ||
    workoutDeletes.length > 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-draft-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-3"
    >
      <div className="w-full max-w-lg max-h-[88vh] flex flex-col rounded-lg border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <h2 id="confirm-draft-title" className="text-sm font-semibold text-foreground">
              Подтверди действие
            </h2>
            <p className="text-xs text-muted-foreground line-clamp-1">«{edited.transcript}»</p>
          </div>
          <Button variant="ghost" size="icon" aria-label="Закрыть" onClick={onCancel}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="overflow-y-auto p-4 space-y-4">
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Calendar className="h-3.5 w-3.5 text-primary" />
              <span>Дата</span>
            </div>
            <Input
              type="date"
              aria-label="Дата записи"
              value={edited.entry_date}
              onChange={(e) => setEdited({ ...edited, entry_date: e.target.value })}
              className="h-8 w-36 text-xs tabular-nums"
            />
          </div>

          {edited.assistant_note && (
            <p className="text-xs text-secondary-foreground bg-secondary/60 border border-border rounded-md px-3 py-2">
              {edited.assistant_note}
            </p>
          )}

          {/* NEW MEALS */}
          {edited.meals.map((meal, mIdx) => (
            <div key={`add-m-${mIdx}`} className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <Utensils className="h-3.5 w-3.5 text-primary" />
                <span>Добавить: {meal.title || 'Приём пищи'}</span>
              </div>
              <div className="space-y-2">
                {meal.items.map((item, iIdx) => (
                  <div key={iIdx} className="rounded-md border border-border bg-background p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-medium text-foreground">{item.name}</div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          {item.brand && <span className="text-[11px] text-muted-foreground">{item.brand}</span>}
                          {item.source && <Badge variant="secondary">{item.source}</Badge>}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        aria-label={`Удалить ${item.name}`}
                        onClick={() => removeItem(mIdx, iIdx)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="number"
                          min={0}
                          aria-label={`Граммы для ${item.name}`}
                          value={item.grams}
                          onChange={(e) => updateItemGrams(mIdx, iIdx, Number(e.target.value))}
                          className="h-8 w-20 text-xs tabular-nums"
                        />
                        <span className="text-xs text-muted-foreground">г</span>
                      </div>
                      <div className="flex items-center gap-2 text-xs tabular-nums">
                        <span className="font-semibold text-primary">{Math.round(item.kcal)} ккал</span>
                        <span className="text-muted-foreground">
                          Б {item.protein_g} · Ж {item.fat_g} · У {item.carbs_g}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {/* NEW WORKOUTS */}
          {edited.workouts.map((wk, wIdx) => (
            <div key={`add-w-${wIdx}`} className="rounded-md border border-warning/30 bg-warning/5 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Dumbbell className="h-4 w-4 text-warning" />
                  <span className="text-sm font-medium text-foreground">{wk.title}</span>
                  <Badge variant="warning">{wk.category}</Badge>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  aria-label={`Удалить тренировку ${wk.title}`}
                  onClick={() => removeWorkout(wIdx)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="flex items-center justify-between text-xs tabular-nums">
                <span className="text-muted-foreground">{wk.duration_min} мин</span>
                <span className="flex items-center gap-1 font-semibold text-warning">
                  <Flame className="h-3.5 w-3.5" />−{Math.round(wk.burned_kcal)} ккал
                </span>
              </div>
            </div>
          ))}

          {/* EDIT MEALS */}
          {mealUpdates.map((upd, idx) => (
            <div key={`upd-m-${idx}`} className="rounded-md border border-info/35 bg-info/5 p-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Pencil className="h-3.5 w-3.5 text-info" />
                    <span className="text-sm font-semibold text-foreground">Изменить: {upd.title}</span>
                  </div>
                  {upd.change_summary && <p className="text-xs text-info/90">{upd.change_summary}</p>}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  aria-label="Отменить изменение"
                  onClick={() => removeAction('meal_updates', idx)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="space-y-1 border-t border-border/50 pt-2">
                {upd.items.map((it, i) => (
                  <div key={i} className="flex items-center justify-between text-xs tabular-nums text-muted-foreground">
                    <span className="text-secondary-foreground">{it.name} ({Math.round(it.grams)} г)</span>
                    <span className="text-primary font-medium">{Math.round(it.kcal)} ккал</span>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {/* EDIT WORKOUTS */}
          {workoutUpdates.map((upd, idx) => (
            <div key={`upd-w-${idx}`} className="rounded-md border border-info/35 bg-info/5 p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Pencil className="h-3.5 w-3.5 text-info" />
                  <span className="text-sm font-semibold text-foreground">Изменить: {upd.title}</span>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  aria-label="Отменить изменение тренировки"
                  onClick={() => removeAction('workout_updates', idx)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              {upd.change_summary && <p className="text-xs text-info/90">{upd.change_summary}</p>}
              <div className="flex items-center justify-between text-xs tabular-nums text-muted-foreground">
                <span>{upd.duration_min} мин</span>
                <span className="text-warning font-semibold">−{Math.round(upd.burned_kcal)} ккал</span>
              </div>
            </div>
          ))}

          {/* DELETE MEALS & WORKOUTS */}
          {mealDeletes.map((del, idx) => (
            <div key={`del-m-${idx}`} className="rounded-md border border-destructive/40 bg-destructive/10 p-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                <span className="text-foreground font-medium">Удалить приём пищи: {del.title}</span>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                aria-label="Не удалять"
                onClick={() => removeAction('meal_deletes', idx)}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}

          {workoutDeletes.map((del, idx) => (
            <div key={`del-w-${idx}`} className="rounded-md border border-destructive/40 bg-destructive/10 p-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                <span className="text-foreground font-medium">Удалить тренировку: {del.title}</span>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                aria-label="Не удалять"
                onClick={() => removeAction('workout_deletes', idx)}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>

        <div className="border-t border-border p-4 flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={isSaving}>
            Отмена
          </Button>
          <Button onClick={handleSave} disabled={isSaving || !hasAnyAction}>
            <Check className="h-4 w-4" />
            {isSaving ? 'Применяю...' : 'Применить'}
          </Button>
        </div>
      </div>
    </div>
  );
}
