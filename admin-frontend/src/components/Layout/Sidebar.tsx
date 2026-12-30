import { Activity, Cpu, Gift, Users, X } from 'lucide-react';
import type { AdminSection } from '../../api';

interface SidebarProps {
  active: AdminSection;
  onSelect: (section: AdminSection) => void;
  badges?: {
    traces?: number;
    users?: number;
    gifts?: number;
  };
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{
  id: AdminSection;
  label: string;
  subtitle: string;
  icon: typeof Cpu;
}> = [
  {
    id: 'traces',
    label: 'LLM Трейсы',
    subtitle: 'Шаги агента и MCP',
    icon: Cpu,
  },
  {
    id: 'users',
    label: 'Пользователи',
    subtitle: 'Тарифы, Pro и LLM',
    icon: Users,
  },
  {
    id: 'gifts',
    label: 'Гифт-коды',
    subtitle: 'Промокоды и отзывы',
    icon: Gift,
  },
];

export function Sidebar({
  active,
  onSelect,
  badges,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const renderNav = () => (
    <div className="flex h-full flex-col bg-[#0c0f16] border-r border-[#1a2233]">
      {/* Brand */}
      <div className="h-16 px-4 flex items-center justify-between border-b border-[#1a2233]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/35 bg-emerald-500/15 text-emerald-400">
            <Activity className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold tracking-tight text-slate-100 truncate">
              CaloriCheck
            </p>
            <p className="font-mono text-xs text-emerald-400/90 uppercase tracking-wider">
              Admin
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Закрыть меню"
          className="lg:hidden rounded-md p-2 text-slate-400 hover:bg-[#141a26] hover:text-slate-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Navigation */}
      <nav aria-label="Разделы админки" className="flex-1 overflow-y-auto px-3 py-5 space-y-2">
        <p className="px-3 text-xs font-semibold uppercase tracking-wider text-slate-500">
          Разделы
        </p>
        <div className="space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.id;

            let badgeText: string | null = null;
            if (item.id === 'traces' && typeof badges?.traces === 'number') {
              badgeText = String(badges.traces);
            } else if (item.id === 'users' && typeof badges?.users === 'number') {
              badgeText = String(badges.users);
            } else if (item.id === 'gifts' && typeof badges?.gifts === 'number') {
              badgeText = String(badges.gifts);
            }

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  onCloseMobile();
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors border ${
                  isActive
                    ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                    : 'border-transparent text-slate-300 hover:bg-[#131926] hover:text-slate-100'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium leading-tight truncate">{item.label}</p>
                  <p className="text-xs text-slate-500 truncate mt-0.5">{item.subtitle}</p>
                </div>
                {badgeText && (
                  <span className="shrink-0 rounded-md px-2 py-0.5 font-mono text-xs tabular-nums bg-[#151c2c] text-slate-300 border border-[#232e44]">
                    {badgeText}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Footer */}
      <div className="border-t border-[#1a2233] px-4 py-3.5 text-xs text-slate-400 font-mono flex items-center justify-between">
        <span>127.0.0.1:8089</span>
        <span className="inline-flex items-center gap-1.5 text-emerald-400/90">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          local
        </span>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-68 shrink-0 sticky top-0 h-screen">
        {renderNav()}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full">{renderNav()}</aside>
        </div>
      )}
    </>
  );
}
