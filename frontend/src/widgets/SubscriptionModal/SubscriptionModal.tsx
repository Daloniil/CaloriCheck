import { useEffect, useState } from 'react';
import { Check, Crown, Gift, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { useSubscriptionStore } from '@/entities/subscription/model/store';
import { Button } from '@/shared/ui/button';
import { Badge } from '@/shared/ui/badge';
import { Input } from '@/shared/ui/input';
import { ProCoachMicIcon } from '@/shared/ui/mic-icons';

function formatEndDate(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function SubscriptionModal() {
  const {
    subscription,
    paywallOpen,
    closePaywall,
    startSubscription,
    cancelSubscription,
    resumeSubscription,
    redeemGiftCode,
  } = useSubscriptionStore();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [giftCode, setGiftCode] = useState('');
  const [giftOpen, setGiftOpen] = useState(false);

  useEffect(() => {
    if (!paywallOpen) {
      setError(null);
      setSuccessMsg(null);
      setGiftCode('');
      setGiftOpen(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePaywall();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paywallOpen, closePaywall]);

  if (!paywallOpen) return null;

  const isPro = Boolean(subscription?.is_pro);
  const canStartTrial = subscription?.can_start_trial ?? true;
  const hasUsedGiftCode = Boolean(subscription?.has_used_gift_code);

  const handleSubscribe = async () => {
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const updated = await startSubscription();
      setSuccessMsg(
        updated.status === 'trialing'
          ? '7-дневный триал Pro активирован! AI-Коуч уже доступен.'
          : 'Подписка Pro успешно активирована!',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось оформить подписку');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await cancelSubscription();
      setSuccessMsg('Автопродление отключено. Доступ сохранится до конца периода.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось отменить подписку');
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await resumeSubscription();
      setSuccessMsg('Подписка возобновлена.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось возобновить подписку');
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = giftCode.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await redeemGiftCode(trimmed);
      setGiftCode('');
      setSuccessMsg(`Гифт-код активирован! Pro-доступ на ${res.duration_days} дн. включён.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось активировать гифт-код');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Подписка CaloriCheck Pro"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        className="fixed inset-0 bg-black/75 backdrop-blur-sm"
        onClick={closePaywall}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-info to-primary text-slate-950 shadow-[0_0_20px_rgba(56,189,248,0.28)]">
              <ProCoachMicIcon state="idle" className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-foreground">CaloriCheck Pro</h2>
                <Badge variant={isPro ? 'default' : 'secondary'}>
                  {isPro
                    ? subscription?.status === 'trialing'
                      ? 'Триал 7 дн.'
                      : subscription?.is_lifetime
                        ? 'Бессрочно'
                        : subscription?.source === 'gift'
                          ? 'Гифт-код'
                          : subscription?.source === 'admin'
                            ? 'Admin Pro'
                            : 'Активен'
                    : 'Free'}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Персональный голосовой AI-Коуч по питанию
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={closePaywall}
            aria-label="Закрыть окно подписки"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Benefits */}
        <ul className="space-y-2 rounded-xl border border-border/80 bg-background/60 p-3.5 text-xs text-foreground">
          {[
            'Живой голосовой диалог с AI-Коучем вместо обычной диктовки',
            'Персональный разбор дневника, БЖУ, белка и дефицита калорий',
            'Коуч сам записывает еду, тренировки и корректирует цели',
            'История прошлых диалогов сохраняется даже после окончания Pro',
          ].map((item, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <Check className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
              <span className="leading-relaxed">{item}</span>
            </li>
          ))}
        </ul>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            className="rounded-lg border border-primary/35 bg-primary/10 px-3 py-2 text-xs text-primary"
          >
            {successMsg}
          </div>
        )}

        {isPro ? (
          <div className="space-y-3 rounded-xl border border-info/30 bg-info/5 p-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Статус доступа</span>
              <span className="font-semibold text-foreground inline-flex items-center gap-1">
                <Crown className="h-3.5 w-3.5 text-info" />
                {subscription?.is_lifetime
                  ? 'Бессрочный Pro'
                  : subscription?.status === 'trialing'
                    ? 'Бесплатный триал'
                    : subscription?.source === 'gift'
                      ? 'Активирован по гифт-коду'
                      : subscription?.source === 'admin'
                        ? 'Выдан администратором'
                        : 'Ежемесячная подписка'}
              </span>
            </div>

            {!subscription?.is_lifetime && subscription?.ends_at && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">
                  {subscription.cancel_at_period_end || subscription.source === 'gift'
                    ? 'Действует до'
                    : subscription.status === 'trialing'
                      ? 'Окончание триала'
                      : 'Следующее продление'}
                </span>
                <span className="font-mono font-medium text-foreground">
                  {formatEndDate(subscription.ends_at)}
                </span>
              </div>
            )}

            {subscription?.source === 'subscription' && (
              <div className="pt-1">
                {subscription.cancel_at_period_end ? (
                  <div className="space-y-2">
                    <p className="text-[11px] text-muted-foreground">
                      Автопродление отключено. Pro останется активен до{' '}
                      {formatEndDate(subscription.ends_at)}.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      className="w-full"
                      disabled={busy}
                      onClick={() => void handleResume()}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {busy ? 'Возобновляю...' : 'Возобновить подписку'}
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-full text-muted-foreground hover:text-destructive"
                    disabled={busy}
                    onClick={() => void handleCancel()}
                  >
                    {busy ? 'Отменяю...' : 'Отменить автопродление'}
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <Button
              type="button"
              size="lg"
              className="w-full bg-gradient-to-r from-info to-primary text-slate-950 font-semibold hover:opacity-95"
              disabled={busy}
              onClick={() => void handleSubscribe()}
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {canStartTrial ? 'Начать 7 дней бесплатно' : 'Оформить Pro (1 месяц)'}
            </Button>

            <p className="text-center text-[11px] text-muted-foreground leading-relaxed">
              {canStartTrial
                ? '7 дней бесплатно, затем автопродление раз в месяц. Отмена в любой момент — доступ сохранится до конца периода.'
                : 'Ежемесячная подписка с автопродлением. Можно отменить в любой момент в настройках профиля.'}
            </p>

            {/* Gift Code section — strictly hidden when user already has active Pro */}
            <div className="border-t border-border/80 pt-3">
              {!giftOpen ? (
                <button
                  type="button"
                  onClick={() => setGiftOpen(true)}
                  className="mx-auto flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                >
                  <Gift className="h-3.5 w-3.5 text-info" />
                  У меня есть промокод / гифт-код
                </button>
              ) : hasUsedGiftCode ? (
                <p className="text-center text-xs text-muted-foreground">
                  Вы уже использовали гифт-код на этом аккаунте (лимит: 1 код на аккаунт).
                </p>
              ) : (
                <form onSubmit={handleRedeem} className="space-y-2">
                  <label
                    htmlFor="modal-gift-code"
                    className="block text-xs font-medium text-muted-foreground"
                  >
                    Введите гифт-код
                  </label>
                  <div className="flex gap-2">
                    <Input
                      id="modal-gift-code"
                      value={giftCode}
                      onChange={(e) => setGiftCode(e.target.value.toUpperCase())}
                      placeholder="PRO-7K9M-2X4P"
                      className="font-mono uppercase tracking-wider"
                      disabled={busy}
                    />
                    <Button type="submit" size="sm" disabled={busy || !giftCode.trim()}>
                      Активировать
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
