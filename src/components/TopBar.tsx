import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Camera,
  Copy,
  Download,
  Minus,
  PanelRight,
  Search,
  Square,
  Video,
  X,
} from "lucide-react";
import {
  closeAppWindow,
  isAppWindowMaximized,
  minimizeAppWindow,
  toggleMaximizeAppWindow,
} from "../services/tauriBridge";
import { formatSessionClock } from "../utils/format";
import type { CaptureStatus, UpdateCheckResult } from "../types/clipmaid";

interface TopBarProps {
  captureStatus: CaptureStatus | null;
  isArmed: boolean;
  isTogglingReplay: boolean;
  onToggleArmed: () => void;
  isManualRecording: boolean;
  isTogglingManualRec: boolean;
  manualRecSeconds: number;
  onToggleManualRecording: () => void;
  isTakingScreenshot: boolean;
  onTakeScreenshot: () => void;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  showRightPanel: boolean;
  onToggleRightPanel: () => void;
  updateInfo?: UpdateCheckResult | null;
  onOpenUpdate?: (url: string) => void;
}

export function TopBar({
  captureStatus,
  isArmed,
  isTogglingReplay,
  onToggleArmed,
  isManualRecording,
  isTogglingManualRec,
  manualRecSeconds,
  onToggleManualRecording,
  isTakingScreenshot,
  onTakeScreenshot,
  searchQuery,
  onSearchChange,
  showRightPanel,
  onToggleRightPanel,
  updateInfo,
  onOpenUpdate,
}: TopBarProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    const syncMaximized = () => {
      void isAppWindowMaximized()
        .then((val) => {
          if (active) setIsMaximized(val);
        })
        .catch((error) => {
          console.error("[TopBar] isAppWindowMaximized failed:", error);
        });
    };

    syncMaximized();

    if (isTauri()) {
      void getCurrentWindow()
        .onResized(() => {
          syncMaximized();
        })
        .then((fn) => {
          if (active) unlisten = fn;
          else fn();
        })
        .catch((error) => {
          console.error("[TopBar] onResized subscription failed:", error);
        });
    }

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  const handleMinimize = async () => {
    try {
      await minimizeAppWindow();
    } catch (error) {
      console.error("[TopBar] minimizeAppWindow failed:", error);
    }
  };

  const handleToggleMaximize = async () => {
    try {
      const next = await toggleMaximizeAppWindow();
      setIsMaximized(next);
    } catch (error) {
      console.error("[TopBar] toggleMaximizeAppWindow failed:", error);
    }
  };

  const handleClose = async () => {
    try {
      await closeAppWindow();
    } catch (error) {
      console.error("[TopBar] closeAppWindow failed:", error);
    }
  };

  const isRecording = captureStatus?.is_recording ?? false;

  const statusBadgeText = isTogglingReplay
    ? isArmed
      ? "Beendet…"
      : "Startet…"
    : isArmed
      ? isRecording
        ? "Replay-Buffer läuft"
        : "Replay-Buffer startet…"
      : "Replay-Buffer starten";

  return (
    <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-rule bg-paper-2 pl-4 pr-2 select-none">
      {/* Left capture controls */}
      <div className="flex min-w-0 shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={isTogglingReplay}
          onClick={onToggleArmed}
          className={`inline-flex h-8 items-center gap-2 rounded-xl border px-3 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
            isArmed
              ? "border-success bg-success-soft/70 text-ink hover:bg-paper-3"
              : "border-rule-2 bg-paper text-muted hover:border-accent hover:bg-paper-3 hover:text-ink"
          }`}
          title={
            isArmed
              ? "Klicken, um den Replay-Buffer zu beenden"
              : "Klicken, um den Replay-Buffer dauerhaft zu starten"
          }
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${
              isArmed ? "bg-success animate-rec-dot" : "bg-muted"
            }`}
          />
          {statusBadgeText}
        </button>

        <button
          type="button"
          disabled={isTogglingManualRec}
          onClick={onToggleManualRecording}
          className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
            isManualRecording
              ? "border-error bg-error-soft text-error hover:bg-error hover:text-accent-ink"
              : "border-rule-2 bg-paper text-ink-2 hover:border-accent hover:bg-paper-3 hover:text-ink"
          }`}
          title={
            isManualRecording
              ? "Durchgehende Aufnahme stoppen & speichern"
              : "Durchgehende Aufnahme starten"
          }
        >
          {isManualRecording ? (
            <>
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-error animate-rec-dot"
              />
              <span className="tabular-nums">
                REC {formatSessionClock(manualRecSeconds)}
              </span>
            </>
          ) : (
            <>
              <Video className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span className="hidden sm:inline">Aufnahme</span>
            </>
          )}
        </button>

        <button
          type="button"
          disabled={isTakingScreenshot}
          onClick={onTakeScreenshot}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs font-medium whitespace-nowrap text-ink-2 transition-colors hover:border-accent hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
          title="4K-Screenshot erstellen & direkt in Zwischenablage kopieren"
        >
          <Camera className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <span className="hidden md:inline">
            {isTakingScreenshot ? "Foto…" : "4K Screenshot"}
          </span>
        </button>
      </div>

      {/* Draggable spacer for frameless window */}
      <div
        data-tauri-drag-region
        className="h-full min-w-[16px] flex-1 cursor-default"
      />

      {/* Right search, utility actions & native window controls */}
      <div className="flex min-w-0 shrink-0 items-center gap-2">
        <div className="relative w-36 sm:w-44 lg:w-56">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Clips & Games suchen..."
            className="h-8 w-full rounded-xl border border-muted bg-paper pr-3 pl-8 text-xs text-ink placeholder:text-muted transition-colors focus:border-accent"
          />
        </div>

        {updateInfo?.update_available && onOpenUpdate && (
          <button
            type="button"
            onClick={() => onOpenUpdate(updateInfo.release_url)}
            title={`Neue Version v${updateInfo.latest_version} auf GitHub herunterladen`}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-accent bg-accent-soft px-2.5 text-xs font-medium whitespace-nowrap text-accent transition-colors hover:bg-paper-3"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Update v{updateInfo.latest_version}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleRightPanel}
          title={
            showRightPanel
              ? "Seitenleiste ausblenden"
              : "Seitenleiste einblenden"
          }
          className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition-colors ${
            showRightPanel
              ? "border-accent bg-accent-soft text-ink"
              : "border-rule-2 bg-paper text-muted hover:bg-paper-3 hover:text-ink"
          }`}
        >
          <PanelRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {/* Frameless window controls: Minimize, Maximize/Restore, Close */}
        <div className="ml-1 flex shrink-0 items-center border-l border-rule pl-1.5">
          <button
            type="button"
            onClick={() => void handleMinimize()}
            title="Minimieren"
            aria-label="Fenster minimieren"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-muted transition-colors hover:bg-paper-3 hover:text-ink"
          >
            <Minus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => void handleToggleMaximize()}
            title={isMaximized ? "Wiederherstellen" : "Maximieren"}
            aria-label={
              isMaximized ? "Fenster wiederherstellen" : "Fenster maximieren"
            }
            className="flex h-8 w-8 items-center justify-center rounded-xl text-muted transition-colors hover:bg-paper-3 hover:text-ink"
          >
            {isMaximized ? (
              <Copy className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Square className="h-3 w-3" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleClose()}
            title="In den System-Tray minimieren"
            aria-label="In den System-Tray minimieren"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-muted transition-colors hover:bg-error hover:text-accent-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}
