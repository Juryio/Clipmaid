import { useEffect, useMemo, useState } from "react";
import { Cpu, Film, Folder, Save, Settings } from "lucide-react";
import type { AppInfo, ClipmaidSettings } from "../types/clipmaid";

interface SettingsViewProps {
  settings: ClipmaidSettings;
  appInfo: AppInfo | null;
  onSave: (next: ClipmaidSettings) => void;
}

export function SettingsView({ settings, appInfo, onSave }: SettingsViewProps) {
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

  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5">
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
              Aufnahme-Pipeline, Replay-Buffer und Speicherverwaltung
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

      <div className="grid max-w-4xl grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Video & Encoder */}
        <section className="space-y-3.5 rounded-2xl border border-white/[0.07] bg-[#13151e] p-4">
          <h2 className="text-sm font-semibold text-white">
            Video &amp; Hardware-Encoder
          </h2>

          <label className="block text-xs text-zinc-400">
            Auflösung
            <select
              value={draft.resolution}
              onChange={(e) =>
                setDraft({ ...draft, resolution: e.target.value })
              }
              className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
            >
              <option value="1080p">1080p (Full HD)</option>
              <option value="1440p">1440p (QHD)</option>
              <option value="2160p">2160p (4K)</option>
            </select>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-zinc-400">
              Bildrate (FPS)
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
              Format
              <select
                value={draft.format}
                onChange={(e) => setDraft({ ...draft, format: e.target.value })}
                className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
              >
                <option value="MP4 (AV1)">MP4 (AV1)</option>
                <option value="MP4 (H.265)">MP4 (H.265)</option>
                <option value="MP4 (H.264)">MP4 (H.264)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-zinc-400">
              GPU Encoder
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

            <label className="block text-xs text-zinc-400">
              Replay-Buffer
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
                <option value={60}>60 Sekunden</option>
                <option value={90}>90 Sekunden</option>
                <option value={120}>120 Sekunden</option>
              </select>
            </label>
          </div>
        </section>

        {/* Storage & Hotkeys */}
        <section className="space-y-3.5 rounded-2xl border border-white/[0.07] bg-[#13151e] p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Folder className="h-4 w-4 text-violet-400" />
            Speicher &amp; Hotkeys
          </h2>

          <label className="block text-xs text-zinc-400">
            Clipping-Ordner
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
                max={2000}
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

          <label className="block text-xs text-zinc-400">
            Clip-Hotkey
            <input
              type="text"
              value={draft.hotkey}
              onChange={(e) => setDraft({ ...draft, hotkey: e.target.value })}
              className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-violet-500/50"
            />
          </label>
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
