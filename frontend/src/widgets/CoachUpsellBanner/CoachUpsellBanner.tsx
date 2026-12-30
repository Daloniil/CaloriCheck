import { Sparkles, X } from 'lucide-react';
import { useSubscriptionStore } from '@/entities/subscription/model/store';
import { Button } from '@/shared/ui/button';

export function CoachUpsellBanner() {
  const subscription = useSubscriptionStore((s) => s.subscription);
  const show = useSubscriptionStore((s) => s.showPostRecordUpsell);
  const openPaywall = useSubscriptionStore((s) => s.openPaywall);
  const dismiss = useSubscriptionStore((s) => s.dismissPostRecordUpsell);

  if (!show || subscription?.is_pro) return null;

  return (
    <div
      role="region"
      aria-label="Предложение попробовать AI-Коуча"
      className="mb-4 rounded-xl border border-info/35 bg-gradient-to-br from-info/12 via-card to-primary/10 p-3.5 shadow-sm"
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-info/20 text-info">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="space-y-1 min-w-0">
            <p className="text-xs font-semibold text-foreground leading-snug">
              Вы сделали новую запись
            </p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              AI-Коуч может разобрать её подробнее, оценить БЖУ и подсказать следующие шаги.{' '}
              {subscription?.can_start_trial !== false
                ? 'Попробуйте 7 дней бесплатно.'
                : 'Откройте доступ к Pro.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Скрыть предложение"
          className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="flex-1 bg-info text-slate-950 font-semibold hover:bg-info/90"
          onClick={() => {
            dismiss();
            openPaywall();
          }}
        >
          <Sparkles className="h-3.5 w-3.5" />
          {subscription?.can_start_trial !== false
            ? 'Попробовать 7 дней бесплатно'
            : 'Узнать о Pro'}
        </Button>
      </div>
    </div>
  );
}
