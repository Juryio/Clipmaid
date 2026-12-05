import {
  CheckCircle2,
  Download,
  FolderOpen,
  Monitor,
  Smartphone,
} from "lucide-react";
import { formatTimecode } from "../utils/format";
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
  trimDurationSec: number;
  isExporting: boolean;
  canExport: boolean;
  lastExport: ExportResult | null;
  onChangeAspectRatio: (mode: AspectRatioMode) => void;
  onChangeTitle: (value: string) => void;
  onChangeDescription: (value: string) => void;
  onCommitDetails: () => void;
  onChangeExportPreset: (preset: TrimExportRequest["preset"]) => void;
  onExport: () => void;
  onRevealFile: (filePath: string) => void;
}

const EXPORT_PRESETS: {
  id: TrimExportRequest["preset"];
  label: string;
  hint: string;
}[] = [
  { id: "discord_10mb", label: "Discord 10 MB", hint: "Komprimiert" },
  { id: "discord_25mb", label: "Discord 25 MB", hint: "Nitro" },
  { id: "lossless", label: "Lossless", hint: "Originalqualität" },
];

export function EditorInspector({
  clip,
  aspectRatio,
  title,
  description,
  exportPreset,
  trimDurationSec,
  isExporting,
  canExport,
  lastExport,
  onChangeAspectRatio,
  onChangeTitle,
  onChangeDescription,
  onCommitDetails,
  onChangeExportPreset,
  onExport,
  onRevealFile,
}: EditorInspectorProps) {
  const createdFormatted = new Date(clip.createdAtMs).toLocaleString("de-DE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const audioCount = clip.audioTracks ?? 0;

  return (
    <aside className="flex w-[280px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-rule bg-paper-2 p-4">
      {/* Format & Export */}
      <section className="space-y-3">
        <h2 className="text-xs font-medium text-muted">Format &amp; Export</h2>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onChangeAspectRatio("original")}
            className={`flex flex-col items-center gap-1 rounded-none border p-2.5 text-xs font-medium transition-colors ${
              aspectRatio === "original"
                ? "border-accent bg-accent-soft text-ink"
                : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
            }`}
          >
            <Monitor className="h-4 w-4" aria-hidden="true" />
            Original
          </button>

          <button
            type="button"
            onClick={() => onChangeAspectRatio("9:16")}
            className={`flex flex-col items-center gap-1 rounded-none border p-2.5 text-xs font-medium transition-colors ${
              aspectRatio === "9:16"
                ? "border-accent bg-accent-soft text-ink"
                : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
            }`}
          >
            <Smartphone className="h-4 w-4" aria-hidden="true" />
            9:16 Vertikal
          </button>
        </div>

        <div className="space-y-1.5" role="radiogroup" aria-label="Export-Ziel">
          {EXPORT_PRESETS.map((preset) => {
            const active = exportPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChangeExportPreset(preset.id)}
                className={`flex w-full items-center justify-between rounded-none border px-3 py-2 text-left text-xs transition-colors ${
                  active
                    ? "border-accent bg-accent-soft text-ink"
                    : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
                }`}
              >
                <span className="font-medium">{preset.label}</span>
                <span className="text-muted">{preset.hint}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between border border-rule bg-paper px-3 py-2 text-xs text-muted tabular-nums">
          <span>
            Schnitt:{" "}
            <strong className="font-medium text-ink">
              {formatTimecode(trimDurationSec)}
            </strong>
          </span>
          <span className="border-l border-rule pl-2 text-ink-2">
            {aspectRatio === "9:16" ? "9:16 Vertikal" : "Original"}
          </span>
        </div>

        <button
          type="button"
          disabled={!canExport || isExporting}
          onClick={onExport}
          className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-none bg-accent px-4 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          {isExporting ? "Exportiert..." : "Clip exportieren"}
        </button>

        {lastExport && (
          <div className="border-l-2 border-success bg-success-soft p-3 text-xs text-ink">
            <div className="flex items-center gap-1.5 font-medium text-success tabular-nums">
              <CheckCircle2
                className="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
              Export fertig (
              {(lastExport.size_bytes / (1024 * 1024)).toFixed(2)} MB)
            </div>
            <p className="mt-1 truncate text-ink-2">{lastExport.file_name}</p>
            <button
              type="button"
              onClick={() => onRevealFile(lastExport.output_path)}
              className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-success hover:underline"
            >
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Im Explorer öffnen
            </button>
          </div>
        )}
      </section>

      {/* Clip-Details */}
      <section className="space-y-3 border-t border-rule pt-3">
        <h2 className="text-xs font-medium text-muted">Clip-Details</h2>

        <label className="block text-xs text-muted">
          Titel
          <input
            type="text"
            value={title}
            onChange={(e) => onChangeTitle(e.target.value)}
            onBlur={onCommitDetails}
            className="mt-1 w-full rounded-none border border-muted bg-paper px-2.5 py-1.5 text-xs text-ink placeholder:text-muted"
          />
        </label>

        <label className="block text-xs text-muted">
          Beschreibung
          <textarea
            rows={2}
            value={description}
            onChange={(e) => onChangeDescription(e.target.value)}
            onBlur={onCommitDetails}
            placeholder="Beschreibung hier eingeben"
            className="mt-1 w-full resize-none rounded-none border border-muted bg-paper px-2.5 py-1.5 text-xs text-ink placeholder:text-muted"
          />
        </label>
      </section>

      {/* Datei-Info */}
      <section className="space-y-2 border-t border-rule pt-3">
        <h2 className="text-xs font-medium text-muted">Datei-Info</h2>

        <div className="space-y-1.5 bg-paper p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Erstellt</span>
            <span className="text-ink tabular-nums">{createdFormatted}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Qualität</span>
            <span className="text-ink tabular-nums">
              {clip.resolution}, {clip.fps} FPS
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Größe</span>
            <span className="text-ink tabular-nums">{clip.sizeMb} MB</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Tonspuren</span>
            <span className="text-ink tabular-nums">
              {audioCount > 0 ? `${audioCount} aktiv` : "Keine"}
            </span>
          </div>
        </div>

        {clip.filePath && (
          <button
            type="button"
            onClick={() => onRevealFile(clip.filePath!)}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-none border border-rule-2 bg-paper px-3 text-xs font-medium text-ink transition-colors hover:bg-paper-3"
          >
            <FolderOpen className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Quelldatei im Explorer
          </button>
        )}
      </section>
    </aside>
  );
}
