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
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/15 text-violet-400">
            <Settings className="h-4.5 w-4.5" />
          </div>
          <div>
            <h1 className="text-lg font-bold leading-tight text-white">
              Einstellungen
            </h1>
            <p className="text-xs text-zinc-400">
              Erfassungsmodus, Monitore, Audiogeräte, Clip-Qualität &amp;
              Tastaturkürzel
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onSave(draft)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_0_16px_rgba(124,58,237,0.4)] transition hover:bg-violet-500"
        >
          <Save className="h-3.5 w-3.5" />
          Speichern
        </button>
      </div>

      <div className="grid max-w-5xl grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Desktop Capture Mode & Monitor Selection */}
        <section className="space-y-4 rounded-2xl border border-white/[0.07] bg-[#13151e] p-4 lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <Monitor className="h-4 w-4 text-violet-400" />
                Desktop-Erfassungsmodus &amp; Monitor-Auswahl
              </h2>
              <p className="mt-1 max-w-2xl text-xs text-zinc-400">
                Wenn der Desktop-Erfassungsmodus <strong>aus</strong> ist, nimmt
                Clipmaid ausschließlich aktive{" "}
                <strong>Vollbildanwendungen &amp; Spiele</strong> auf. Schalte ihn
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
              className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition ${
                draft.desktop_capture_enabled
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                  : "border-white/[0.1] bg-[#0e1017] text-zinc-300 hover:border-white/[0.2]"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  draft.desktop_capture_enabled
                    ? "bg-emerald-400"
                    : "bg-zinc-500"
                }`}
              />
              {draft.desktop_capture_enabled
                ? "Desktop-Erfassung AN"
                : "Nur Vollbildanwendungen"}
            </button>
          </div>

          {/* Monitor visual picker */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-300">
                Aufzunehmender Monitor
              </span>
              <button
                type="button"
                disabled={isRefreshingMonitors}
                onClick={onRefreshMonitors}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0e1017] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:text-white disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isRefreshingMonitors ? "animate-spin" : ""}`}
                />
                Monitore aktualisieren
              </button>
            </div>

            {monitors.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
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
                      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition ${
                        isSelected
                          ? "border-emerald-400/75 bg-emerald-500/10 shadow-[0_0_16px_rgba(16,185,129,0.18)]"
                          : "border-white/[0.08] bg-[#0e1017] hover:border-white/[0.2]"
                      }`}
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-black">
                        {previewUrl ? (
                          <img
                            src={previewUrl}
                            alt={monitor.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-zinc-600">
                            <Monitor className="h-8 w-8" />
                          </div>
                        )}
                        <span className="absolute right-2 bottom-2 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] text-zinc-200">
                          {monitor.width}×{monitor.height}
                        </span>
                      </div>
                      <div className="flex items-center justify-between px-3 py-2 text-xs">
                        <span className="font-semibold text-zinc-100">
                          {monitor.name}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">
                          ({monitor.x}, {monitor.y})
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#0e1017] p-4 text-center text-xs text-zinc-400">
                Monitor-Erkennung wird in der Windows Desktop-App geladen.
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-6 border-t border-white/[0.06] pt-3">
            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-zinc-200">
              <input
                type="checkbox"
                checked={draft.capture_cursor}
                onChange={(e) =>
                  setDraft({ ...draft, capture_cursor: e.target.checked })
                }
                className="h-4 w-4 rounded accent-violet-500"
              />
              <MousePointer className="h-3.5 w-3.5 text-violet-400" />
              Mauscursor in der Aufnahme erfassen
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-zinc-200">
              <input
                type="checkbox"
                checked={draft.record_microphone}
                onChange={(e) =>
                  setDraft({ ...draft, record_microphone: e.target.checked })
                }
                className="h-4 w-4 rounded accent-violet-500"
              />
              <Mic className="h-3.5 w-3.5 text-amber-400" />
              Stimme über das Mikrofon beim Spielen aufnehmen
            </label>
          </div>
        </section>

        {/* Audio Devices */}
        <section className="space-y-3.5 rounded-2xl border border-white/[0.07] bg-[#13151e] p-4">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Volume2 className="h-4 w-4 text-emerald-400" />
              Audio-Geräte
            </h2>
            <button
              type="button"
              onClick={onRefreshAudio}
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#0e1017] px-2 py-1 text-[11px] text-zinc-300 hover:text-white"
            >
              <RefreshCw className="h-3 w-3" />
              Neu laden
            </button>
          </div>

          <label className="block text-xs text-zinc-400">
            Audiogerät (Game / System)
            <select
              value={draft.game_audio_device}
              onChange={(e) =>
                setDraft({ ...draft, game_audio_device: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
            >
              <option value="default">Standardabspielgerät von Windows</option>
              {audioDevices.playback_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                  {dev.is_default ? " (Standard)" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs text-zinc-400">
            Chatgerät (Discord / Voice)
            <select
              value={draft.chat_audio_device}
              onChange={(e) =>
                setDraft({ ...draft, chat_audio_device: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
            >
              <option value="default">
                Standardkommunikationsgerät von Windows
              </option>
              {audioDevices.playback_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs text-zinc-400">
            Mikrofonanschluss
            <select
              value={draft.mic_audio_device}
              onChange={(e) =>
                setDraft({ ...draft, mic_audio_device: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
            >
              <option value="default">Standardmikrofon von Windows</option>
              {audioDevices.capture_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                </option>
              ))}
            </select>
          </label>
        </section>

        {/* Clip Quality & Encoder */}
        <section className="space-y-3.5 rounded-2xl border border-white/[0.07] bg-[#13151e] p-4">
          <h2 className="text-sm font-semibold text-white">
            Clip-Einstellungen &amp; Encoder
          </h2>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-zinc-400">
              Dauer (Replay-Buffer)
              <select
                value={draft.replay_buffer_seconds}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    replay_buffer_seconds: Number(e.target.value),
                  })
                }
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              >
                <option value={30}>30 Sekunden</option>
                <option value={60}>1 Minute (Standard)</option>
                <option value={90}>90 Sekunden</option>
                <option value={120}>2 Minuten</option>
                <option value={180}>3 Minuten</option>
              </select>
            </label>

            <label className="block text-xs text-zinc-400">
              Video-Qualität
              <select
                value={draft.video_quality}
                onChange={(e) =>
                  setDraft({ ...draft, video_quality: e.target.value })
                }
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              >
                <option value="Niedrig">Niedrig (6 Mbps)</option>
                <option value="Mittel">Mittel (12 Mbps)</option>
                <option value="Hoch">Hoch (20 Mbps)</option>
                <option value="Ultra">Ultra (30 Mbps)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="block text-xs text-zinc-400">
              Auflösung
              <select
                value={draft.resolution}
                onChange={(e) =>
                  setDraft({ ...draft, resolution: e.target.value })
                }
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              >
                <option value="1080p">1080p</option>
                <option value="1440p">1440p</option>
                <option value="2160p">2160p (4K)</option>
              </select>
            </label>

            <label className="block text-xs text-zinc-400">
              FPS
              <select
                value={draft.fps}
                onChange={(e) =>
                  setDraft({ ...draft, fps: Number(e.target.value) })
                }
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              >
                <option value={30}>30 FPS</option>
                <option value={60}>60 FPS</option>
                <option value={120}>120 FPS</option>
              </select>
            </label>

            <label className="block text-xs text-zinc-400">
              Encoder
              <select
                value={draft.encoder}
                onChange={(e) =>
                  setDraft({ ...draft, encoder: e.target.value })
                }
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              >
                {encoderOptions.map((enc) => (
                  <option key={enc} value={enc}>
                    {enc}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="text-[11px] text-zinc-400">
            Geschätzte Clip-Größe:{" "}
            <strong className="text-zinc-200">~{estimatedClipMb} MB</strong> je
            Clip
          </p>
        </section>

        {/* Storage & Disk Breakdown */}
        <section className="space-y-3.5 rounded-2xl border border-white/[0.07] bg-[#13151e] p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <HardDrive className="h-4 w-4 text-violet-400" />
            Festplattenspeicher &amp; Speicherort
          </h2>

          {diskTotal > 0 && (
            <div className="rounded-xl border border-white/[0.06] bg-[#0e1017] p-3">
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-100">
                  {formatBytesCompact(diskFree)} frei von{" "}
                  {formatBytesCompact(diskTotal)}
                </span>
                <span className="font-mono text-[11px] text-zinc-400">
                  {diskUsedPct}% verwendet
                </span>
              </div>

              <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full bg-emerald-400"
                  style={{ width: `${Math.max(clipsUsed > 0 ? 1 : 0, clipsPct)}%` }}
                />
                <div
                  className="h-full bg-sky-500"
                  style={{ width: `${otherPct}%` }}
                />
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-emerald-400" />
                  Clipmaid: {formatBytesCompact(clipsUsed)}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-sky-500" />
                  Rest des PCs: {formatBytesCompact(otherUsed)}
                </span>
                <span>Mögliche Clips: ~{possibleClipsCount}</span>
              </div>
            </div>
          )}

          <label className="block text-xs text-zinc-400">
            <span className="inline-flex items-center gap-1">
              <Folder className="h-3 w-3 text-violet-400" />
              Speicherort (Clipping-Ordner)
            </span>
            <input
              type="text"
              value={draft.clips_folder}
              onChange={(e) =>
                setDraft({ ...draft, clips_folder: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-violet-500/50"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-zinc-400">
              Speicherlimit (GB)
              <input
                type="number"
                min={20}
                max={4000}
                value={draft.max_storage_gb}
                onChange={(e) =>
                  setDraft({ ...draft, max_storage_gb: Number(e.target.value) })
                }
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              />
            </label>

            <label className="block text-xs text-zinc-400">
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
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              />
            </label>
          </div>
        </section>

        {/* Keyboard Shortcuts */}
        <section className="space-y-3 rounded-2xl border border-white/[0.07] bg-[#13151e] p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Keyboard className="h-4 w-4 text-violet-400" />
            Tastaturkürzel
          </h2>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block text-xs text-zinc-400">
              Neuen Clip speichern
              <input
                type="text"
                value={draft.hotkey}
                onChange={(e) => setDraft({ ...draft, hotkey: e.target.value })}
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              />
            </label>

            <label className="block text-xs text-zinc-400">
              Mikrofon stumm/aktiv
              <input
                type="text"
                value={draft.mic_mute_hotkey}
                onChange={(e) =>
                  setDraft({ ...draft, mic_mute_hotkey: e.target.value })
                }
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              />
            </label>

            <label className="block text-xs text-zinc-400">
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
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              />
            </label>
          </div>
        </section>

        {/* System Diagnostics */}
        <section className="rounded-2xl border border-white/[0.07] bg-[#13151e] p-4 lg:col-span-2">
          <h2 className="mb-3 text-sm font-semibold text-white">
            System &amp; Backend-Status
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-white/[0.06] bg-[#0e1017] p-3.5">
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <Cpu className="h-4 w-4 text-violet-400" />
                Capture Pipeline
              </div>
              <p className="mt-1 text-xs font-semibold text-zinc-200">
                {appInfo?.capture_backend ?? "Lädt..."}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                v{appInfo?.version ?? "0.1.0"} · {appInfo?.platform ?? "windows"}
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.06] bg-[#0e1017] p-3.5">
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <Film className="h-4 w-4 text-violet-400" />
                FFmpeg &amp; FFprobe
              </div>
              <p className="mt-1 text-xs font-semibold text-zinc-200">
                {appInfo
                  ? `FFmpeg: ${appInfo.ffmpeg_available ? "Bereit" : "Fehlt"} · FFprobe: ${appInfo.ffprobe_available ? "Bereit" : "Fehlt"}`
                  : "Lädt..."}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                Encoder: {appInfo?.available_encoders.join(", ") ?? "Lädt..."}
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
