import { Folder, FolderOpen, Trash2 } from "lucide-react";
import { formatBytesCompact, formatGbGerman } from "../utils/format";
import type { ClipmaidSettings, StorageStats } from "../types/clipmaid";

interface StorageCardProps {
  settings: ClipmaidSettings;
  usedGb: number;
  storageStats: StorageStats | null;
  onOpenFolder: () => void;
  onCleanup: () => void;
}

export function StorageCard({
  settings,
  usedGb,
  storageStats,
  onOpenFolder,
  onCleanup,
}: StorageCardProps) {
  const maxGb = Math.max(1, settings.max_storage_gb);
  const freeGb = Math.max(0, maxGb - usedGb);
  const usedPercent = Math.min(100, Math.round((usedGb / maxGb) * 100));
  const folderDisplay = settings.clips_folder || "Noch nicht konfiguriert";
  const diskFreeText =
    storageStats && storageStats.disk_free_bytes > 0
      ? `Laufwerk: ${formatBytesCompact(storageStats.disk_free_bytes)} frei`
      : null;

  return (
    <section className="flex flex-col justify-between rounded-2xl border border-white/[0.07] bg-[#13151e] p-4 shadow-lg">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-violet-500/20 bg-violet-500/10 text-violet-400">
            <Folder className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold leading-tight text-white">
              Clipping-Ordner
            </h2>
            <p
              className="mt-0.5 truncate font-mono text-[11px] text-zinc-400"
              title={folderDisplay}
            >
              {folderDisplay}
            </p>
          </div>
        </div>

        <span className="shrink-0 rounded-md border border-violet-500/25 bg-violet-500/12 px-2 py-0.5 text-[11px] font-semibold text-violet-300">
          {usedPercent}% belegt
        </span>
      </div>

      {/* Progress bar */}
      <div className="my-3.5">
        <div className="mb-1.5 flex items-center justify-between font-mono text-[11px]">
          <span className="font-medium text-zinc-200">
            {formatGbGerman(usedGb)} GB{" "}
            <span className="text-zinc-500">/ {Math.round(maxGb)} GB</span>
          </span>
          <span className="font-medium text-emerald-400">
            {diskFreeText ?? `${formatGbGerman(freeGb)} GB frei`}
          </span>
        </div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
          <div
            className="h-full rounded-full bg-gradient-to-r from-violet-600 to-indigo-400 transition-all duration-500"
            style={{ width: `${usedPercent}%` }}
          />
        </div>
      </div>

      {/* Policy & Format info boxes */}
      <div className="grid grid-cols-2 gap-2">
        <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#181b25] px-2.5 py-2 text-[11px]">
          <span className="leading-tight text-zinc-400">
            Auto-
            <br />
            Löschen:
          </span>
          <span className="text-right font-mono font-semibold leading-tight text-zinc-200">
            &gt; {settings.auto_delete_days}
            <br />
            Tage
          </span>
        </div>

        <div className="flex items-center justify-center rounded-lg border border-white/[0.06] bg-[#181b25] px-2.5 py-2 text-[11px]">
          <span className="mr-1 text-zinc-400">Format:</span>
          <span className="truncate font-mono font-semibold text-zinc-100">
            MP4 · {settings.encoder}
          </span>
        </div>
      </div>

      {/* Actions */}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onOpenFolder}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-1.5 text-xs font-medium text-violet-200 transition hover:bg-violet-500/20 hover:text-white"
        >
          <FolderOpen className="h-3.5 w-3.5 text-violet-400" />
          Ordner öffnen
        </button>

        <button
          type="button"
          onClick={onCleanup}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.07] bg-transparent px-3 py-1.5 text-xs font-medium text-zinc-400 transition hover:border-white/[0.15] hover:bg-white/[0.04] hover:text-zinc-200"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Bereinigen
        </button>
      </div>
    </section>
  );
}
