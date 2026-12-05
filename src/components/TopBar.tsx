import { useEffect, useState } from "react";
import {
  Copy,
  Minus,
  Monitor,
  PanelRight,
  Search,
  Square,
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
    ? "Aufnahme aus"
    : captureMode === "desktop"
      ? "Desktop-Erfassung"
      : captureMode === "fullscreen_active"
        ? "Vollbild aktiv"
        : "Warte auf Vollbild";

  return (
    <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-rule bg-paper-2 pl-5 pr-2 select-none">
      {/* Left capture controls */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleArmed}
          className={`inline-flex h-8 items-center gap-2 rounded-none border px-3 text-xs font-medium transition-colors ${
            isRecording
              ? "border-success bg-paper text-ink hover:bg-paper-3"
              : isArmed
                ? "border-warning bg-paper text-warning hover:bg-paper-3"
                : "border-rule-2 bg-paper text-muted hover:bg-paper-3 hover:text-ink"
          }`}
          title="Aufnahme-Überwachung / Replay-Buffer starten oder stoppen"
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-none ${
              isRecording
                ? "bg-success animate-rec-dot"
                : isArmed
                  ? "bg-warning"
                  : "bg-muted"
            }`}
          />
          {statusBadgeText}
        </button>

        <button
          type="button"
          onClick={onToggleDesktopCapture}
          className="inline-flex h-8 items-center gap-1.5 rounded-none border border-rule-2 bg-paper px-2.5 text-xs font-medium text-ink-2 transition-colors hover:bg-paper-3"
          title={
            desktopCaptureEnabled
              ? "Desktop-Erfassung ist AN (nimmt den gewählten Monitor komplett auf)"
              : "Desktop-Erfassung ist AUS (nimmt nur Vollbild-Spiele/Anwendungen auf)"
          }
        >
          <Monitor
            className={`h-3.5 w-3.5 ${
              desktopCaptureEnabled ? "text-accent" : "text-muted"
            }`}
            aria-hidden="true"
          />
          <span>Desktop:</span>
          <span
            className={`font-medium ${
              desktopCaptureEnabled ? "text-accent" : "text-muted"
            }`}
          >
            {desktopCaptureEnabled ? "AN" : "AUS"}
          </span>
        </button>

        <button
          type="button"
          onClick={onToggleAutoClip}
          className="hidden h-8 items-center gap-1.5 rounded-none border border-rule-2 bg-paper px-2.5 text-xs font-medium text-ink-2 transition-colors hover:bg-paper-3 md:inline-flex"
          title="Auto-Clip Erkennung umschalten"
        >
          <span>Auto-Clip</span>
          <span
            className={`font-medium ${
              autoClipEnabled ? "text-accent" : "text-muted"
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
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Clips & Games suchen..."
            className="h-8 w-full rounded-none border border-muted bg-paper pr-3 pl-8 text-xs text-ink placeholder:text-muted transition-colors focus:border-accent"
          />
        </div>

        <button
          type="button"
          onClick={onToggleRightPanel}
          title={
            showRightPanel
              ? "Seitenleiste ausblenden"
              : "Seitenleiste einblenden"
          }
          className={`relative flex h-8 w-8 items-center justify-center rounded-none border transition-colors ${
            showRightPanel
              ? "border-accent bg-accent-soft text-ink"
              : "border-rule-2 bg-paper text-muted hover:bg-paper-3 hover:text-ink"
          }`}
        >
          <PanelRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {/* Frameless window controls: Minimize, Maximize/Restore, Close */}
        <div className="ml-1 flex items-center border-l border-rule pl-1.5">
          <button
            type="button"
            onClick={() => void minimizeAppWindow()}
            title="Minimieren"
            aria-label="Fenster minimieren"
            className="flex h-8 w-8 items-center justify-center rounded-none text-muted transition-colors hover:bg-paper-3 hover:text-ink"
          >
            <Minus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => void handleToggleMaximize()}
            title={isMaximized ? "Wiederherstellen" : "Maximieren"}
            aria-label={isMaximized ? "Fenster wiederherstellen" : "Fenster maximieren"}
            className="flex h-8 w-8 items-center justify-center rounded-none text-muted transition-colors hover:bg-paper-3 hover:text-ink"
          >
            {isMaximized ? (
              <Copy className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Square className="h-3 w-3" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void closeAppWindow()}
            title="Schließen"
            aria-label="Clipmaid schließen"
            className="flex h-8 w-8 items-center justify-center rounded-none text-muted transition-colors hover:bg-error hover:text-accent-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}
