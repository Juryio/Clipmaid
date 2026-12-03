import { useEffect, useState } from "react";
import {
  Bell,
  Copy,
  Minus,
  Monitor,
  Search,
  Square,
  Users,
  X,
} from "lucide-react";
import {
  closeAppWindow,
  isAppWindowMaximized,
  minimizeAppWindow,
  toggleMaximizeAppWindow,
} from "../services/tauriBridge";
import type { CaptureStatus } from "../types/clipmaid";

interface TopBarProps {
  captureStatus: CaptureStatus | null;
  isArmed: boolean;
  onToggleArmed: () => void;
  desktopCaptureEnabled: boolean;
  onToggleDesktopCapture: () => void;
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
  captureStatus,
  isArmed,
  onToggleArmed,
  desktopCaptureEnabled,
  onToggleDesktopCapture,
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
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    void isAppWindowMaximized().then(setIsMaximized);
  }, []);

  const handleToggleMaximize = async () => {
    const next = await toggleMaximizeAppWindow();
    setIsMaximized(next);
  };

  const isRecording = captureStatus?.is_recording ?? false;
  const captureMode = captureStatus?.capture_mode ?? "idle";

  const statusBadgeText = !isArmed
    ? "AUFNAHME AUS"
    : captureMode === "desktop"
      ? "DESKTOP ERFASSUNG"
      : captureMode === "fullscreen_active"
        ? "VOLLBILD AKTIV"
        : "WARTE AUF VOLLBILD";

  return (
    <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-white/[0.06] bg-[#0e1017]/95 pl-5 pr-2 select-none">
      {/* Left capture controls */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleArmed}
          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[11px] font-semibold tracking-wider uppercase transition ${
            isRecording
              ? "border-emerald-500/30 bg-[#141821] text-zinc-100 hover:border-emerald-500/50"
              : isArmed
                ? "border-amber-500/30 bg-[#171922] text-amber-200 hover:border-amber-500/50"
                : "border-white/[0.08] bg-[#141720] text-zinc-400 hover:text-zinc-200"
          }`}
          title="Aufnahme-Überwachung / Replay-Buffer starten oder stoppen"
        >
          <span
            className={`h-2 w-2 rounded-full ${
              isRecording
                ? "bg-emerald-400 animate-rec-dot"
                : isArmed
                  ? "bg-amber-400"
                  : "bg-zinc-600"
            }`}
          />
          {statusBadgeText}
        </button>

        <button
          type="button"
          onClick={onToggleDesktopCapture}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
            desktopCaptureEnabled
              ? "border-violet-500/35 bg-violet-500/12 text-violet-200 hover:bg-violet-500/20"
              : "border-white/[0.07] bg-[#141720] text-zinc-300 hover:border-white/[0.14]"
          }`}
          title={
            desktopCaptureEnabled
              ? "Desktop-Erfassung ist AN (nimmt den gewählten Monitor komplett auf)"
              : "Desktop-Erfassung ist AUS (nimmt nur Vollbild-Spiele/Anwendungen auf)"
          }
        >
          <Monitor className="h-3.5 w-3.5 text-violet-400" />
          <span>Desktop:</span>
          <span
            className={`font-semibold ${
              desktopCaptureEnabled ? "text-emerald-400" : "text-zinc-400"
            }`}
          >
            {desktopCaptureEnabled ? "AN" : "AUS"}
          </span>
        </button>

        <button
          type="button"
          onClick={onToggleAutoClip}
          className="hidden items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#141720] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-white/[0.14] md:inline-flex"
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

      {/* Draggable spacer for frameless window */}
      <div
        data-tauri-drag-region
        onDoubleClick={() => void handleToggleMaximize()}
        className="h-full min-w-[24px] flex-1 cursor-default"
      />

      {/* Right search, utility actions & native window controls */}
      <div className="flex items-center gap-2">
        <div className="relative w-48 lg:w-60">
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
          title={
            showRightPanel
              ? "Seitenleiste ausblenden"
              : "Seitenleiste einblenden"
          }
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

        {/* Frameless window controls: Minimize, Maximize/Restore, Close */}
        <div className="ml-1 flex items-center border-l border-white/[0.07] pl-1.5">
          <button
            type="button"
            onClick={() => void minimizeAppWindow()}
            title="Minimieren"
            aria-label="Fenster minimieren"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.07] hover:text-white"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void handleToggleMaximize()}
            title={isMaximized ? "Wiederherstellen" : "Maximieren"}
            aria-label={isMaximized ? "Fenster wiederherstellen" : "Fenster maximieren"}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.07] hover:text-white"
          >
            {isMaximized ? (
              <Copy className="h-3 w-3" />
            ) : (
              <Square className="h-3 w-3" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void closeAppWindow()}
            title="Schließen"
            aria-label="Clipmaid schließen"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-rose-500/80 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
