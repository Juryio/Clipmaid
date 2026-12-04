import {
  CheckCircle2,
  FolderOpen,
  Monitor,
  Smartphone,
  Star,
} from "lucide-react";
import type {
  AspectRatioMode,
  ClipItem,
  ExportResult,
  TrimExportRequest,
} from "../types/clipmaid";

interface EditorInspectorProps {
  clip: ClipItem;
  aspectRatio: AspectRatioMode;
  title: string;
  description: string;
  exportPreset: TrimExportRequest["preset"];
  lastExport: ExportResult | null;
  onChangeAspectRatio: (mode: AspectRatioMode) => void;
  onChangeTitle: (value: string) => void;
  onChangeDescription: (value: string) => void;
  onCommitDetails: () => void;
  onToggleFavorite: () => void;
  onChangeExportPreset: (preset: TrimExportRequest["preset"]) => void;
  onRevealFile: (filePath: string) => void;
}

export function EditorInspector({
  clip,
  aspectRatio,
  title,
  description,
  exportPreset,
  lastExport,
  onChangeAspectRatio,
  onChangeTitle,
  onChangeDescription,
  onCommitDetails,
  onToggleFavorite,
  onChangeExportPreset,
  onRevealFile,
}: EditorInspectorProps) {
  return (
    <aside className="flex w-[270px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-white/[0.06] bg-[#11131b] p-4">
      {/* LEINWANDGRÖSSE */}
      <div>
        <h2 className="mb-2 text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
          Leinwandgröße
        </h2>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onChangeAspectRatio("original")}
            className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition ${
              aspectRatio === "original"
                ? "border-emerald-400/70 bg-emerald-500/10 text-white"
                : "border-white/[0.07] bg-[#161923] text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Monitor className="h-5 w-5" />
            Original
          </button>

          <button
            type="button"
            onClick={() => onChangeAspectRatio("9:16")}
            className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition ${
              aspectRatio === "9:16"
                ? "border-emerald-400/70 bg-emerald-500/10 text-white"
                : "border-white/[0.07] bg-[#161923] text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Smartphone className="h-5 w-5" />
            9:16
          </button>
        </div>
      </div>

      {/* CLIP-DETAILS */}
      <div className="space-y-3 border-t border-white/[0.06] pt-3">
        <h2 className="text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
          Clip-Details
        </h2>

        <label className="block text-[11px] text-zinc-400">
          Titel
          <input
            type="text"
            value={title}
            onChange={(e) => onChangeTitle(e.target.value)}
            onBlur={onCommitDetails}
            className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-violet-500/60"
          />
        </label>

        <div className="flex items-center justify-between">
          <span className="text-[11px] text-zinc-400">Favorit / Tag</span>
          <button
            type="button"
            onClick={onToggleFavorite}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition ${
              clip.isFavorite
                ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                : "border-white/[0.08] bg-[#0e1017] text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Star
              className={`h-3.5 w-3.5 ${clip.isFavorite ? "fill-amber-400" : ""}`}
            />
            {clip.isFavorite ? "Favorit" : "Markieren"}
          </button>
        </div>

        <label className="block text-[11px] text-zinc-400">
          Beschreibung
          <textarea
            rows={3}
            value={description}
            onChange={(e) => onChangeDescription(e.target.value)}
            onBlur={onCommitDetails}
            placeholder="Beschreibung hier eingeben"
            className="mt-1 w-full resize-none rounded-lg border border-white/[0.08] bg-[#0e1017] px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-violet-500/60"
          />
        </label>
      </div>

      {/* EXPORT PRESET */}
      <div className="space-y-2.5 border-t border-white/[0.06] pt-3">
        <h2 className="text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
          Export-Ziel
        </h2>
        <select
          value={exportPreset}
          onChange={(e) =>
            onChangeExportPreset(e.target.value as TrimExportRequest["preset"])
          }
          className="w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-2.5 py-1.5 text-xs text-zinc-200 outline-none focus:border-violet-500/60"
        >
          <option value="discord_10mb">Discord (10 MB)</option>
          <option value="discord_25mb">Discord Nitro (25 MB)</option>
          <option value="lossless">Original Lossless (Stream Copy)</option>
        </select>

        {lastExport && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-100">
            <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Export fertig (
              {(lastExport.size_bytes / (1024 * 1024)).toFixed(2)} MB)
            </div>
            <p className="mt-1 truncate text-zinc-300">
              {lastExport.file_name}
            </p>
            <button
              type="button"
              onClick={() => onRevealFile(lastExport.output_path)}
              className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300 hover:underline"
            >
              <FolderOpen className="h-3 w-3" />
              Im Explorer öffnen
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
