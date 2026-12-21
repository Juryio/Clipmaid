import { useMemo, useState } from "react";
import { Film, Upload } from "lucide-react";
import type { ClipItem } from "../types/clipmaid";
import { ClipCard } from "./ClipCard";

interface LibraryViewProps {
  clips: ClipItem[];
  selectedClipId: string | null;
  isLoading?: boolean;
  onSelectClip: (clip: ClipItem) => void;
  onOpenEditor: (clip: ClipItem) => void;
  onToggleFavorite: (clipId: string) => void;
  onShare: (clip: ClipItem) => void;
  onDelete: (clipId: string) => void;
  onRevealFile: (clip: ClipItem) => void;
  onTriggerImport: () => void;
}

export function LibraryView({
  clips,
  selectedClipId,
  isLoading = false,
  onSelectClip,
  onOpenEditor,
  onToggleFavorite,
  onShare,
  onDelete,
  onRevealFile,
  onTriggerImport,
}: LibraryViewProps) {
  const [selectedGame, setSelectedGame] = useState<string>("Alle");
  const [sortBy, setSortBy] = useState<"recent" | "size" | "duration">("recent");

  const games = useMemo(() => {
    const unique = Array.from(new Set(clips.map((c) => c.game)));
    return ["Alle", ...unique];
  }, [clips]);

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

  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Film className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h1 className="display-head text-xl text-ink">Clip-Bibliothek</h1>
            <p className="text-xs text-muted tabular-nums">
              {sortedClips.length} Clips verfügbar
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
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

      {/* Game chips */}
      {games.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {games.map((game) => (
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
              {game}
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
            Sobald du Clips aufnimmst oder lokale Videos importierst, erscheinen
            sie hier.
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
    </div>
  );
}
