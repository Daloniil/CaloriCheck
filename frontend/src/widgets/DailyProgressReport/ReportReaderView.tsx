import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Award,
  CalendarRange,
  CheckCircle2,
  Dumbbell,
  Flame,
  Footprints,
  PieChart,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import {
  parseReportContent,
  splitInlineBold,
  tryParseStructuredReport,
  type ReportSectionKind,
} from './parseReportContent';
import { getAvgKcal, getAvgProtein, getLoggedDays, type DailyProReport } from './types';

interface ReportReaderViewProps {
  report: DailyProReport;
  previousReport: DailyProReport | null;
}

function RichText({ text }: { text: string }) {
  const parts = splitInlineBold(text);
  return (
    <>
      {parts.map((part, i) =>
        part.bold ? (
          <strong key={i} className="font-semibold text-foreground">
            {part.text}
          </strong>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

function DeltaPill({
  delta,
  unit,
  positiveIsGood = false,
}: {
  delta: number;
  unit: string;
  positiveIsGood?: boolean;
}) {
  if (!delta) return null;
  const good = positiveIsGood ? delta > 0 : delta < 0;
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-mono font-medium tabular-nums ${
        good ? 'bg-primary/15 text-primary' : 'bg-warning/15 text-warning'
      }`}
    >
      {delta > 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
      {delta > 0 ? `+${delta}` : delta}
      {unit}
    </span>
  );
}

function SectionIcon({ kind }: { kind: ReportSectionKind | string }) {
  switch (kind) {
    case 'verdict':
      return <Award className="h-3.5 w-3.5 text-info" />;
    case 'calories':
      return <Flame className="h-3.5 w-3.5 text-primary" />;
    case 'macros':
      return <PieChart className="h-3.5 w-3.5 text-info" />;
    case 'activity':
      return <Dumbbell className="h-3.5 w-3.5 text-warning" />;
    case 'action_plan':
      return <Target className="h-3.5 w-3.5 text-primary" />;
    default:
      return <Activity className="h-3.5 w-3.5 text-muted-foreground" />;
  }
}

export function ReportReaderView({ report, previousReport }: ReportReaderViewProps) {
  const m = report.metrics;
  const pDays = report.period_days || m?.period_days || 14;
  const avgKcal = getAvgKcal(m);
  const avgProtein = getAvgProtein(m);
  const loggedDays = getLoggedDays(m);
  const prevKcal = previousReport ? getAvgKcal(previousReport.metrics) : 0;
  const prevProtein = previousReport ? getAvgProtein(previousReport.metrics) : 0;

  const targetKcal = m?.daily_target_kcal ?? 0;
  const proteinTarget = m?.protein_target_g ?? 0;
  const proteinPctOfTarget =
    proteinTarget > 0 ? Math.min(100, Math.round((avgProtein / proteinTarget) * 100)) : 0;
  const consistencyPct =
    m?.consistency_pct ?? Math.min(100, Math.round((loggedDays / Math.max(1, pDays)) * 100));

  const daysIn = m?.days_in_target ?? 0;
  const daysUnder = m?.days_under_target ?? 0;
  const daysOver = m?.days_over_target ?? 0;
  const totalSplitDays = daysIn + daysUnder + daysOver;

  const v2 = tryParseStructuredReport(report.content);
  const legacySections = v2 ? [] : parseReportContent(report.content);

  return (
    <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
      {/* 1. V2 Structured Hero Verdict + Win/Focus Highlights */}
      {v2 && (
        <div className="space-y-2.5">
          <div
            className={`rounded-xl border p-4 space-y-2 ${
              v2.verdict.tone === 'positive'
                ? 'border-primary/35 bg-primary/[0.06]'
                : v2.verdict.tone === 'attention'
                  ? 'border-warning/35 bg-warning/[0.06]'
                  : 'border-info/35 bg-info/[0.06]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase ${
                  v2.verdict.tone === 'positive'
                    ? 'bg-primary/20 text-primary'
                    : v2.verdict.tone === 'attention'
                      ? 'bg-warning/20 text-warning'
                      : 'bg-info/20 text-info'
                }`}
              >
                <Sparkles className="h-3 w-3" />
                {v2.verdict.badge}
              </span>
              {typeof m?.current_streak_days === 'number' && m.current_streak_days >= 2 && (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono text-primary tabular-nums">
                  <Flame className="h-3 w-3" />
                  Серия {m.current_streak_days} дн.
                </span>
              )}
            </div>
            {v2.verdict.headline && (
              <h4 className="text-sm font-bold text-foreground leading-snug">
                {v2.verdict.headline}
              </h4>
            )}
            {v2.verdict.summary && (
              <p className="text-xs text-secondary-foreground leading-relaxed">
                {v2.verdict.summary}
              </p>
            )}
          </div>

          {v2.highlights.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {v2.highlights.map((h, i) => {
                const isWin = h.type === 'win';
                return (
                  <div
                    key={i}
                    className={`rounded-xl border p-3 space-y-1 ${
                      isWin
                        ? 'border-primary/25 bg-background/80'
                        : 'border-warning/25 bg-background/80'
                    }`}
                  >
                    <div
                      className={`flex items-center gap-1.5 text-[11px] font-semibold ${
                        isWin ? 'text-primary' : 'text-warning'
                      }`}
                    >
                      {isWin ? (
                        <TrendingUp className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{h.label}</span>
                    </div>
                    <p className="text-xs text-secondary-foreground leading-relaxed">{h.text}</p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. Visual KPI Totals Dashboard */}
      {m && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5 tabular-nums">
            <div className="rounded-xl border border-border bg-background/80 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] text-muted-foreground">Ср. калории</span>
                {prevKcal > 0 && <DeltaPill delta={avgKcal - prevKcal} unit="" />}
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-xl font-bold tracking-tight text-foreground">{avgKcal}</span>
                <span className="text-[11px] text-muted-foreground">ккал</span>
              </div>
              {targetKcal > 0 && (
                <div className="text-[10px] text-muted-foreground flex items-center justify-between gap-1 pt-1 border-t border-border/60">
                  <span>Норма {targetKcal}</span>
                  {typeof m.avg_delta_vs_target === 'number' && (
                    <span
                      className={`font-mono font-medium ${
                        Math.abs(m.avg_delta_vs_target) <= targetKcal * 0.1
                          ? 'text-primary'
                          : m.avg_delta_vs_target > 0
                            ? 'text-destructive'
                            : 'text-info'
                      }`}
                    >
                      {m.avg_delta_vs_target > 0
                        ? `+${m.avg_delta_vs_target}`
                        : m.avg_delta_vs_target}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-border bg-background/80 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] text-muted-foreground">Ср. белок</span>
                {prevProtein > 0 && (
                  <DeltaPill delta={avgProtein - prevProtein} unit="г" positiveIsGood />
                )}
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-xl font-bold tracking-tight text-info">{avgProtein}</span>
                <span className="text-[11px] text-muted-foreground">г / день</span>
              </div>
              {proteinTarget > 0 && (
                <div className="space-y-1 pt-1 border-t border-border/60">
                  <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                    <span>Цель ~{proteinTarget} г</span>
                    <span className="font-mono text-info">{proteinPctOfTarget}%</span>
                  </div>
                  <div className="h-1 w-full rounded-full bg-secondary overflow-hidden">
                    <div
                      className="h-full rounded-full bg-info"
                      style={{ width: `${Math.max(4, proteinPctOfTarget)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {Boolean(m.protein_pct || m.fat_pct || m.carbs_pct) && (
            <div className="rounded-xl border border-border/80 bg-background/60 p-3 space-y-2 tabular-nums">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-muted-foreground">Баланс БЖУ</span>
                <span className="font-mono text-foreground">
                  {m.protein_pct ?? 0}% · {m.fat_pct ?? 0}% · {m.carbs_pct ?? 0}%
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-secondary overflow-hidden flex">
                <div className="h-full bg-primary" style={{ width: `${m.protein_pct ?? 0}%` }} />
                <div className="h-full bg-warning" style={{ width: `${m.fat_pct ?? 0}%` }} />
                <div className="h-full bg-info" style={{ width: `${m.carbs_pct ?? 0}%` }} />
              </div>
              <div className="grid grid-cols-3 gap-2 text-[11px]">
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-primary shrink-0" />
                  <span className="text-muted-foreground">Б</span>
                  <span className="font-mono font-semibold text-foreground">{avgProtein} г</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-warning shrink-0" />
                  <span className="text-muted-foreground">Ж</span>
                  <span className="font-mono font-semibold text-foreground">{m.avg_fat_g ?? 0} г</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-info shrink-0" />
                  <span className="text-muted-foreground">У</span>
                  <span className="font-mono font-semibold text-foreground">{m.avg_carbs_g ?? 0} г</span>
                </div>
              </div>
            </div>
          )}

          {totalSplitDays > 0 && (
            <div className="rounded-xl border border-border/80 bg-background/60 p-3 space-y-2 tabular-nums">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-muted-foreground">Попадание в норму (±10%)</span>
                <span className="font-mono text-primary font-semibold">
                  {daysIn} из {totalSplitDays} дн.
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-secondary overflow-hidden flex gap-0.5">
                {daysIn > 0 && (
                  <div
                    className="h-full bg-primary rounded-l-full"
                    style={{ width: `${(daysIn / totalSplitDays) * 100}%` }}
                  />
                )}
                {daysUnder > 0 && (
                  <div
                    className="h-full bg-info"
                    style={{ width: `${(daysUnder / totalSplitDays) * 100}%` }}
                  />
                )}
                {daysOver > 0 && (
                  <div
                    className="h-full bg-destructive rounded-r-full"
                    style={{ width: `${(daysOver / totalSplitDays) * 100}%` }}
                  />
                )}
              </div>
              <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary" />В норме: {daysIn}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-info" />Ниже: {daysUnder}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-destructive" />Выше: {daysOver}
                </span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 tabular-nums">
            <div className="rounded-lg border border-border/70 bg-background/50 px-3 py-2 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] text-muted-foreground">Регулярность</p>
                <p className="text-xs font-semibold text-foreground">
                  {loggedDays} / {pDays} дн.{' '}
                  <span className="font-mono text-primary">({consistencyPct}%)</span>
                </p>
              </div>
              <CheckCircle2 className="h-4 w-4 text-primary/80 shrink-0" />
            </div>

            {Boolean(m.weekday_avg_kcal && m.weekend_avg_kcal) ? (
              <div className="rounded-lg border border-border/70 bg-background/50 px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] text-muted-foreground">Выходные vs будни</p>
                  <p className="text-xs font-mono font-semibold text-foreground">
                    {m.weekend_delta_kcal && m.weekend_delta_kcal > 0
                      ? `+${m.weekend_delta_kcal}`
                      : m.weekend_delta_kcal ?? 0}{' '}
                    <span className="font-sans font-normal text-muted-foreground">ккал</span>
                  </p>
                </div>
                <CalendarRange className="h-4 w-4 text-muted-foreground shrink-0" />
              </div>
            ) : (
              <div className="rounded-lg border border-border/70 bg-background/50 px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] text-muted-foreground">Тренировки</p>
                  <p className="text-xs font-semibold text-foreground">
                    {m.workout_days ?? 0} дн.
                    {m.total_burned_kcal ? (
                      <span className="font-mono text-warning"> · −{Math.round(m.total_burned_kcal)}</span>
                    ) : null}
                  </p>
                </div>
                <Dumbbell className="h-4 w-4 text-warning/80 shrink-0" />
              </div>
            )}

            {Boolean(m.weekday_avg_kcal && m.weekend_avg_kcal) &&
              Boolean(m.workout_days || m.total_burned_kcal) && (
                <div className="rounded-lg border border-border/70 bg-background/50 px-3 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[10px] text-muted-foreground">Тренировки</p>
                    <p className="text-xs font-semibold text-foreground">
                      {m.workout_days ?? 0} дн.
                      {m.total_burned_kcal ? (
                        <span className="font-mono text-warning"> · −{Math.round(m.total_burned_kcal)}</span>
                      ) : null}
                    </p>
                  </div>
                  <Dumbbell className="h-4 w-4 text-warning/80 shrink-0" />
                </div>
              )}

            {Boolean(m.avg_steps && m.avg_steps > 0) && (
              <div className="rounded-lg border border-border/70 bg-background/50 px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] text-muted-foreground">Ср. шаги</p>
                  <p className="text-xs font-mono font-semibold text-foreground">
                    {m.avg_steps?.toLocaleString('ru-RU')}
                  </p>
                </div>
                <Footprints className="h-4 w-4 text-info/80 shrink-0" />
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. V2 Structured Insight Blocks + Action Plan */}
      {v2 ? (
        <div className="space-y-3">
          {v2.blocks.map((block, idx) => (
            <section
              key={`${block.id}-${idx}`}
              className="rounded-xl border border-border/80 bg-background/65 p-3.5 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${
                      block.status === 'good'
                        ? 'bg-primary/15'
                        : block.status === 'warn'
                          ? 'bg-warning/15'
                          : 'bg-info/15'
                    }`}
                  >
                    <SectionIcon kind={block.id} />
                  </span>
                  <h4 className="text-xs font-bold text-foreground">{block.title}</h4>
                </div>
                {block.metric_tag && (
                  <span className="rounded-md border border-border/80 bg-secondary/70 px-2 py-0.5 font-mono text-[10px] text-secondary-foreground tabular-nums">
                    {block.metric_tag}
                  </span>
                )}
              </div>

              {block.takeaway && (
                <p className="text-xs font-medium text-foreground leading-relaxed">
                  {block.takeaway}
                </p>
              )}

              {block.points.length > 0 && (
                <ul role="list" className="space-y-1.5 pt-1 border-t border-border/50">
                  {block.points.map((pt, pIdx) => (
                    <li
                      key={pIdx}
                      className="flex items-start gap-2 text-xs text-muted-foreground leading-relaxed"
                    >
                      <span
                        className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                          block.status === 'good'
                            ? 'bg-primary'
                            : block.status === 'warn'
                              ? 'bg-warning'
                              : 'bg-info'
                        }`}
                      />
                      <span>
                        <RichText text={pt} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}

          {v2.action_plan.length > 0 && (
            <section className="rounded-xl border border-primary/30 bg-primary/[0.05] p-3.5 space-y-2.5">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/15">
                  <Target className="h-3.5 w-3.5 text-primary" />
                </span>
                <h4 className="text-xs font-bold text-foreground">
                  План действий на ближайшие 7 дней
                </h4>
              </div>

              <ol className="space-y-2">
                {v2.action_plan.map((step, sIdx) => (
                  <li
                    key={sIdx}
                    className="rounded-lg border border-border/70 bg-background/80 p-3 flex items-start gap-2.5"
                  >
                    <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/20 font-mono text-[10px] font-bold text-primary tabular-nums">
                      {sIdx + 1}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      {step.title && (
                        <p className="text-xs font-semibold text-foreground leading-snug">
                          {step.title}
                        </p>
                      )}
                      {step.detail && (
                        <p className="text-xs text-secondary-foreground leading-relaxed">
                          {step.detail}
                        </p>
                      )}
                      {step.impact && (
                        <span className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          <ArrowRight className="h-2.5 w-2.5 shrink-0" />
                          {step.impact}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      ) : (
        /* Legacy v1 plain-text report fallback */
        <div className="space-y-3">
          {legacySections.length > 0 ? (
            legacySections.map((sec, idx) => {
              const isVerdict = sec.kind === 'verdict';
              const isPlan = sec.kind === 'action_plan';
              return (
                <section
                  key={`${sec.index}-${idx}`}
                  className={`rounded-xl border p-3.5 space-y-2 ${
                    isPlan
                      ? 'border-primary/30 bg-primary/[0.05]'
                      : isVerdict
                        ? 'border-info/30 bg-info/[0.05]'
                        : 'border-border/80 bg-background/60'
                  }`}
                >
                  {sec.title && (
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${
                          isPlan
                            ? 'bg-primary/15'
                            : isVerdict
                              ? 'bg-info/15'
                              : 'bg-secondary'
                        }`}
                      >
                        <SectionIcon kind={sec.kind} />
                      </span>
                      <h4 className="text-xs font-bold tracking-tight text-foreground">
                        {sec.title}
                      </h4>
                    </div>
                  )}

                  {sec.paragraphs.map((p, pIdx) => (
                    <p
                      key={pIdx}
                      className="text-xs sm:text-[13px] text-secondary-foreground leading-relaxed"
                    >
                      <RichText text={p} />
                    </p>
                  ))}

                  {sec.bullets.length > 0 && (
                    <ul role="list" className="space-y-2 pt-0.5">
                      {sec.bullets.map((b, bIdx) => (
                        <li
                          key={bIdx}
                          className="flex items-start gap-2.5 text-xs sm:text-[13px] text-secondary-foreground leading-relaxed"
                        >
                          {isPlan ? (
                            <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/20 font-mono text-[10px] font-bold text-primary tabular-nums">
                              {bIdx + 1}
                            </span>
                          ) : (
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-info" />
                          )}
                          <span className="flex-1">
                            <RichText text={b} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })
          ) : (
            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs sm:text-sm text-secondary-foreground leading-relaxed whitespace-pre-wrap">
              {report.content}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
