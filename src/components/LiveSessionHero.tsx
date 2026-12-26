import {
  Camera,
  Clapperboard,
  Clock,
  Monitor,
  Play,
  Radio,
  Video,
} from "lucide-react";
import { formatSessionClock } from "../utils/format";
import type { CaptureStatus, ClipmaidSettings, MonitorInfo } from "../types/clipmaid";

interface LiveSessionHeroProps {
  isArmed: boolean;
  isRecording: boolean;
  isTogglingReplay: boolean;
  captureStatus: CaptureStatus | null;
  monitors: MonitorInfo[];
  activeMonitor: MonitorInfo | null;
  sessionSeconds: number;
  sessionClipsCount: number;
  lastClipLabel: string | null;
  settings: ClipmaidSettings;
  isSavingClip: boolean;
  isManualRecording: boolean;
  isTogglingManualRec: boolean;
  manualRecSeconds: number;
  isTakingScreenshot: boolean;
  onToggleArmed: () => void;
  onToggleManualRecording: () => void;
  onTakeScreenshot: () => void;
  onSelectMonitor: (monitorId: string) => void;
  onSaveReplayClip: (durationSec?: number) => void;
}

export function LiveSessionHero({
  isArmed,
  isRecording,
  isTogglingReplay,
  captureStatus,
  monitors,
  activeMonitor,
  sessionSeconds,
  sessionClipsCount,
  lastClipLabel,
  settings,
  isSavingClip,
  isManualRecording,
  isTogglingManualRec,
  manualRecSeconds,
  isTakingScreenshot,
  onToggleArmed,
  onToggleManualRecording,
  onTakeScreenshot,
  onSelectMonitor,
  onSaveReplayClip,
}: LiveSessionHeroProps) {
  const activeEncoder = captureStatus?.active_encoder || settings.encoder;
  const bufferSegments = captureStatus?.buffer_segments ?? 0;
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

  const clipPresets = settings.clip_hotkeys ?? [];

  const badgeText = isManualRecording
    ? "Daueraufnahme aktiv"
    : isArmed
      ? "Replay-Buffer aktiv"
      : "Replay-Buffer aus";

  const headline = isManualRecording
    ? "Durchgehende Aufnahme läuft"
    : isArmed
      ? "Bildschirmerfassung läuft"
      : "Replay-Buffer gestoppt";

  const subStatus = isManualRecording
    ? `Nimmt als MP4 auf (${settings.recording_hotkey || "Alt+R"} zum Stoppen)`
    : isArmed
      ? `Nimmt dauerhaft im Hintergrund auf – drücke ${settings.hotkey || "F8"} zum Clippen`
      : "Starte den Replay-Buffer oder eine durchgehende Aufnahme";

  const monitorLabel =
    captureStatus?.active_monitor ??
    (activeMonitor
      ? `${activeMonitor.name} (${activeMonitor.width}×${activeMonitor.height})`
      : "Primärer Monitor");

  return (
    <section className="flex flex-col justify-between rounded-2xl border border-rule bg-paper-2 p-5">
      {/* Top status row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-medium ${
              isManualRecording
                ? "bg-error-soft text-error"
                : isArmed
                  ? "bg-success-soft text-success"
                  : "bg-paper-3 text-muted"
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                isManualRecording
                  ? "bg-error animate-rec-dot"
                  : isArmed
                    ? "bg-success animate-rec-dot"
                    : "bg-muted"
              }`}
            />
            {badgeText}
          </span>

          <span className="border-l border-rule pl-3 text-xs text-ink-2">
            {subStatus}
          </span>
        </div>

        <div className="inline-flex items-center gap-2.5 rounded-xl bg-paper-3 px-3 py-1">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              isManualRecording || isRecording
                ? "bg-error animate-rec-dot"
                : "bg-muted"
            }`}
          />
          <span
            className={`text-xs font-medium ${
              isManualRecording || isRecording ? "text-error" : "text-muted"
            }`}
          >
            {isManualRecording
              ? "Aufnahme"
              : isRecording
                ? "Puffer"
                : isArmed
                  ? "Startet"
                  : "Aus"}
          </span>
          <span className="display-head border-l border-rule pl-2.5 text-xl text-ink tabular-nums">
            {formatSessionClock(
              isManualRecording ? manualRecSeconds : sessionSeconds,
            )}
          </span>
        </div>
      </div>

      {/* Main title + session controls */}
      <div className="my-5">
        <h1 className="display-head truncate text-2xl text-ink">{headline}</h1>

        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-xl bg-paper-3 px-2.5 py-1 text-xs text-ink-2 tabular-nums">
            <Play className="h-3 w-3 text-accent" aria-hidden="true" />
            {sessionClipsCount} Clips erfasst
          </span>

          <span className="inline-flex items-center gap-1.5 rounded-xl bg-paper-3 px-2.5 py-1 text-xs text-ink-2 tabular-nums">
            <Clock className="h-3 w-3 text-muted" aria-hidden="true" />
            {lastClipLabel ? `Letzter Clip ${lastClipLabel}` : "Noch kein Clip"}
          </span>

          <button
            type="button"
            disabled={isTogglingReplay}
            onClick={onToggleArmed}
            className={`inline-flex h-8 items-center gap-1.5 rounded-xl px-3.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              isArmed
                ? "border border-error bg-error-soft text-error hover:bg-error hover:text-accent-ink"
                : "bg-accent text-accent-ink hover:bg-accent-2"
            }`}
          >
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            {isTogglingReplay
              ? isArmed
                ? "Beendet…"
                : "Startet…"
              : isArmed
                ? "Replay-Buffer beenden"
                : "Replay-Buffer starten"}
          </button>

          <button
            type="button"
            disabled={isTogglingManualRec}
            onClick={onToggleManualRecording}
            className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              isManualRecording
                ? "border-error bg-error-soft text-error hover:bg-error hover:text-accent-ink"
                : "border-rule-2 bg-paper text-ink hover:border-accent hover:bg-paper-3"
            }`}
          >
            <Video className="h-3.5 w-3.5" aria-hidden="true" />
            {isTogglingManualRec
              ? "Moment…"
              : isManualRecording
                ? "Aufnahme stoppen"
                : "Aufnahme starten"}
          </button>

          <button
            type="button"
            disabled={isTakingScreenshot}
            onClick={onTakeScreenshot}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-paper-3 disabled:cursor-not-allowed disabled:opacity-60"
            title="4K-Screenshot erstellen & in Zwischenablage kopieren"
          >
            <Camera className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            {isTakingScreenshot ? "Erstellt…" : "4K Screenshot"}
          </button>

          {isRecording &&
            (clipPresets.length > 0 ? (
              clipPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isSavingClip}
                  onClick={() => onSaveReplayClip(preset.duration_sec)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-2 disabled:cursor-not-allowed disabled:opacity-50"
                  title={`${preset.label} (${preset.duration_sec}s · ${preset.hotkey || "Klick"})`}
                >
                  <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
                  {isSavingClip ? "Speichert…" : `${preset.duration_sec}s Clip`}
                </button>
              ))
            ) : (
              <button
                type="button"
                disabled={isSavingClip}
                onClick={() => onSaveReplayClip()}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-2 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
                {isSavingClip ? "Speichert..." : "Jetzt clippen"}
              </button>
            ))}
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
              className="h-8 rounded-xl border border-muted bg-paper px-2 text-xs text-ink transition-colors focus:border-accent"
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
              ? `Buffer: ${Math.min(bufferSegments * 2, Math.max(0, settings.replay_buffer_seconds))}s / ${settings.replay_buffer_seconds}s`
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
