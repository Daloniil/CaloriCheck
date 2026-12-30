import { useMemo, useState } from 'react';
import { Lock, Mail, User } from 'lucide-react';
import { useSessionStore } from '@/entities/session/model/store';
import { Button } from '@/shared/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/card';
import { Input, Label } from '@/shared/ui/input';
import { WheelPicker } from '@/shared/ui/wheel-picker';

export function AuthPage() {
  const { login, register } = useSessionStore();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [age, setAge] = useState(25);
  const [heightCm, setHeightCm] = useState(178);
  const [weightKg, setWeightKg] = useState(78);
  const [sex, setSex] = useState<'male' | 'female'>('male');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const previewTdee = useMemo(() => {
    const bmr = 10 * weightKg + 6.25 * heightCm - 5 * age + (sex === 'female' ? -161 : 5);
    return Math.round(bmr * 1.55);
  }, [age, heightCm, weightKg, sex]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email.trim(), password);
      } else {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Kyiv';
        await register({
          email: email.trim(),
          name: name.trim(),
          password,
          age,
          height_cm: heightCm,
          weight_kg: weightKg,
          sex,
          goal_deficit_kcal: 0,
          timezone: tz,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка авторизации');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-background">
      <div className="w-full max-w-sm space-y-5">
        <div className="space-y-2.5 text-center">
          <img
            src="/icon-192.png"
            alt="CaloriCheck"
            className="mx-auto h-14 w-14 rounded-xl border border-primary/30 object-cover shadow-[0_0_28px_rgba(34,229,139,0.2)]"
          />
          <h1 className="text-xl font-bold tracking-tight text-foreground">CaloriCheck</h1>
          <p className="text-xs text-muted-foreground">
            Голосовой ИИ-трекер калорий и тренировок
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="grid grid-cols-2 gap-1 rounded-md bg-background p-1 border border-border">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`rounded-sm py-1.5 text-xs font-medium transition-colors ${
                  mode === 'login' ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                Вход
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`rounded-sm py-1.5 text-xs font-medium transition-colors ${
                  mode === 'register' ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                Регистрация
              </button>
            </div>
            <CardTitle className="pt-2">
              {mode === 'login' ? 'Войти в аккаунт' : 'Создать аккаунт и профиль'}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'register' && (
                <div className="space-y-1.5">
                  <Label htmlFor="auth-name">Имя</Label>
                  <div className="relative">
                    <User className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="auth-name"
                      type="text"
                      autoComplete="name"
                      className="pl-9"
                      placeholder="Как к вам обращаться"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="auth-email">{mode === 'login' ? 'Почта или логин' : 'Почта'}</Label>
                <div className="relative">
                  <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="auth-email"
                    type={mode === 'register' ? 'email' : 'text'}
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete={mode === 'register' ? 'email' : 'username'}
                    className="pl-9"
                    placeholder={mode === 'register' ? 'name@example.com' : 'Введите почту или логин'}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="auth-password">Пароль</Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="auth-password"
                    type="password"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    className="pl-9"
                    placeholder={mode === 'register' ? 'Минимум 4 символа' : 'Введите пароль'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={mode === 'register' ? 4 : undefined}
                    required
                  />
                </div>
              </div>

              {mode === 'register' && (
                <div className="space-y-3 pt-2 border-t border-border">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">Параметры тела</span>
                    <span className="text-[11px] font-mono tabular-nums text-primary">
                      Норма: ~{previewTdee} ккал/день
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <WheelPicker
                      label="Возраст"
                      unit="лет"
                      min={14}
                      max={95}
                      step={1}
                      value={age}
                      onChange={setAge}
                    />
                    <WheelPicker
                      label="Рост"
                      unit="см"
                      min={120}
                      max={225}
                      step={1}
                      value={heightCm}
                      onChange={setHeightCm}
                    />
                    <WheelPicker
                      label="Вес"
                      unit="кг"
                      min={35}
                      max={200}
                      step={0.5}
                      value={weightKg}
                      onChange={setWeightKg}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <span id="reg-sex-label" className="text-xs font-medium text-muted-foreground leading-none">
                      Пол
                    </span>
                    <div
                      role="radiogroup"
                      aria-labelledby="reg-sex-label"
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
                          aria-checked={sex === opt.value}
                          onClick={() => setSex(opt.value)}
                          className={`rounded-sm py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            sex === opt.value
                              ? 'bg-secondary text-primary border border-primary/30'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {error && (
                <p role="alert" className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-md px-3 py-2">
                  {error}
                </p>
              )}

              <Button type="submit" className="w-full" disabled={isSubmitting}>
                {isSubmitting ? 'Подожди...' : mode === 'login' ? 'Войти' : 'Создать аккаунт'}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
