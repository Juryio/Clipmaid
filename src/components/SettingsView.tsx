import { useEffect, useMemo, useState } from "react";
import {
  Cpu,
  Film,
  Folder,
  HardDrive,
  Keyboard,
  Mic,
  Monitor,
  MousePointer,
  RefreshCw,
  Save,
  Settings,
  Volume2,
} from "lucide-react";
import { toAssetUrl } from "../services/tauriBridge";
import { formatBytesCompact } from "../utils/format";
import type {
  AppInfo,
  AudioDevicesSnapshot,
  ClipmaidSettings,
  MonitorInfo,
  StorageStats,
} from "../types/clipmaid";

interface SettingsViewProps {
  settings: ClipmaidSettings;
  appInfo: AppInfo | null;
  monitors: MonitorInfo[];
  monitorPreviewVersion: number;
  audioDevices: AudioDevicesSnapshot;
  storageStats: StorageStats | null;
  isRefreshingMonitors: boolean;
  onRefreshMonitors: () => void;
  onRefreshAudio: () => void;
  onSave: (next: ClipmaidSettings) => void;
}

export function SettingsView({
  settings,
  appInfo,
  monitors,
  monitorPreviewVersion,
  audioDevices,
  storageStats,
  isRefreshingMonitors,
  onRefreshMonitors,
  onRefreshAudio,
  onSave,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<ClipmaidSettings>(settings);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const encoderOptions = useMemo(() => {
    const base = appInfo?.available_encoders?.length
      ? appInfo.available_encoders
      : ["NVENC AV1", "NVENC HEVC", "AMD AMF", "Intel QuickSync", "Software (x264)"];
    return base.includes(draft.encoder) ? base : [draft.encoder, ...base];
  }, [appInfo?.available_encoders, draft.encoder]);

  // Estimate clip size roughly from quality + duration + FPS + resolution
  const estimatedClipMb = useMemo(() => {
    const baseMbps =
      draft.video_quality === "Niedrig"
        ? 6
        : draft.video_quality === "Mittel"
          ? 12
          : draft.video_quality === "Ultra"
            ? 30
            : 20;
    const fpsFactor = draft.fps >= 120 ? 1.5 : draft.fps >= 60 ? 1.15 : 0.85;
    const resFactor =
      draft.resolution === "2160p"
        ? 1.8
        : draft.resolution === "1440p"
          ? 1.25
          : 1.0;
    const mb =
      ((baseMbps * fpsFactor * resFactor) / 8) * draft.replay_buffer_seconds;
    return Math.max(10, Math.round(mb));
  }, [
    draft.fps,
    draft.replay_buffer_seconds,
    draft.resolution,
    draft.video_quality,
  ]);

  const diskTotal = storageStats?.disk_total_bytes ?? 0;
  const diskFree = storageStats?.disk_free_bytes ?? 0;
  const clipsUsed = storageStats?.used_bytes ?? 0;
  const otherUsed = Math.max(0, diskTotal - diskFree - clipsUsed);
  const diskUsedPct =
    diskTotal > 0 ? Math.round(((diskTotal - diskFree) / diskTotal) * 100) : 0;
  const clipsPct = diskTotal > 0 ? (clipsUsed / diskTotal) * 100 : 0;
  const otherPct = diskTotal > 0 ? (otherUsed / diskTotal) * 100 : 0;
  const possibleClipsCount =
    estimatedClipMb > 0
      ? Math.floor(diskFree / (estimatedClipMb * 1_048_576))
      : 0;

  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-rule bg-paper-2 text-accent">
            <Settings className="h-4.5 w-4.5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="display-head text-xl text-ink">
              Einstellungen
            </h1>
            <p className="text-xs text-muted">
              Erfassungsmodus, Monitore, Audiogeräte, Clip-Qualität &amp;
              Tastaturkürzel
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onSave(draft)}
          className="inline-flex h-9 items-center gap-2 bg-accent px-4 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-2"
        >
          <Save className="h-3.5 w-3.5" aria-hidden="true" />
          Speichern
        </button>
      </div>

      <div className="grid max-w-5xl grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Desktop Capture Mode & Monitor Selection */}
        <section className="space-y-4 border-t border-rule bg-paper-2 p-5 lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-medium text-ink">
                <Monitor className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  Desktop-Erfassungsmodus &amp; Monitor-Auswahl
                </span>
              </h2>
              <p className="mt-1 max-w-2xl text-xs text-muted">
                Wenn der Desktop-Erfassungsmodus <strong className="text-ink">aus</strong> ist, nimmt
                Clipmaid ausschließlich aktive{" "}
                <strong className="text-ink">Vollbildanwendungen &amp; Spiele</strong> auf. Schalte ihn
                ein, um den gewählten Monitor jederzeit komplett zu erfassen.
              </p>
            </div>

            <button
              type="button"
              onClick={() =>
                setDraft({
                  ...draft,
                  desktop_capture_enabled: !draft.desktop_capture_enabled,
                })
              }
              className={`inline-flex h-9 items-center gap-2 border px-3.5 text-xs font-medium transition-colors ${
                draft.desktop_capture_enabled
                  ? "border-success bg-success-soft text-success"
                  : "border-rule-2 bg-paper text-ink hover:bg-paper-3"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 ${
                  draft.desktop_capture_enabled ? "bg-success" : "bg-muted"
                }`}
              />
              {draft.desktop_capture_enabled
                ? "Desktop-Erfassung AN"
                : "Nur Vollbildanwendungen"}
            </button>
          </div>

          {/* Monitor visual picker */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-2">
                Aufzunehmender Monitor
              </span>
              <button
                type="button"
                disabled={isRefreshingMonitors}
                onClick={onRefreshMonitors}
                className="inline-flex h-8 items-center gap-1.5 border border-rule-2 bg-paper px-2.5 text-xs text-ink transition-colors hover:bg-paper-3 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isRefreshingMonitors ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                Monitore aktualisieren
              </button>
            </div>

            {monitors.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[repeat(3,minmax(0,1fr))]">
                {monitors.map((monitor) => {
                  const isSelected =
                    draft.selected_monitor_id === monitor.id ||
                    (!draft.selected_monitor_id && monitor.is_primary);
                  const rawPreview = toAssetUrl(monitor.preview_path);
                  const previewUrl = rawPreview
                    ? `${rawPreview}?v=${monitorPreviewVersion}`
                    : undefined;

                  return (
                    <button
                      key={monitor.id}
                      type="button"
                      onClick={() => {
                        const updated = {
                          ...draft,
                          selected_monitor_id: monitor.id,
                        };
                        setDraft(updated);
                        onSave(updated);
                      }}
                      className={`group flex flex-col overflow-hidden border text-left transition-colors ${
                        isSelected
                          ? "border-accent bg-accent-soft"
                          : "border-rule bg-paper-3 hover:border-rule-2"
                      }`}
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-frame">
                        {previewUrl ? (
                          <img
                            src={previewUrl}
                            alt={monitor.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-muted">
                            <Monitor className="h-8 w-8" aria-hidden="true" />
                          </div>
                        )}
                        <span className="absolute right-2 bottom-2 bg-scrim px-1.5 py-0.5 text-[11px] tabular-nums text-overlay-ink">
                          {monitor.width}×{monitor.height}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                        <span className="min-w-0 truncate font-medium text-ink">
                          {monitor.name}
                        </span>
                        <span className="shrink-0 text-[11px] tabular-nums text-muted">
                          ({monitor.x}, {monitor.y})
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="bg-paper-3 p-4 text-center text-xs text-muted">
                Monitor-Erkennung wird in der Windows Desktop-App geladen.
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-6 border-t border-rule pt-3">
            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-ink">
              <input
                type="checkbox"
                checked={draft.capture_cursor}
                onChange={(e) =>
                  setDraft({ ...draft, capture_cursor: e.target.checked })
                }
                className="h-4 w-4 border border-muted bg-paper accent-accent"
              />
              <MousePointer className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              Mauscursor in der Aufnahme erfassen
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-ink">
              <input
                type="checkbox"
                checked={draft.record_microphone}
                onChange={(e) =>
                  setDraft({ ...draft, record_microphone: e.target.checked })
                }
                className="h-4 w-4 border border-muted bg-paper accent-accent"
              />
              <Mic className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
              Stimme über das Mikrofon beim Spielen aufnehmen
            </label>
          </div>
        </section>

        {/* Audio Devices */}
        <section className="space-y-3.5 border-t border-rule bg-paper-2 p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-medium text-ink">
              <Volume2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              <span className="min-w-0 break-words">Audio-Geräte</span>
            </h2>
            <button
              type="button"
              onClick={onRefreshAudio}
              className="inline-flex h-8 items-center gap-1.5 border border-rule-2 bg-paper px-2.5 text-xs text-ink transition-colors hover:bg-paper-3"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Neu laden
            </button>
          </div>

          <label className="block text-xs text-muted">
            Audiogerät (Game / System)
            <select
              value={draft.game_audio_device}
              onChange={(e) =>
                setDraft({ ...draft, game_audio_device: e.target.value })
              }
              className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs text-ink"
            >
              <option value="default">Standardabspielgerät von Windows</option>
              <option value="none">Kein Spiel-Audio (Aus)</option>
              {audioDevices.playback_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                  {dev.is_default ? " (Standard)" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs text-muted">
            Chatgerät (Discord / Voice)
            <select
              value={draft.chat_audio_device}
              onChange={(e) =>
                setDraft({ ...draft, chat_audio_device: e.target.value })
              }
              className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs text-ink"
            >
              <option value="default">
                Standardkommunikationsgerät von Windows
              </option>
              <option value="none">Kein Chatgerät (Aus)</option>
              {audioDevices.playback_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                  {dev.is_default ? " (Standard)" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs text-muted">
            Mikrofonanschluss
            <select
              value={draft.mic_audio_device}
              onChange={(e) =>
                setDraft({ ...draft, mic_audio_device: e.target.value })
              }
              className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs text-ink"
            >
              <option value="default">Standardmikrofon von Windows</option>
              {audioDevices.capture_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                  {dev.is_default ? " (Standard)" : ""}
                </option>
              ))}
            </select>
          </label>
        </section>

        {/* Clip Quality & Encoder */}
        <section className="space-y-3.5 border-t border-rule bg-paper-2 p-5">
          <h2 className="min-w-0 break-words text-sm font-medium text-ink">
            Clip-Einstellungen &amp; Encoder
          </h2>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Dauer (Replay-Buffer)
              <select
                value={draft.replay_buffer_seconds}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    replay_buffer_seconds: Number(e.target.value),
                  })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs text-ink"
              >
                <option value={30}>30 Sekunden</option>
                <option value={60}>1 Minute (Standard)</option>
                <option value={90}>90 Sekunden</option>
                <option value={120}>2 Minuten</option>
                <option value={180}>3 Minuten</option>
              </select>
            </label>

            <label className="block text-xs text-muted">
              Video-Qualität
              <select
                value={draft.video_quality}
                onChange={(e) =>
                  setDraft({ ...draft, video_quality: e.target.value })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs text-ink"
              >
                <option value="Niedrig">Niedrig (6 Mbps)</option>
                <option value="Mittel">Mittel (12 Mbps)</option>
                <option value="Hoch">Hoch (20 Mbps)</option>
                <option value="Ultra">Ultra (30 Mbps)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="block text-xs text-muted">
              Auflösung
              <select
                value={draft.resolution}
                onChange={(e) =>
                  setDraft({ ...draft, resolution: e.target.value })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs text-ink"
              >
                <option value="1080p">1080p</option>
                <option value="1440p">1440p</option>
                <option value="2160p">2160p (4K)</option>
              </select>
            </label>

            <label className="block text-xs text-muted">
              FPS
              <select
                value={draft.fps}
                onChange={(e) =>
                  setDraft({ ...draft, fps: Number(e.target.value) })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs text-ink"
              >
                <option value={30}>30 FPS</option>
                <option value={60}>60 FPS</option>
                <option value={120}>120 FPS</option>
              </select>
            </label>

            <label className="block text-xs text-muted">
              Encoder
              <select
                value={draft.encoder}
                onChange={(e) =>
                  setDraft({ ...draft, encoder: e.target.value })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs text-ink"
              >
                {encoderOptions.map((enc) => (
                  <option key={enc} value={enc}>
                    {enc}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="text-xs text-muted">
            Geschätzte Clip-Größe:{" "}
            <strong className="tabular-nums text-ink">~{estimatedClipMb} MB</strong> je
            Clip
          </p>
        </section>

        {/* Storage & Disk Breakdown */}
        <section className="space-y-3.5 border-t border-rule bg-paper-2 p-5">
          <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-medium text-ink">
            <HardDrive className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span className="min-w-0 break-words">
              Speicherplatz &amp; Speicherort
            </span>
          </h2>

          {diskTotal > 0 && (
            <div className="bg-paper-3 p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                <span className="font-medium tabular-nums text-ink">
                  {formatBytesCompact(diskFree)} frei von{" "}
                  {formatBytesCompact(diskTotal)}
                </span>
                <span className="text-xs tabular-nums text-muted">
                  {diskUsedPct}% verwendet
                </span>
              </div>

              <div className="flex h-[2px] w-full overflow-hidden bg-rule-2">
                <div
                  className="h-full origin-left bg-success transition-transform"
                  style={{ width: `${Math.max(clipsUsed > 0 ? 1 : 0, clipsPct)}%` }}
                />
                <div
                  className="h-full origin-left bg-accent transition-transform"
                  style={{ width: `${otherPct}%` }}
                />
              </div>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <span aria-hidden="true" className="h-2 w-2 bg-success" />
                  Clipmaid: {formatBytesCompact(clipsUsed)}
                </span>
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <span aria-hidden="true" className="h-2 w-2 bg-accent" />
                  Rest des PCs: {formatBytesCompact(otherUsed)}
                </span>
                <span className="tabular-nums">
                  Mögliche Clips: ~{possibleClipsCount}
                </span>
              </div>
            </div>
          )}

          <label className="block text-xs text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Folder className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              Speicherort (Clipping-Ordner)
            </span>
            <input
              type="text"
              value={draft.clips_folder}
              onChange={(e) =>
                setDraft({ ...draft, clips_folder: e.target.value })
              }
              className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs tabular-nums text-ink"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Speicherlimit (GB)
              <input
                type="number"
                min={20}
                max={4000}
                value={draft.max_storage_gb}
                onChange={(e) =>
                  setDraft({ ...draft, max_storage_gb: Number(e.target.value) })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs tabular-nums text-ink"
              />
            </label>

            <label className="block text-xs text-muted">
              Auto-Löschen (Tage)
              <input
                type="number"
                min={1}
                max={365}
                value={draft.auto_delete_days}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    auto_delete_days: Number(e.target.value),
                  })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs tabular-nums text-ink"
              />
            </label>
          </div>
        </section>

        {/* Keyboard Shortcuts */}
        <section className="space-y-3 border-t border-rule bg-paper-2 p-5">
          <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-medium text-ink">
            <Keyboard className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span className="min-w-0 break-words">Tastaturkürzel</span>
          </h2>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block text-xs text-muted">
              Neuen Clip speichern
              <input
                type="text"
                value={draft.hotkey}
                onChange={(e) => setDraft({ ...draft, hotkey: e.target.value })}
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs tabular-nums text-ink"
              />
            </label>

            <label className="block text-xs text-muted">
              Mikrofon stumm/aktiv
              <input
                type="text"
                value={draft.mic_mute_hotkey}
                onChange={(e) =>
                  setDraft({ ...draft, mic_mute_hotkey: e.target.value })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs tabular-nums text-ink"
              />
            </label>

            <label className="block text-xs text-muted">
              Desktop-Erfassung AN/AUS
              <input
                type="text"
                value={draft.desktop_capture_hotkey}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    desktop_capture_hotkey: e.target.value,
                  })
                }
                className="mt-1 w-full border border-muted bg-paper px-3 py-2 text-xs tabular-nums text-ink"
              />
            </label>
          </div>
        </section>

        {/* System Diagnostics */}
        <section className="border-t border-rule bg-paper-2 p-5 lg:col-span-2">
          <h2 className="mb-3 min-w-0 break-words text-sm font-medium text-ink">
            System &amp; Backend-Status
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="bg-paper-3 p-3.5">
              <div className="flex items-center gap-2 text-xs text-muted">
                <Cpu className="h-4 w-4 text-accent" aria-hidden="true" />
                Capture Pipeline
              </div>
              <p className="mt-1 text-xs font-medium text-ink">
                {appInfo?.capture_backend ?? "Lädt…"}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs tabular-nums text-muted">
                <span>v{appInfo?.version ?? "0.1.0"}</span>
                <span className="border-l border-rule pl-3">
                  {appInfo?.platform ?? "windows"}
                </span>
              </div>
            </div>

            <div className="bg-paper-3 p-3.5">
              <div className="flex items-center gap-2 text-xs text-muted">
                <Film className="h-4 w-4 text-accent" aria-hidden="true" />
                FFmpeg &amp; FFprobe
              </div>
              {appInfo ? (
                <div className="mt-1 flex flex-wrap items-center gap-3 text-xs font-medium text-ink">
                  <span>
                    FFmpeg: {appInfo.ffmpeg_available ? "Bereit" : "Fehlt"}
                  </span>
                  <span className="border-l border-rule pl-3">
                    FFprobe: {appInfo.ffprobe_available ? "Bereit" : "Fehlt"}
                  </span>
                </div>
              ) : (
                <p className="mt-1 text-xs font-medium text-ink">Lädt…</p>
              )}
              <p className="mt-1 text-xs tabular-nums text-muted">
                Encoder: {appInfo?.available_encoders.join(", ") ?? "Lädt…"}
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
