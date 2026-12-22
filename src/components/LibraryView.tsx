import { useEffect, useMemo, useState } from "react";
import {
  Camera,
  Film,
  FolderOpen,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { ClipItem, ScreenshotItem } from "../types/clipmaid";
import { formatRelativeTime } from "../utils/format";
import { ClipCard } from "./ClipCard";

interface LibraryViewProps {
  clips: ClipItem[];
  screenshots: ScreenshotItem[];
  selectedClipId: string | null;
  isLoading?: boolean;
  onSelectClip: (clip: ClipItem) => void;
  onOpenEditor: (clip: ClipItem) => void;
  onToggleFavorite: (clipId: string) => void;
  onShare: (clip: ClipItem) => void;
  onDelete: (clipId: string) => void;
  onRevealFile: (clip: ClipItem) => void;
  onDeleteScreenshot: (screenshot: ScreenshotItem) => void;
  onRevealScreenshot: (screenshot: ScreenshotItem) => void;
  onTriggerImport: () => void;
}

export function LibraryView({
  clips,
  screenshots,
  selectedClipId,
  isLoading = false,
  onSelectClip,
  onOpenEditor,
  onToggleFavorite,
  onShare,
  onDelete,
  onRevealFile,
  onDeleteScreenshot,
  onRevealScreenshot,
  onTriggerImport,
}: LibraryViewProps) {
  const [section, setSection] = useState<"clips" | "screenshots">("clips");
  const [selectedGame, setSelectedGame] = useState<string>("Alle");
  const [selectedShotGame, setSelectedShotGame] = useState<string>("Alle");
  const [sortBy, setSortBy] = useState<"recent" | "size" | "duration">("recent");
  const [lightboxShot, setLightboxShot] = useState<ScreenshotItem | null>(null);

  const gameCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const clip of clips) {
      map.set(clip.game, (map.get(clip.game) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [clips]);

  const shotGameCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const shot of screenshots) {
      map.set(shot.game, (map.get(shot.game) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [screenshots]);

  useEffect(() => {
    if (
      selectedGame !== "Alle" &&
      !gameCounts.some(([game]) => game === selectedGame)
    ) {
      setSelectedGame("Alle");
    }
  }, [gameCounts, selectedGame]);

  useEffect(() => {
    if (
      selectedShotGame !== "Alle" &&
      !shotGameCounts.some(([game]) => game === selectedShotGame)
    ) {
      setSelectedShotGame("Alle");
    }
  }, [shotGameCounts, selectedShotGame]);

  useEffect(() => {
    if (!lightboxShot) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxShot(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxShot]);

  const sortedClips = useMemo(() => {
    const filtered =
      selectedGame === "Alle"
        ? clips
        : clips.filter((c) => c.game === selectedGame);

    return [...filtered].sort((a, b) => {
      if (sortBy === "size") return b.sizeMb - a.sizeMb;
      if (sortBy === "duration") return b.durationSec - a.durationSec;
      return b.createdAtMs - a.createdAtMs;
    });
  }, [clips, selectedGame, sortBy]);

  const filteredScreenshots = useMemo(() => {
    const filtered =
      selectedShotGame === "Alle"
        ? screenshots
        : screenshots.filter((s) => s.game === selectedShotGame);
    return [...filtered].sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [screenshots, selectedShotGame]);

  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-accent">
            {section === "clips" ? (
              <Film className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Camera className="h-4 w-4" aria-hidden="true" />
            )}
          </div>
          <div>
            <h1 className="display-head text-xl text-ink">Clip-Bibliothek</h1>
            <p className="text-xs text-muted tabular-nums">
              {section === "clips"
                ? `${sortedClips.length} Clips verfügbar`
                : `${filteredScreenshots.length} Screenshots verfügbar`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {section === "clips" && (
            <select
              value={sortBy}
              aria-label="Clips sortieren"
              onChange={(e) =>
                setSortBy(e.target.value as "recent" | "size" | "duration")
              }
              className="h-8 rounded-xl border border-rule-2 bg-paper px-3 text-xs text-ink transition-colors hover:bg-paper-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <option value="recent">Sortieren: Neueste</option>
              <option value="size">Sortieren: Dateigröße</option>
              <option value="duration">Sortieren: Länge</option>
            </select>
          )}

          <button
            type="button"
            onClick={onTriggerImport}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Importieren
          </button>
        </div>
      </div>

      {/* Primary section tabs: Clips vs Screenshots */}
      <div className="flex flex-wrap items-center gap-2 border-b border-rule pb-3">
        <button
          type="button"
          onClick={() => setSection("clips")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition-colors ${
            section === "clips"
              ? "bg-accent text-accent-ink"
              : "border border-rule-2 bg-paper text-muted hover:bg-paper-2 hover:text-ink"
          }`}
        >
          <Film className="h-3.5 w-3.5" aria-hidden="true" />
          Clips
          <span className="tabular-nums opacity-80">({clips.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSection("screenshots")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition-colors ${
            section === "screenshots"
              ? "bg-accent text-accent-ink"
              : "border border-rule-2 bg-paper text-muted hover:bg-paper-2 hover:text-ink"
          }`}
        >
          <Camera className="h-3.5 w-3.5" aria-hidden="true" />
          Screenshots
          <span className="tabular-nums opacity-80">({screenshots.length})</span>
        </button>
      </div>

      {section === "clips" ? (
        <>
          {/* Clip game subcategory chips */}
          {clips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedGame("Alle")}
                className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                  selectedGame === "Alle"
                    ? "bg-ink text-paper"
                    : "border border-rule-2 bg-paper text-muted hover:bg-paper-2 hover:text-ink"
                }`}
              >
                Alle Clips ({clips.length})
              </button>
              {gameCounts.map(([game, count]) => (
                <button
                  key={game}
                  type="button"
                  onClick={() => setSelectedGame(game)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                    selectedGame === game
                      ? "bg-ink text-paper"
                      : "border border-rule-2 bg-paper text-muted hover:bg-paper-2 hover:text-ink"
                  }`}
                >
                  {game} ({count})
                </button>
              ))}
            </div>
          )}

          {isLoading && clips.length === 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(3,minmax(0,1fr))]">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  aria-hidden="true"
                  className="flex flex-col overflow-hidden rounded-2xl border border-rule bg-paper-2 animate-pulse"
                >
                  <div className="aspect-video w-full bg-frame" />
                  <div className="flex flex-col gap-2 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="h-3 w-20 bg-paper-3" />
                      <div className="h-3 w-12 bg-paper-3" />
                    </div>
                    <div className="h-4 w-3/4 bg-paper-3" />
                    <div className="h-3 w-1/2 bg-paper-3" />
                  </div>
                </div>
              ))}
            </div>
          ) : sortedClips.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(3,minmax(0,1fr))]">
              {sortedClips.map((clip, idx) => (
                <ClipCard
                  key={clip.id}
                  clip={clip}
                  isSelected={clip.id === selectedClipId}
                  priority={idx < 3}
                  onSelect={onSelectClip}
                  onOpenEditor={onOpenEditor}
                  onToggleFavorite={onToggleFavorite}
                  onShare={onShare}
                  onDelete={onDelete}
                  onRevealFile={onRevealFile}
                />
              ))}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-rule-2 bg-paper-2 p-10 text-center">
              <Film className="mb-3 h-8 w-8 text-muted" aria-hidden="true" />
              <p className="text-sm font-medium text-ink">
                Deine Bibliothek ist noch leer
              </p>
              <p className="mt-1 max-w-sm text-xs text-muted">
                Sobald du Clips aufnimmst oder lokale Videos importierst,
                erscheinen sie hier.
              </p>
              <button
                type="button"
                onClick={onTriggerImport}
                className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-xs font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                Erstes Video importieren
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          {/* Screenshot game subcategory chips */}
          {screenshots.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedShotGame("Alle")}
                className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                  selectedShotGame === "Alle"
                    ? "bg-ink text-paper"
                    : "border border-rule-2 bg-paper text-muted hover:bg-paper-2 hover:text-ink"
                }`}
              >
                Alle Screenshots ({screenshots.length})
              </button>
              {shotGameCounts.map(([game, count]) => (
                <button
                  key={game}
                  type="button"
                  onClick={() => setSelectedShotGame(game)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                    selectedShotGame === game
                      ? "bg-ink text-paper"
                      : "border border-rule-2 bg-paper text-muted hover:bg-paper-2 hover:text-ink"
                  }`}
                >
                  Screenshots {game} ({count})
                </button>
              ))}
            </div>
          )}

          {filteredScreenshots.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(3,minmax(0,1fr))]">
              {filteredScreenshots.map((shot) => (
                <div
                  key={shot.id}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-rule bg-paper-2 transition-colors hover:border-rule-2"
                >
                  <button
                    type="button"
                    onClick={() => setLightboxShot(shot)}
                    className="relative aspect-video w-full overflow-hidden bg-frame text-left"
                  >
                    {shot.imageUrl ? (
                      <img
                        src={shot.imageUrl}
                        alt={shot.fileName}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-muted">
                        <Camera className="h-6 w-6" aria-hidden="true" />
                      </div>
                    )}
                    <span className="absolute left-2.5 top-2.5 rounded-lg bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
                      {shot.game}
                    </span>
                  </button>

                  <div className="flex items-center justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <p
                        className="truncate text-xs font-medium text-ink"
                        title={shot.fileName}
                      >
                        {shot.fileName}
                      </p>
                      <p className="text-[11px] text-muted tabular-nums">
                        {formatRelativeTime(shot.createdAtMs)} ·{" "}
                        {shot.sizeKb >= 1024
                          ? `${(shot.sizeKb / 1024).toFixed(1)} MB`
                          : `${shot.sizeKb} KB`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onRevealScreenshot(shot)}
                        title="Im Ordner anzeigen"
                        aria-label="Im Ordner anzeigen"
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-rule bg-paper text-muted transition-colors hover:bg-paper-3 hover:text-ink"
                      >
                        <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteScreenshot(shot)}
                        title="Screenshot löschen"
                        aria-label="Screenshot löschen"
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-rule bg-paper text-muted transition-colors hover:bg-paper-3 hover:text-ink"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-rule-2 bg-paper-2 p-10 text-center">
              <Camera className="mb-3 h-8 w-8 text-muted" aria-hidden="true" />
              <p className="text-sm font-medium text-ink">
                Noch keine Screenshots vorhanden
              </p>
              <p className="mt-1 max-w-sm text-xs text-muted">
                Sobald du einen 4K-Screenshot erstellst, wird er automatisch nach
                Spiel sortiert hier angezeigt.
              </p>
            </div>
          )}
        </>
      )}

      {/* Lightbox modal */}
      {lightboxShot && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxShot.fileName}
          onClick={() => setLightboxShot(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[90vh] max-w-[90vw] flex-col overflow-hidden rounded-2xl border border-rule-2 bg-paper shadow-2xl"
          >
            <div className="flex items-center justify-between gap-4 border-b border-rule px-4 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink">
                  {lightboxShot.fileName}
                </p>
                <p className="text-xs text-muted">
                  {lightboxShot.game} ·{" "}
                  {formatRelativeTime(lightboxShot.createdAtMs)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onRevealScreenshot(lightboxShot)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper-2 px-3 text-xs text-ink hover:bg-paper-3"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  Ordner
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxShot(null)}
                  aria-label="Schließen"
                  className="flex h-8 w-8 items-center justify-center rounded-xl border border-rule-2 bg-paper-2 text-ink hover:bg-paper-3"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            {lightboxShot.imageUrl && (
              <img
                src={lightboxShot.imageUrl}
                alt={lightboxShot.fileName}
                className="max-h-[78vh] w-auto object-contain bg-black"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
