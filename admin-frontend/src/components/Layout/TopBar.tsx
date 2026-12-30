import { LogOut, Menu } from 'lucide-react';
import type { AdminSection } from '../../api';

interface TopBarProps {
  section: AdminSection;
  onLogout: () => void;
  onOpenMobileMenu: () => void;
}

const SECTION_TITLES: Record<AdminSection, { title: string; desc: string }> = {
  traces: {
    title: 'LLM Трейсы',
    desc: 'Пошаговая диагностика голосовых и текстовых запросов к ИИ-агенту',
  },
  users: {
    title: 'Пользователи',
    desc: 'Подписки Pro, ручная выдача Premium, активность и управление доступом к ИИ',
  },
  gifts: {
    title: 'Гифт-коды',
    desc: 'Генерация одноразовых и кампанейских промокодов на Pro-доступ, экспорт CSV и отзыв',
  },
};

export function TopBar({
  section,
  onLogout,
  onOpenMobileMenu,
}: TopBarProps) {
  const meta = SECTION_TITLES[section];

  return (
    <header className="sticky top-0 z-30 h-16 border-b border-[#1a2233] bg-[#090b0f]/92 backdrop-blur-md px-4 lg:px-6 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Открыть навигацию"
          className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#232c3f] bg-[#10141c] text-slate-300 hover:border-emerald-500/40"
        >
          <Menu className="h-4 w-4" />
        </button>
        <div className="min-w-0">
          <h1 className="text-base font-semibold text-slate-100 truncate leading-tight">
            {meta.title}
          </h1>
          <p className="hidden sm:block text-xs text-slate-400 truncate mt-0.5">{meta.desc}</p>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onLogout}
          aria-label="Выйти из админки"
          title="Выйти из админки"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#232c3f] bg-[#10141c] text-slate-400 hover:text-red-400 hover:border-red-500/35 transition-colors"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
