import { Activity, Flame, Footprints, TrendingDown, TrendingUp } from 'lucide-react';
import type { DaySummary } from '@/entities/diary/model/store';
import type { UserProfile } from '@/entities/session/model/store';
import { Card, CardContent } from '@/shared/ui/card';

interface CalorieTelemetryCardProps {
  dateKey?: string;
  summary: DaySummary;
  profile: UserProfile | null;
  isLoading?: boolean;
}

export function CalorieTelemetryCard({ dateKey, summary, profile, isLoading }: CalorieTelemetryCardProps) {
  const tdee = profile?.tdee ?? 2400;
  const activeKcal = summary.active_kcal ?? 0;
  const steps = summary.steps ?? 0;
  const effectiveBurn = Math.max(summary.burned_kcal, activeKcal);
  const totalBurn = tdee + effectiveBurn;
  const hasHealth = steps > 0 || activeKcal > 0;
  const hasEntries = summary.eaten_kcal > 0 || effectiveBurn > 0;
  const actualDeficit = Math.round(totalBurn - summary.eaten_kcal);
  const progressPct = Math.min(100, Math.round((summary.eaten_kcal / Math.max(totalBurn, 1)) * 100));
  const isSurplus = actualDeficit < 0;

  const macroTotal = Math.max(1, summary.protein_g + summary.fat_g + summary.carbs_g);
  const pPct = hasEntries ? Math.round((summary.protein_g / macroTotal) * 100) : 0;
  const fPct = hasEntries ? Math.round((summary.fat_g / macroTotal) * 100) : 0;
  const cPct = hasEntries ? Math.max(0, 100 - pPct - fPct) : 0;

  return (
    <Card className={`overflow-hidden transition-opacity duration-150 ${isLoading ? 'opacity-60' : ''}`}>
      <CardContent className="p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-widest text-muted-foreground">
              {!hasEntries ? 'Суточная норма' : isSurplus ? 'Профицит за день' : 'Дефицит за день'}
            </p>
            <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              {!hasEntries ? (
                <span className="text-3xl font-bold tracking-tight text-foreground">{tdee}</span>
              ) : (
                <span className={`text-3xl font-bold tracking-tight ${isSurplus ? 'text-destructive' : 'text-primary'}`}>
                  {isSurplus ? `+${Math.abs(actualDeficit)}` : `−${actualDeficit}`}
                </span>
              )}
              <span className="text-xs text-muted-foreground">ккал</span>
            </div>
          </div>

          <div className="text-right tabular-nums">
            <div className="inline-flex items-center gap-1 rounded-sm border border-border bg-secondary px-2 py-1 text-xs">
              {isSurplus ? (
                <TrendingUp className="h-3.5 w-3.5 text-destructive" />
              ) : (
                <TrendingDown className="h-3.5 w-3.5 text-primary" />
              )}
              <span className="text-muted-foreground">Расход:</span>
              <span className="font-semibold text-foreground">{Math.round(totalBurn)}</span>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {activeKcal > summary.burned_kcal
                ? `Норма ${tdee} + активн. ${Math.round(activeKcal)}`
                : `Норма ${tdee} + трен. ${Math.round(summary.burned_kcal)}`}
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <div
            role="progressbar"
            aria-label="Потреблённые калории относительно дневного расхода"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPct}
            className="h-2 w-full overflow-hidden rounded-sm bg-secondary"
          >
            <div
              key={dateKey}
              className={`h-full transition-[width] duration-300 ${isSurplus ? 'bg-destructive' : 'bg-primary'}`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-y-1 text-xs tabular-nums text-muted-foreground">
            <span>
              Съедено: <strong className="text-foreground">{Math.round(summary.eaten_kcal)}</strong> ккал
            </span>
            <span className="inline-flex items-center gap-1 text-warning">
              <Flame className="h-3.5 w-3.5" />
              Тренировки: <strong>{Math.round(summary.burned_kcal)}</strong> ккал
            </span>
          </div>

          {hasHealth && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs tabular-nums">
              {steps > 0 && (
                <span className="inline-flex items-center gap-1.5 text-info">
                  <Footprints className="h-3.5 w-3.5" />
                  <span>
                    <strong className="text-foreground">{steps.toLocaleString('ru-RU')}</strong> шагов
                  </span>
                </span>
              )}
              {activeKcal > 0 && (
                <span className="inline-flex items-center gap-1 text-primary">
                  <Activity className="h-3.5 w-3.5" />
                  <span>
                    Apple Health: <strong>{Math.round(activeKcal)}</strong> ккал
                  </span>
                </span>
              )}
            </div>
          )}
        </div>

        <div className="space-y-2 pt-1 border-t border-border">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-md bg-background/70 px-2.5 py-2 border border-border/60">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                Белки
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {Math.round(summary.protein_g)}{' '}
                <span className="text-[11px] font-normal text-muted-foreground">г</span>
              </div>
            </div>
            <div className="rounded-md bg-background/70 px-2.5 py-2 border border-border/60">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                Жиры
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {Math.round(summary.fat_g)}{' '}
                <span className="text-[11px] font-normal text-muted-foreground">г</span>
              </div>
            </div>
            <div className="rounded-md bg-background/70 px-2.5 py-2 border border-border/60">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="h-1.5 w-1.5 rounded-full bg-info" />
                Углеводы
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {Math.round(summary.carbs_g)}{' '}
                <span className="text-[11px] font-normal text-muted-foreground">г</span>
              </div>
            </div>
          </div>

          {hasEntries && summary.eaten_kcal > 0 && (
            <div className="h-1 w-full overflow-hidden rounded-full bg-secondary flex">
              <div className="h-full bg-primary" style={{ width: `${pPct}%` }} />
              <div className="h-full bg-warning" style={{ width: `${fPct}%` }} />
              <div className="h-full bg-info" style={{ width: `${cPct}%` }} />
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
