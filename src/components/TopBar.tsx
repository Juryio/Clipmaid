import { Bell, Search, Users } from "lucide-react";

interface TopBarProps {
  isRecording: boolean;
  onToggleRecording: () => void;
  autoClipEnabled: boolean;
  onToggleAutoClip: () => void;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  unreadNotifications: number;
  onNotificationClick: () => void;
  onlineFriendsCount: number;
  showRightPanel: boolean;
  onToggleRightPanel: () => void;
}

export function TopBar({
  isRecording,
  onToggleRecording,
  autoClipEnabled,
  onToggleAutoClip,
  searchQuery,
  onSearchChange,
  unreadNotifications,
  onNotificationClick,
  onlineFriendsCount,
  showRightPanel,
  onToggleRightPanel,
}: TopBarProps) {
  return (
    <header className="flex h-[54px] shrink-0 items-center justify-between gap-4 border-b border-white/[0.06] bg-[#0e1017]/95 px-5 select-none">
      {/* Left capture controls */}
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleRecording}
          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[11px] font-semibold tracking-wider uppercase transition ${
            isRecording
              ? "border-emerald-500/25 bg-[#141821] text-zinc-100 hover:border-emerald-500/45"
              : "border-white/[0.08] bg-[#141720] text-zinc-400 hover:text-zinc-200"
          }`}
          title="Aufnahme / Replay-Buffer umschalten"
        >
          <span
            className={`h-2 w-2 rounded-full ${
              isRecording ? "bg-emerald-400 animate-rec-dot" : "bg-zinc-600"
            }`}
          />
          {isRecording ? "SCREEN RECORDING" : "RECORDING PAUSIERT"}
        </button>

        <button
          type="button"
          onClick={onToggleAutoClip}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#141720] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-white/[0.14]"
          title="Auto-Clip Erkennung umschalten"
        >
          <span>Auto-Clip</span>
          <span
            className={`font-semibold ${
              autoClipEnabled ? "text-emerald-400" : "text-zinc-500"
            }`}
          >
            {autoClipEnabled ? "AN" : "AUS"}
          </span>
        </button>
      </div>

      {/* Right search & utility actions */}
      <div className="flex items-center gap-2.5">
        <div className="relative w-56 lg:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Clips & Games suchen..."
            className="w-full rounded-lg border border-white/[0.07] bg-[#141720] py-1.5 pr-3 pl-8 text-xs text-zinc-200 placeholder-zinc-500 outline-none transition focus:border-violet-500/50 focus:bg-[#171b26]"
          />
        </div>

        <button
          type="button"
          onClick={onNotificationClick}
          title="Benachrichtigungen"
          className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.07] bg-[#141720] text-zinc-400 transition hover:border-white/[0.15] hover:text-zinc-100"
        >
          <Bell className="h-3.5 w-3.5" />
          {unreadNotifications > 0 && (
            <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-rose-500" />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleRightPanel}
          title={showRightPanel ? "Seitenleiste ausblenden" : "Seitenleiste einblenden"}
          className={`relative flex h-8 w-8 items-center justify-center rounded-lg border transition ${
            showRightPanel
              ? "border-violet-500/35 bg-violet-500/10 text-zinc-100"
              : "border-white/[0.07] bg-[#141720] text-zinc-400 hover:text-zinc-100"
          }`}
        >
          <Users className="h-3.5 w-3.5" />
          {onlineFriendsCount > 0 && (
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-violet-600 px-1 text-[10px] font-bold text-white">
              {onlineFriendsCount}
            </span>
          )}
        </button>

        {/* Subtle decorative status dots matching mockup */}
        <div className="ml-1 hidden items-center gap-1.5 pl-2 sm:flex">
          <span className="h-2.5 w-2.5 rounded-full bg-zinc-700/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-zinc-700/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-zinc-700/80" />
        </div>
      </div>
    </header>
  );
}
