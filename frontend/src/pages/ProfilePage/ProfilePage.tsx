import { useEffect, useMemo, useState } from 'react';
import {
  AtSign,
  Bell,
  Check,
  ChevronRight,
  Crown,
  Flame,
  Gift,
  HeartPulse,
  Info,
  LogOut,
  Mail,
  Pencil,
  RotateCcw,
  Sparkles,
  UserRound,
} from 'lucide-react';
import { useSessionStore, type UserProfile } from '@/entities/session/model/store';
import { useSubscriptionStore } from '@/entities/subscription/model/store';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';
import {
  getNotificationPermission,
  subscribeToWebPush,
} from '@/shared/lib/notifications';
import { Button } from '@/shared/ui/button';
import { Badge } from '@/shared/ui/badge';
import { Card, CardContent, CardHeader } from '@/shared/ui/card';
import { Input } from '@/shared/ui/input';
import { WheelPicker } from '@/shared/ui/wheel-picker';

function getWeightIndexInfo(weightKg: number, heightCm: number) {
  const hM = Math.max(heightCm, 80) / 100;
  const bmi = weightKg / (hM * hM);
  const rounded = Math.round(bmi * 10) / 10;
  if (bmi < 18.5) return { value: rounded, label: 'Вес ниже нормы', variant: 'warning' as const };
  if (bmi < 25) return { value: rounded, label: 'Вес в норме', variant: 'default' as const };
  if (bmi < 30) return { value: rounded, label: 'Выше нормы', variant: 'warning' as const };
  return { value: rounded, label: 'Сильно выше нормы', variant: 'destructive' as const };
}

interface ProfilePageProps {
  onOpenNotifications?: () => void;
}

