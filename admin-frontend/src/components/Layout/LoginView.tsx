import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { setToken } from '../../api';

export function LoginView({ onSuccess }: { onSuccess: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Неверный логин или пароль');
      }
      setToken(data.access_token);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка входа');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-[#090b0f]">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-xl border border-[#1c2333] bg-[#10141c] p-6 space-y-4"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-emerald-500/35 bg-emerald-500/15 text-emerald-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-slate-100">CaloriCheck Admin</h1>
            <p className="text-xs text-slate-400">LLM Traces · Users</p>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label htmlFor="admin-user" className="block text-xs text-slate-400 mb-1">
              Логин
            </label>
            <input
              id="admin-user"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Логин администратора"
              className="w-full rounded-md border border-[#232c3f] bg-[#090b0f] px-3 py-2 text-sm text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="admin-pass" className="block text-xs text-slate-400 mb-1">
              Пароль
            </label>
            <input
              id="admin-pass"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-md border border-[#232c3f] bg-[#090b0f] px-3 py-2 text-sm text-slate-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-emerald-500 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60 transition-colors"
        >
          {busy ? 'Вход...' : 'Войти в админку'}
        </button>
      </form>
    </div>
  );
}
