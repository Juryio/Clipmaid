import { Film, Home, Play, Scissors, Settings } from "lucide-react";
import type { NavTab } from "../types/clipmaid";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
}

export function Sidebar({ activeTab, onSelectTab }: SidebarProps) {
  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: typeof Home;
  }> = [
    { id: "dashboard", label: "Startseite", icon: Home },
    { id: "library", label: "Clips & Bibliothek", icon: Film },
    { id: "editor", label: "Clip Editor", icon: Scissors },
  ];

  return (
    <aside className="flex w-[64px] shrink-0 flex-col items-center border-r border-white/[0.06] bg-[#0e1017] py-3.5 select-none">
      {/* Brand mark */}
      <button
        type="button"
        onClick={() => onSelectTab("dashboard")}
        title="Clipmaid"
        className="group mb-6 flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 text-white shadow-[0_0_20px_rgba(124,58,237,0.45)] transition hover:brightness-110"
      >
        <Play className="h-4.5 w-4.5 translate-x-[1px] fill-current" />
      </button>

      {/* Primary navigation */}
      <nav className="flex flex-1 flex-col items-center gap-2.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              title={item.label}
              aria-label={item.label}
              className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition ${
                isActive
                  ? "bg-violet-600 text-white shadow-[0_0_18px_rgba(124,58,237,0.45)]"
                  : "text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
              }`}
            >
              <Icon className="h-4.5 w-4.5" />
            </button>
          );
        })}
      </nav>

      {/* Bottom settings + profile */}
      <div className="flex flex-col items-center gap-3">
        <button
          type="button"
          onClick={() => onSelectTab("settings")}
          title="Einstellungen"
          aria-label="Einstellungen"
          className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
            activeTab === "settings"
              ? "bg-violet-600 text-white shadow-[0_0_18px_rgba(124,58,237,0.45)]"
              : "text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
          }`}
        >
          <Settings className="h-4.5 w-4.5" />
        </button>

        <button
          type="button"
          onClick={() => onSelectTab("settings")}
          title="Clipmaid Profil (Online)"
          className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-[#171a24] text-xs font-semibold tracking-tight text-zinc-200 transition hover:border-violet-500/40"
        >
          CM
          <span className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#0e1017] bg-emerald-400" />
        </button>
      </div>
    </aside>
  );
}
