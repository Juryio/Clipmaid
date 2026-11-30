import { useMemo, useState } from "react";
import { Film, Upload } from "lucide-react";
import type { ClipItem } from "../types/clipmaid";
import { ClipCard } from "./ClipCard";

interface LibraryViewProps {
  clips: ClipItem[];
  selectedClipId: string | null;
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
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/15 text-violet-400">
            <Film className="h-4.5 w-4.5" />
          </div>
          <div>
            <h1 className="text-lg font-bold leading-tight text-white">
              Clip-Bibliothek
            </h1>
            <p className="text-xs text-zinc-400">
              {sortedClips.length} Clips verfügbar
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={sortBy}
            onChange={(e) =>
              setSortBy(e.target.value as "recent" | "size" | "duration")
            }
            className="rounded-lg border border-white/[0.08] bg-[#141720] px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
          >
            <option value="recent">Sortieren: Neueste</option>
            <option value="size">Sortieren: Dateigröße</option>
            <option value="duration">Sortieren: Länge</option>
          </select>

          <button
            type="button"
            onClick={onTriggerImport}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-500"
          >
            <Upload className="h-3.5 w-3.5" />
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
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                selectedGame === game
                  ? "bg-violet-600 text-white"
                  : "border border-white/[0.07] bg-[#13151e] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {game}
            </button>
          ))}
        </div>
      )}

      {sortedClips.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {sortedClips.map((clip) => (
            <ClipCard
              key={clip.id}
              clip={clip}
              isSelected={clip.id === selectedClipId}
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
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-[#11131b]/70 p-10 text-center">
          <Film className="mb-3 h-8 w-8 text-zinc-600" />
          <p className="text-sm font-semibold text-zinc-200">
            Deine Bibliothek ist noch leer
          </p>
          <p className="mt-1 max-w-sm text-xs text-zinc-500">
            Sobald du Clips aufnimmst oder lokale Videos importierst, erscheinen
            sie hier.
          </p>
          <button
            type="button"
            onClick={onTriggerImport}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-500"
          >
            <Upload className="h-3.5 w-3.5" />
            Erstes Video importieren
          </button>
        </div>
      )}
    </div>
  );
}
