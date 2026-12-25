import { useEffect, useMemo, useState } from 'react';
import { Bell, Check, Flame, HeartPulse, LogOut, RotateCcw, Send, UserRound } from 'lucide-react';
import { useSessionStore, type UserProfile } from '@/entities/session/model/store';
import {
  getNotificationPermission,
  sendPwaNotification,
  subscribeToWebPush,
} from '@/shared/lib/notifications';
import { Button } from '@/shared/ui/button';
import { Badge } from '@/shared/ui/badge';
import { Card, CardContent, CardHeader } from '@/shared/ui/card';
import { WheelPicker } from '@/shared/ui/wheel-picker';

function getBmiInfo(weightKg: number, heightCm: number) {
  const hM = Math.max(heightCm, 80) / 100;
  const bmi = weightKg / (hM * hM);
  const rounded = Math.round(bmi * 10) / 10;
  if (bmi < 18.5) return { value: rounded, label: 'Дефицит массы', variant: 'warning' as const };
  if (bmi < 25) return { value: rounded, label: 'Норма', variant: 'default' as const };
  if (bmi < 30) return { value: rounded, label: 'Выше нормы', variant: 'warning' as const };
  return { value: rounded, label: 'Высокий ИМТ', variant: 'destructive' as const };
}

export function ProfilePage() {
  const { user, profile, updateProfile, logout } = useSessionStore();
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
    setForm({
      age: profile.age,
      height_cm: profile.height_cm,
      weight_kg: profile.weight_kg,
      sex: profile.sex,
    });
  }, [profile]);

  const bmi = useMemo(() => getBmiInfo(form.weight_kg, form.height_cm), [form.weight_kg, form.height_cm]);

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
      <Card className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-primary/35 bg-primary/10 text-primary">
              <UserRound className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-semibold text-foreground truncate">
                {user?.username || profile?.username || 'Профиль'}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground tabular-nums">ИМТ {bmi.value}</span>
                <Badge variant={bmi.variant}>{bmi.label}</Badge>
              </div>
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

        {pushPerm === 'granted' ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full"
            disabled={pushBusy}
            onClick={async () => {
              setPushBusy(true);
              setPushFeedback(null);
              try {
                await subscribeToWebPush();
                await sendPwaNotification('CaloriCheck · Тест', 'Push-уведомления работают отлично!');
                setPushFeedback('Тестовое уведомление отправлено.');
              } finally {
                setPushBusy(false);
              }
            }}
          >
            <Send className="h-3.5 w-3.5" />
            {pushBusy ? 'Отправляю...' : 'Отправить тестовый пуш'}
          </Button>
        ) : pushPerm === 'default' ? (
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
      </Card>
    </div>
  );
}
