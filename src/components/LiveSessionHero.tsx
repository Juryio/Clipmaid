import { Clapperboard, Clock, Monitor, Play, Radio } from "lucide-react";
import { formatSessionClock } from "../utils/format";
import type { CaptureStatus, ClipmaidSettings, MonitorInfo } from "../types/clipmaid";

interface LiveSessionHeroProps {
  isArmed: boolean;
  isRecording: boolean;
  captureStatus: CaptureStatus | null;
  monitors: MonitorInfo[];
  activeMonitor: MonitorInfo | null;
  sessionSeconds: number;
  sessionClipsCount: number;
  lastClipLabel: string | null;
  settings: ClipmaidSettings;
  isSavingClip: boolean;
  onToggleArmed: () => void;
  onToggleDesktopCapture: () => void;
  onSelectMonitor: (monitorId: string) => void;
  onSaveReplayClip: () => void;
}

export function LiveSessionHero({
  isArmed,
  isRecording,
  captureStatus,
  monitors,
  activeMonitor,
  sessionSeconds,
  sessionClipsCount,
  lastClipLabel,
  settings,
  isSavingClip,
  onToggleArmed,
  onToggleDesktopCapture,
  onSelectMonitor,
  onSaveReplayClip,
}: LiveSessionHeroProps) {
  const activeEncoder = captureStatus?.active_encoder || settings.encoder;
  const bufferSegments = captureStatus?.buffer_segments ?? 0;
  const captureMode = captureStatus?.capture_mode ?? "idle";
  const activeGame = captureStatus?.active_game ?? null;
  const activeAudioRoles = captureStatus?.active_audio_roles ?? [];
  const activeAudioLabel = activeAudioRoles
    .map((role) =>
      role === "game"
        ? "Game"
        : role === "chat"
          ? "Chat"
          : role === "mic"
            ? captureStatus?.is_mic_muted
              ? "Mic (Stumm)"
              : "Mic"
            : role,
    )
    .join(", ");

  const badgeText = !isArmed
    ? "Bereit"
    : captureMode === "desktop"
      ? "Desktop-Erfassung"
      : captureMode === "fullscreen_active"
        ? "Live-Session"
        : "Vollbild-Modus";

  const headline = !isArmed
    ? "Keine aktive Aufnahme"
    : captureMode === "desktop"
      ? "Desktop-Erfassung aktiv"
      : captureMode === "fullscreen_active"
        ? (activeGame ?? "Vollbildanwendung")
        : "Warte auf Vollbildanwendung";

  const subStatus = !isArmed
    ? settings.desktop_capture_enabled
      ? "Desktop-Erfassung bereit"
      : "Nur Vollbildanwendungen"
    : captureMode === "desktop"
      ? "Nimmt gewählten Monitor auf"
      : captureMode === "fullscreen_active"
        ? "Vollbild-Spiel erkannt"
        : "Starte ein Spiel im Vollbild oder aktiviere Desktop-Erfassung";

  const monitorLabel =
    captureStatus?.active_monitor ??
    (activeMonitor
      ? `${activeMonitor.name} (${activeMonitor.width}×${activeMonitor.height})`
      : "Primärer Monitor");

  return (
    <section className="flex flex-col justify-between rounded-none border border-rule bg-paper-2 p-5">
      {/* Top status row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium ${
              isRecording
                ? "bg-success-soft text-success"
                : isArmed
                  ? "bg-warning-soft text-warning"
                  : "bg-paper-3 text-muted"
            }`}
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
            {badgeText}
          </span>

          <span className="border-l border-rule pl-3 text-xs text-ink-2">
            {subStatus}
          </span>
        </div>

        <div className="inline-flex items-center gap-2.5 bg-paper-3 px-3 py-1">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-none ${
              isRecording ? "bg-error animate-rec-dot" : "bg-muted"
            }`}
          />
          <span
            className={`text-xs font-medium ${
              isRecording ? "text-error" : "text-muted"
            }`}
          >
            {isRecording ? "Aufnahme" : isArmed ? "Bereit" : "Inaktiv"}
          </span>
          <span className="display-head border-l border-rule pl-2.5 text-xl text-ink tabular-nums">
            {formatSessionClock(sessionSeconds)}
          </span>
        </div>
      </div>

      {/* Main title + session controls */}
      <div className="my-5">
        <h1 className="display-head truncate text-2xl text-ink">{headline}</h1>

        <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 bg-paper-3 px-2.5 py-1 text-xs text-ink-2 tabular-nums">
            <Play className="h-3 w-3 text-accent" aria-hidden="true" />
            {sessionClipsCount} Clips erfasst
          </span>

          <span className="inline-flex items-center gap-1.5 bg-paper-3 px-2.5 py-1 text-xs text-ink-2 tabular-nums">
            <Clock className="h-3 w-3 text-muted" aria-hidden="true" />
            {lastClipLabel ? `Letzter Clip ${lastClipLabel}` : "Noch kein Clip"}
          </span>

          <button
            type="button"
            onClick={onToggleArmed}
            className={`inline-flex h-8 items-center gap-1.5 rounded-none px-3 text-xs font-medium transition-colors ${
              isArmed
                ? "border border-error bg-error-soft text-error hover:bg-error hover:text-accent-ink"
                : "bg-accent text-accent-ink hover:bg-accent-2"
            }`}
          >
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            {isArmed ? "Überwachung stoppen" : "Replay-Buffer starten"}
          </button>

          <button
            type="button"
            onClick={onToggleDesktopCapture}
            className={`inline-flex h-8 items-center gap-1.5 rounded-none border px-3 text-xs font-medium transition-colors ${
              settings.desktop_capture_enabled
                ? "border-accent bg-accent-soft text-ink hover:bg-paper-3"
                : "border-rule-2 bg-paper text-ink-2 hover:bg-paper-3"
            }`}
          >
            <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
            {settings.desktop_capture_enabled
              ? "Desktop-Erfassung AN"
              : "Desktop-Erfassung starten"}
          </button>

          {isRecording && (
            <button
              type="button"
              disabled={isSavingClip}
              onClick={onSaveReplayClip}
              className="inline-flex h-8 items-center gap-1.5 rounded-none bg-accent px-3 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
              {isSavingClip ? "Speichert..." : "Jetzt clippen"}
            </button>
          )}
        </div>
      </div>

      {/* Bottom monitor & hardware telemetry */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3">
        {monitors.length > 1 ? (
          <label className="inline-flex items-center gap-2 text-xs text-muted">
            <Monitor className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <select
              value={
                settings.selected_monitor_id || activeMonitor?.id || ""
              }
              onChange={(e) => onSelectMonitor(e.target.value)}
              title="Aufzunehmenden Monitor wählen"
              className="h-8 rounded-none border border-muted bg-paper px-2 text-xs text-ink transition-colors focus:border-accent"
            >
              {monitors.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.width}×{m.height})
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="inline-flex items-center gap-2 text-xs text-ink-2">
            <Monitor className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            {monitorLabel}
          </span>
        )}

        <div className="inline-flex flex-wrap items-center gap-2.5 text-xs text-ink-2 tabular-nums">
          <span>
            {settings.resolution} @ {settings.fps} FPS
          </span>
          <span className="border-l border-rule pl-2.5">{activeEncoder}</span>
          <span className="border-l border-rule pl-2.5 text-muted">
            {isRecording
              ? `Buffer: ${bufferSegments * 2}s / ${settings.replay_buffer_seconds}s`
              : `Buffer: ${settings.replay_buffer_seconds}s`}
          </span>
          {isRecording && (
            <span
              className={`border-l border-rule pl-2.5 ${
                activeAudioRoles.length > 0 ? "text-success" : "text-warning"
              }`}
            >
              {activeAudioRoles.length > 0
                ? `Audio: ${activeAudioLabel}`
                : "Kein Audio"}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
