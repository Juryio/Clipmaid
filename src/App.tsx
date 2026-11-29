import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Clapperboard, Cpu, Film, FolderOpen, Settings, Sparkles } from "lucide-react";

interface AppInfo {
  name: string;
  version: string;
  platform: string;
  capture_backend: string;
  ffmpeg_available: boolean;
}

export default function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    invoke<AppInfo>("get_app_info")
      .then(setInfo)
      .catch(() => {
        // Fallback when previewed outside the Tauri runtime (e.g. vite dev in browser)
        setInfo({
          name: "Clipmaid",
          version: "0.1.0",
          platform: "browser-preview",
          capture_backend: "Windows Graphics Capture / DXGI",
          ffmpeg_available: false,
        });
      });
  }, []);

  return (
    <div className="flex h-full bg-zinc-950 text-zinc-100">
      <aside className="flex w-60 flex-col border-r border-zinc-800/80 bg-zinc-900/60 p-4">
        <div className="flex items-center gap-2.5 px-2 py-1.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-600 text-white shadow-sm shadow-violet-600/40">
            <Clapperboard className="h-4 w-4" />
          </div>
          <div>
            <p className="text-sm font-semibold tracking-tight">Clipmaid</p>
            <p className="text-xs text-zinc-400">Game Clipper</p>
          </div>
        </div>

        <nav className="mt-6 flex flex-1 flex-col gap-1 text-sm">
          <button
            type="button"
            className="flex items-center gap-2.5 rounded-lg bg-zinc-800/90 px-3 py-2 font-medium text-white"
          >
            <Film className="h-4 w-4 text-violet-400" />
            Clips
          </button>
          <button
            type="button"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-zinc-400 transition hover:bg-zinc-800/50 hover:text-zinc-200"
          >
            <FolderOpen className="h-4 w-4" />
            Library
          </button>
          <button
            type="button"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-zinc-400 transition hover:bg-zinc-800/50 hover:text-zinc-200"
          >
            <Settings className="h-4 w-4" />
            Settings
          </button>
        </nav>

        <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-xs text-zinc-400">
          <div className="flex items-center justify-between">
            <span>Status</span>
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Ready
            </span>
          </div>
          <p className="mt-1 truncate text-zinc-500">
            v{info?.version ?? "0.1.0"} · {info?.platform ?? "loading"}
          </p>
        </div>
      </aside>

      <main className="flex flex-1 flex-col items-center justify-center p-8">
        <div className="w-full max-w-xl rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-8 shadow-xl">
          <div className="inline-flex items-center gap-2 rounded-full border border-violet-500/30 bg-violet-500/10 px-3 py-1 text-xs font-medium text-violet-300">
            <Sparkles className="h-3.5 w-3.5" />
            Clipmaid Workspace Initialized
          </div>

          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-white">
            Ready to build Clipmaid
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-zinc-400">
            Desktop game clipping app powered by Tauri v2, Rust, and React. Configure your
            Windows capture pipeline, replay buffer, and FFmpeg clip exporter from here.
          </p>

          <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
                <Cpu className="h-4 w-4 text-violet-400" />
                Capture Pipeline
              </div>
              <p className="mt-1.5 text-sm font-medium text-zinc-200">
                {info?.capture_backend ?? "Loading..."}
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
                <Film className="h-4 w-4 text-violet-400" />
                FFmpeg Sidecar / CLI
              </div>
              <p className="mt-1.5 text-sm font-medium text-zinc-200">
                {info ? (info.ffmpeg_available ? "Detected on PATH" : "Not bundled yet") : "Loading..."}
              </p>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
