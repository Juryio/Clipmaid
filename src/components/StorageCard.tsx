import { useRef, useState } from "react";
import { Folder, FolderOpen, Trash2 } from "lucide-react";
import { formatBytesCompact, formatGbGerman } from "../utils/format";
import type { ClipmaidSettings, StorageStats } from "../types/clipmaid";

interface StorageCardProps {
  settings: ClipmaidSettings;
  usedGb: number;
  storageStats: StorageStats | null;
  isCleaning?: boolean;
  onOpenFolder: () => void;
  onCleanup: () => void | Promise<void>;
}

export function StorageCard({
  settings,
  usedGb,
  storageStats,
  isCleaning = false,
  onOpenFolder,
  onCleanup,
}: StorageCardProps) {
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [isCleaningLocal, setIsCleaningLocal] = useState(false);
  const cleaningRef = useRef(false);

  const cleaning = isCleaning || isCleaningLocal;

  const handleConfirmCleanup = async () => {
    if (cleaningRef.current || isCleaning) return;
    cleaningRef.current = true;
    setIsCleaningLocal(true);
    setConfirmCleanup(false);
    try {
      await onCleanup();
    } finally {
      cleaningRef.current = false;
      setIsCleaningLocal(false);
    }
  };

  const maxGb = Math.max(1, settings.max_storage_gb);
  const freeGb = Math.max(0, maxGb - usedGb);
  const usedPercent = Math.min(100, Math.round((usedGb / maxGb) * 100));
  const folderDisplay = settings.clips_folder || "Noch nicht konfiguriert";
  const diskFreeText =
    storageStats && storageStats.disk_free_bytes > 0
      ? `Laufwerk: ${formatBytesCompact(storageStats.disk_free_bytes)} frei`
      : null;

  return (
    <section className="flex flex-col justify-between rounded-2xl border border-rule bg-paper-2 p-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-paper-3 text-accent">
            <Folder className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-medium leading-tight text-ink">
              Clipping-Ordner
            </h2>
            <p
              className="mt-0.5 truncate text-xs text-muted tabular-nums"
              title={folderDisplay}
            >
              {folderDisplay}
            </p>
          </div>
        </div>

        <span className="shrink-0 rounded-xl bg-paper-3 px-2 py-0.5 text-xs font-medium text-ink-2 tabular-nums">
          {usedPercent}% belegt
        </span>
      </div>

      {/* Progress bar */}
      <div className="my-3.5">
        <div className="mb-1.5 flex items-center justify-between text-xs tabular-nums">
          <span className="font-medium text-ink">
            {formatGbGerman(usedGb)} GB{" "}
            <span className="text-muted">/ {Math.round(maxGb)} GB</span>
          </span>
          <span className="font-medium text-success">
            {diskFreeText ?? `${formatGbGerman(freeGb)} GB frei`}
          </span>
        </div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-rule-2">
          <div
            className="h-full w-full origin-left rounded-full bg-accent transition-transform duration-300"
            style={{ transform: `scaleX(${usedPercent / 100})` }}
          />
        </div>
      </div>

      {/* Policy & Format hairline split */}
      <div className="grid grid-cols-2 border-t border-rule pt-3 text-xs">
        <div className="flex items-center justify-between bg-transparent pr-3">
          <span className="text-muted">Auto-Löschen</span>
          <span className="font-medium text-ink tabular-nums">
            &gt; {settings.auto_delete_days} Tage
          </span>
        </div>

        <div className="flex items-center justify-between border-l border-rule bg-transparent pl-3">
          <span className="text-muted">Format</span>
          <span className="truncate font-medium text-ink tabular-nums">
            MP4 / {settings.encoder}
          </span>
        </div>
      </div>

      {/* Actions */}
      {confirmCleanup ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={cleaning}
            onClick={() => void handleConfirmCleanup()}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl bg-error px-2.5 text-xs font-medium text-accent-ink transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            {cleaning ? "Bereinigt…" : "Wirklich bereinigen?"}
          </button>

          <button
            type="button"
            disabled={cleaning}
            onClick={() => setConfirmCleanup(false)}
            className="inline-flex h-8 items-center justify-center rounded-xl border border-rule-2 bg-paper px-2.5 text-xs font-medium text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            Abbrechen
          </button>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onOpenFolder}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs font-medium text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
          >
            <FolderOpen className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Ordner öffnen
          </button>

          <button
            type="button"
            disabled={cleaning}
            onClick={() => setConfirmCleanup(true)}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs font-medium text-ink-2 transition-colors hover:border-error hover:text-error disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            {cleaning ? "Bereinigt…" : "Bereinigen"}
          </button>
        </div>
      )}
    </section>
  );
}