export function ProfilePage({ onOpenNotifications }: ProfilePageProps) {
  const { user, profile, updateProfile, logout } = useSessionStore();
  const { subscription, openPaywall, redeemGiftCode } = useSubscriptionStore();
  const unreadNotifications = useVoiceQueueStore(
    (s) => s.notifications.filter((n) => !n.read).length,
  );
  const totalNotifications = useVoiceQueueStore((s) => s.notifications.length);
  const [giftCode, setGiftCode] = useState('');
  const [giftBusy, setGiftBusy] = useState(false);
  const [giftError, setGiftError] = useState<string | null>(null);
  const [giftSuccess, setGiftSuccess] = useState<string | null>(null);

  // Account identity editing (name + nickname/username)
  const [accountName, setAccountName] = useState(profile?.name ?? user?.name ?? '');
  const [accountUsername, setAccountUsername] = useState(profile?.username ?? user?.username ?? '');
  const [accountEditing, setAccountEditing] = useState(false);
  const [accountSaving, setAccountSaving] = useState(false);
  const [accountSaved, setAccountSaved] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [showIndexInfo, setShowIndexInfo] = useState(false);

  const [form, setForm] = useState({
    age: profile?.age ?? 25,
    height_cm: profile?.height_cm ?? 175,
    weight_kg: profile?.weight_kg ?? 75,
    sex: (profile?.sex ?? 'male') as UserProfile['sex'],
  });
  const [saved, setSaved] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [pushPerm, setPushPerm] = useState(() => getNotificationPermission());
  const [pushBusy, setPushBusy] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!profile) return;
    setAccountName(profile.name ?? '');
    setAccountUsername(profile.username ?? '');
    setForm({
      age: profile.age,
      height_cm: profile.height_cm,
      weight_kg: profile.weight_kg,
      sex: profile.sex,
    });
  }, [profile]);

  const accountEmail = profile?.email || user?.email || '';
  const accountDirty =
    accountName.trim() !== (profile?.name ?? '').trim() ||
    accountUsername.trim().toLowerCase() !== (profile?.username ?? '').trim().toLowerCase();

  const handleAccountSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountSaving(true);
    setAccountError(null);
    setAccountSaved(false);
    try {
      await updateProfile({
        name: accountName.trim(),
        username: accountUsername.trim().toLowerCase(),
      });
      setAccountSaved(true);
      setAccountEditing(false);
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Не удалось сохранить данные аккаунта');
    } finally {
      setAccountSaving(false);
    }
  };

  const weightIndex = useMemo(
    () => getWeightIndexInfo(form.weight_kg, form.height_cm),
    [form.weight_kg, form.height_cm],
  );

  const liveMetrics = useMemo(() => {
    const bmr = Math.round(
      10 * form.weight_kg + 6.25 * form.height_cm - 5 * form.age + (form.sex === 'female' ? -161 : 5),
    );
    const tdee = Math.round(bmr * 1.55);
    return { bmr, tdee };
  }, [form]);

  const isDirty =
    profile != null &&
    (form.age !== profile.age ||
      form.height_cm !== profile.height_cm ||
      form.weight_kg !== profile.weight_kg ||
      form.sex !== profile.sex);

  const bmrDelta = profile && isDirty ? liveMetrics.bmr - profile.bmr : 0;
  const tdeeDelta = profile && isDirty ? liveMetrics.tdee - profile.tdee : 0;

  const updateField = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => {
    setSaved(false);
    setSaveError(null);
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const resetForm = () => {
    if (!profile) return;
    setSaveError(null);
    setSaved(false);
    setForm({
      age: profile.age,
      height_cm: profile.height_cm,
      weight_kg: profile.weight_kg,
      sex: profile.sex,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setSaved(false);
    setSaveError(null);
    try {
      await updateProfile({
        ...form,
        goal_deficit_kcal: 0,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Kyiv',
      });
      setSaved(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Не удалось сохранить изменения');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-4 pb-[calc(7.5rem+env(safe-area-inset-bottom))]">
      {/* Account & BMI Header Card */}
      <Card className="p-4 space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-primary/35 bg-primary/10 text-primary">
              <UserRound className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-semibold text-foreground truncate">
                {user?.name || profile?.name || user?.username || profile?.username || 'Профиль'}
              </h1>
              <p className="text-xs text-muted-foreground truncate">
                @{user?.username || profile?.username || '—'}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground tabular-nums">
                  Индекс веса {weightIndex.value}
                </span>
                <Badge variant={weightIndex.variant}>{weightIndex.label}</Badge>
                <button
                  type="button"
                  onClick={() => setShowIndexInfo((v) => !v)}
                  aria-label="Что такое индекс веса"
                  aria-expanded={showIndexInfo}
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
                >
                  <Info className="h-3.5 w-3.5" />
                </button>
              </div>
              {showIndexInfo && (
                <p className="mt-1.5 text-[11px] text-muted-foreground leading-relaxed">
                  Соотношение веса и роста (индекс массы тела). Ориентировочный показатель — не учитывает долю мышц.
                </p>
              )}
            </div>
          </div>

          {confirmLogout ? (
            <div className="flex items-center gap-1 shrink-0">
              <Button variant="destructive" size="sm" onClick={logout}>
                Выйти
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmLogout(false)}>
                Нет
              </Button>
            </div>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmLogout(true)}
              className="shrink-0 text-muted-foreground hover:text-destructive"
            >
              <LogOut className="h-3.5 w-3.5" />
              Выйти
            </Button>
          )}
        </div>

        {/* Registered Email + Name & Nickname Editor */}
        <div className="border-t border-border/70 pt-3 space-y-3">
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/60 px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <Mail className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <div className="min-w-0">
                <p className="text-[11px] text-muted-foreground leading-none">Почта аккаунта</p>
                <p className="text-xs font-medium text-foreground truncate mt-1">
                  {accountEmail || 'Не указана'}
                </p>
              </div>
            </div>
            {!accountEditing && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 px-2.5 text-xs shrink-0 text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setAccountError(null);
                  setAccountSaved(false);
                  setAccountEditing(true);
                }}
              >
                <Pencil className="h-3.5 w-3.5" />
                Изменить
              </Button>
            )}
          </div>

          {accountSaved && !accountEditing && (
            <p role="status" className="flex items-center gap-1.5 text-xs text-primary">
              <Check className="h-3.5 w-3.5" />
              Имя и никнейм обновлены
            </p>
          )}

          {accountEditing && (
            <form onSubmit={handleAccountSave} className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="space-y-1 block">
                  <span className="text-[11px] font-medium text-muted-foreground">Имя</span>
                  <Input
                    type="text"
                    value={accountName}
                    onChange={(e) => {
                      setAccountName(e.target.value);
                      setAccountError(null);
                    }}
                    placeholder="Как к вам обращаться"
                    maxLength={80}
                    disabled={accountSaving}
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[11px] font-medium text-muted-foreground flex items-center gap-1">
                    <AtSign className="h-3 w-3" />
                    Никнейм
                  </span>
                  <Input
                    type="text"
                    value={accountUsername}
                    onChange={(e) => {
                      setAccountUsername(e.target.value.replace(/\s+/g, ''));
                      setAccountError(null);
                    }}
                    placeholder="nickname"
                    minLength={3}
                    maxLength={50}
                    required
                    disabled={accountSaving}
                  />
                </label>
              </div>

              {accountError && (
                <p
                  role="alert"
                  className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-md px-3 py-2"
                >
                  {accountError}
                </p>
              )}

              <div className="flex items-center gap-2">
                <Button
                  type="submit"
                  size="sm"
                  className="flex-1"
                  disabled={accountSaving || !accountDirty}
                >
                  {accountSaving ? 'Сохраняю...' : 'Сохранить'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={accountSaving}
                  onClick={() => {
                    setAccountName(profile?.name ?? '');
                    setAccountUsername(profile?.username ?? '');
                    setAccountError(null);
                    setAccountEditing(false);
                  }}
                >
                  Отмена
                </Button>
              </div>
            </form>
          )}
        </div>
      </Card>

      {/* Subscription & Gift Code Card */}
      <Card className={`p-4 space-y-3 ${subscription?.is_pro ? 'border-info/35' : ''}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Crown className={`h-4 w-4 ${subscription?.is_pro ? 'text-info' : 'text-muted-foreground'}`} />
              Подписка CaloriCheck Pro
            </h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {subscription?.is_pro
                ? subscription.is_lifetime
                  ? 'Бессрочный Pro-доступ: AI-Коуч активен.'
                  : subscription.ends_at
                    ? `${
                        subscription.cancel_at_period_end || subscription.source === 'gift'
                          ? 'Доступ активен до '
                          : subscription.status === 'trialing'
                            ? 'Бесплатный триал до '
                            : 'Продление '
                      }${new Date(subscription.ends_at).toLocaleDateString('ru-RU', {
                        day: 'numeric',
                        month: 'long',
                      })}`
                    : 'AI-Коуч активен.'
                : 'Обычная голосовая запись. Подключите Pro, чтобы получить персонального AI-Коуча.'}
            </p>
          </div>
          <Badge variant={subscription?.is_pro ? 'default' : 'secondary'}>
            {subscription?.is_pro
              ? subscription.status === 'trialing'
                ? 'Триал'
                : subscription.is_lifetime
                  ? 'Lifetime'
                  : 'Pro'
              : 'Free'}
          </Badge>
        </div>

        <Button
          type="button"
          size="sm"
          variant={subscription?.is_pro ? 'secondary' : 'default'}
          className={
            subscription?.is_pro
              ? 'w-full'
              : 'w-full bg-gradient-to-r from-info to-primary text-slate-950 font-semibold hover:opacity-95'
          }
          onClick={openPaywall}
        >
          <Sparkles className="h-3.5 w-3.5" />
          {subscription?.is_pro
            ? 'Управлять подпиской'
            : subscription?.can_start_trial !== false
              ? 'Начать 7 дней бесплатно'
              : 'Оформить Pro'}
        </Button>

        {/* Gift code input is strictly hidden when user already has active Pro */}
        {!subscription?.is_pro && !subscription?.has_used_gift_code && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!giftCode.trim()) return;
              setGiftBusy(true);
              setGiftError(null);
              setGiftSuccess(null);
              try {
                const res = await redeemGiftCode(giftCode.trim());
                setGiftCode('');
                setGiftSuccess(`Гифт-код активирован на ${res.duration_days} дн.!`);
              } catch (err) {
                setGiftError(err instanceof Error ? err.message : 'Не удалось активировать код');
              } finally {
                setGiftBusy(false);
              }
            }}
            className="space-y-2 border-t border-border/70 pt-3"
          >
            <label
              htmlFor="profile-gift-code"
              className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
            >
              <Gift className="h-3.5 w-3.5 text-info" />
              У меня есть гифт-код
            </label>
            <div className="flex gap-2">
              <Input
                id="profile-gift-code"
                value={giftCode}
                onChange={(e) => setGiftCode(e.target.value.toUpperCase())}
                placeholder="PRO-7K9M-2X4P"
                className="font-mono uppercase tracking-wider"
                disabled={giftBusy}
              />
              <Button type="submit" size="sm" disabled={giftBusy || !giftCode.trim()}>
                {giftBusy ? '...' : 'Применить'}
              </Button>
            </div>
            {giftError && (
              <p role="alert" className="text-xs text-destructive">
                {giftError}
              </p>
            )}
            {giftSuccess && (
              <p role="status" className="text-xs text-primary">
                {giftSuccess}
              </p>
            )}
          </form>
        )}
      </Card>

      {/* Metabolism Telemetry Cards */}
      <div className="grid grid-cols-2 gap-2.5">
        <Card className="p-3.5 space-y-1.5">
          <div className="flex items-center justify-between gap-1 text-xs font-medium text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <HeartPulse className="h-3.5 w-3.5 text-info" />
              Базовый обмен
            </span>
            {bmrDelta !== 0 && (
              <span className="text-[11px] font-mono tabular-nums text-info">
                {bmrDelta > 0 ? `+${bmrDelta}` : bmrDelta}
              </span>
            )}
          </div>
          <div className="text-xl font-bold tabular-nums text-foreground">
            {liveMetrics.bmr}{' '}
            <span className="text-xs font-normal text-muted-foreground">ккал</span>
          </div>
          <p className="text-xs text-muted-foreground">Расход в покое</p>
        </Card>

        <Card className="p-3.5 space-y-1.5 border-primary/30">
          <div className="flex items-center justify-between gap-1 text-xs font-medium text-primary">
            <span className="inline-flex items-center gap-1.5">
              <Flame className="h-3.5 w-3.5" />
              Суточная норма
            </span>
            {tdeeDelta !== 0 && (
              <span className="text-[11px] font-mono tabular-nums text-primary">
                {tdeeDelta > 0 ? `+${tdeeDelta}` : tdeeDelta}
              </span>
            )}
          </div>
          <div className="text-xl font-bold tabular-nums text-primary">
            {liveMetrics.tdee}{' '}
            <span className="text-xs font-normal text-primary/75">ккал</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {isDirty ? 'Предпросмотр нормы' : 'База для дефицита'}
          </p>
        </Card>
      </div>

      {/* Body Parameters Wheel Picker Form */}
      <Card>
        <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">Параметры тела</h2>
          {isDirty && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm px-1"
            >
              <RotateCcw className="h-3 w-3" />
              Сбросить
            </button>
          )}
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <span id="prof-sex-label" className="text-xs font-medium text-muted-foreground leading-none">
                Пол
              </span>
              <div
                role="radiogroup"
                aria-labelledby="prof-sex-label"
                className="grid grid-cols-2 gap-1 rounded-md border border-border bg-background p-1"
              >
                {(
                  [
                    { value: 'male', label: 'Мужской' },
                    { value: 'female', label: 'Женский' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={form.sex === opt.value}
                    onClick={() => updateField('sex', opt.value)}
                    className={`rounded-sm py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      form.sex === opt.value
                        ? 'bg-secondary text-primary border border-primary/30'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* iPhone-style Wheel Pickers */}
            <div className="grid grid-cols-3 gap-2">
              <WheelPicker
                label="Возраст"
                unit="лет"
                min={14}
                max={95}
                step={1}
                value={form.age}
                onChange={(v) => updateField('age', v)}
              />
              <WheelPicker
                label="Рост"
                unit="см"
                min={120}
                max={225}
                step={1}
                value={form.height_cm}
                onChange={(v) => updateField('height_cm', v)}
              />
              <WheelPicker
                label="Вес"
                unit="кг"
                min={35}
                max={200}
                step={0.5}
                value={form.weight_kg}
                onChange={(v) => updateField('weight_kg', v)}
              />
            </div>

            {saveError && (
              <p
                role="alert"
                className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-md px-3 py-2"
              >
                {saveError}
              </p>
            )}

            <div aria-live="polite">
              <Button type="submit" className="w-full" disabled={isSaving || !isDirty}>
                {saved && !isDirty ? (
                  <>
                    <Check className="h-4 w-4" />
                    Сохранено
                  </>
                ) : isSaving ? (
                  'Сохраняю...'
                ) : !isDirty ? (
                  'Изменений нет'
                ) : (
                  'Сохранить изменения'
                )}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Push Notifications & 22:00 Reminder Card */}
      <Card className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Bell className="h-4 w-4 text-primary" />
              Push-уведомления
            </h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Сообщим, когда ИИ обработает запись, и напомним в 22:00, если день ещё не затрекан.
            </p>
          </div>
          <Badge variant={pushPerm === 'granted' ? 'default' : pushPerm === 'denied' ? 'destructive' : 'secondary'}>
            {pushPerm === 'granted'
              ? 'Вкл'
              : pushPerm === 'denied'
                ? 'Запрещено'
                : pushPerm === 'unsupported'
                  ? 'Только в PWA'
                  : 'Выкл'}
          </Badge>
        </div>

        {pushPerm === 'granted' ? null : pushPerm === 'default' ? (
          <Button
            type="button"
            size="sm"
            className="w-full"
            disabled={pushBusy}
            onClick={async () => {
              setPushBusy(true);
              setPushFeedback(null);
              try {
                const ok = await subscribeToWebPush();
                setPushPerm(getNotificationPermission());
                setPushFeedback(ok ? 'Уведомления подключены.' : 'Разрешение не выдано.');
              } finally {
                setPushBusy(false);
              }
            }}
          >
            <Bell className="h-3.5 w-3.5" />
            {pushBusy ? 'Подключаю...' : 'Включить уведомления'}
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            {pushPerm === 'denied'
              ? 'Уведомления заблокированы в настройках браузера/телефона. Разреши их в системных настройках.'
              : 'На iPhone добавь сайт «На экран Домой» через Safari — тогда появятся системные push-уведомления.'}
          </p>
        )}

        {pushFeedback && (
          <p role="status" className="text-xs text-primary">
            {pushFeedback}
          </p>
        )}

        {onOpenNotifications && (
          <button
            type="button"
            onClick={onOpenNotifications}
            className="w-full flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/60 px-3 py-2.5 text-left hover:border-primary/40 transition-colors"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-medium text-foreground">История уведомлений</span>
              {unreadNotifications > 0 ? (
                <Badge variant="default" className="text-[10px] px-1.5 py-0">
                  {unreadNotifications} новых
                </Badge>
              ) : totalNotifications > 0 ? (
                <span className="text-[11px] font-mono text-muted-foreground">
                  {totalNotifications}
                </span>
              ) : null}
            </div>
            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
          </button>
        )}
      </Card>
    </div>
  );
}
