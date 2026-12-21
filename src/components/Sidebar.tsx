import { Film, Home, Scissors, Settings } from "lucide-react";
import clipmaidLogo from "../assets/clipmaid-logo.png";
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
    <aside className="flex w-[64px] shrink-0 flex-col items-center border-r border-rule bg-paper-2 py-3.5 select-none">
      {/* Brand mark */}
      <button
        type="button"
        onClick={() => onSelectTab("dashboard")}
        title="Clipmaid"
        className="mb-6 flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl border border-rule-2 bg-paper shadow-sm transition-colors hover:border-accent"
      >
        <img
          src={clipmaidLogo}
          alt="Clipmaid"
          className="h-10 w-10 object-cover"
        />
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
              className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                isActive
                  ? "border border-accent/50 bg-accent-soft text-accent shadow-sm"
                  : "text-muted hover:bg-paper-3 hover:text-ink"
              }`}
            >
              <Icon className="h-4.5 w-4.5" aria-hidden="true" />
            </button>
          );
        })}
      </nav>

      {/* Bottom settings */}
      <div className="flex flex-col items-center">
        <button
          type="button"
          onClick={() => onSelectTab("settings")}
          title="Einstellungen"
          aria-label="Einstellungen"
          className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
            activeTab === "settings"
              ? "border border-accent/50 bg-accent-soft text-accent shadow-sm"
              : "text-muted hover:bg-paper-3 hover:text-ink"
          }`}
        >
          <Settings className="h-4.5 w-4.5" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
