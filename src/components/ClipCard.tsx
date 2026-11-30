import { useState } from "react";
import {
  Check,
  FolderOpen,
  Mic,
  MoreHorizontal,
  Play,
  Scissors,
  Share2,
  Star,
  Trash2,
} from "lucide-react";
import { formatDuration, formatRelativeTime } from "../utils/format";
import type { ClipBadge, ClipItem } from "../types/clipmaid";
import { ClipThumbnail } from "./ClipThumbnail";

interface ClipCardProps {
  clip: ClipItem;
  isSelected: boolean;
  onSelect: (clip: ClipItem) => void;
  onOpenEditor: (clip: ClipItem) => void;
  onToggleFavorite: (clipId: string) => void;
  onShare: (clip: ClipItem) => void;
  onDelete: (clipId: string) => void;
  onRevealFile?: (clip: ClipItem) => void;
}

function renderBadge(badge: ClipBadge, idx: number) {
  switch (badge.tone) {
    case "voice":
    case "auto":
      return (
        <span
          key={idx}
          className="inline-flex items-center gap-1 rounded border border-emerald-500/25 bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 backdrop-blur-sm"
        >
          <Mic className="h-2.5 w-2.5" />
          {badge.label}
        </span>
      );
    case "kill":
      return (
        <span
          key={idx}
          className="inline-flex items-center gap-1 rounded border border-amber-500/25 bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 backdrop-blur-sm"
        >
          <Check className="h-2.5 w-2.5" />
          {badge.label}
        </span>
      );
    case "desktop":
      return (
        <span
          key={idx}
          className="inline-flex items-center rounded border border-white/10 bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-200 backdrop-blur-sm"
        >
          {badge.label}
        </span>
      );
    default:
      return (
        <span
          key={idx}
          className="inline-flex items-center rounded border border-violet-500/25 bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-medium text-violet-200 backdrop-blur-sm"
        >
          {badge.label}
        </span>
      );
  }
}

export function ClipCard({
  clip,
  isSelected,
  onSelect,
  onOpenEditor,
  onToggleFavorite,
  onShare,
  onDelete,
  onRevealFile,
}: ClipCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <article
      onClick={() => onSelect(clip)}
      onDoubleClick={() => onOpenEditor(clip)}
      className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-[#13151e] transition duration-200 ${
        isSelected
          ? "border-violet-500/60 shadow-[0_0_24px_rgba(124,58,237,0.18)]"
          : "border-white/[0.07] hover:border-white/[0.16] hover:bg-[#161924]"
      }`}
    >
      {/* Thumbnail */}
      <div className="relative aspect-video w-full overflow-hidden bg-black">
        <ClipThumbnail
          thumbnailUrl={clip.thumbnailUrl}
          videoUrl={clip.videoUrl}
          alt={clip.title}
        />

        {/* Top-left capture tags */}
        <div className="absolute top-2 left-2 flex flex-wrap items-center gap-1.5">
          {clip.badges.map((badge, idx) => renderBadge(badge, idx))}
        </div>

        {/* Top-right favorite star */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(clip.id);
          }}
          title={
            clip.isFavorite ? "Aus Favoriten entfernen" : "Als Favorit markieren"
          }
          className={`absolute top-2 right-2 flex h-6 w-6 items-center justify-center rounded-md bg-black/65 backdrop-blur-sm transition ${
            clip.isFavorite
              ? "text-amber-400 opacity-100"
              : "text-zinc-300 opacity-0 group-hover:opacity-100 hover:text-amber-300"
          }`}
        >
          <Star
            className={`h-3.5 w-3.5 ${clip.isFavorite ? "fill-amber-400" : ""}`}
          />
        </button>

        {/* Center hover play badge */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/0 transition group-hover:bg-black/25">
          <div className="flex h-10 w-10 scale-90 items-center justify-center rounded-full bg-violet-600/90 text-white opacity-0 shadow-lg transition group-hover:scale-100 group-hover:opacity-100">
            <Play className="h-4 w-4 translate-x-[1px] fill-current" />
          </div>
        </div>

        {/* Bottom-right duration */}
        {clip.durationSec > 0 && (
          <span className="absolute right-2 bottom-2 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-white backdrop-blur-sm">
            {formatDuration(clip.durationSec)}
          </span>
        )}
      </div>

      {/* Metadata body */}
      <div className="flex flex-1 flex-col p-3.5">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span
            className="truncate font-semibold"
            style={{ color: clip.gameColor }}
          >
            {clip.game}
          </span>
          <span className="shrink-0 text-zinc-500">
            {formatRelativeTime(clip.createdAtMs)}
          </span>
        </div>

        <h3 className="mt-1 truncate text-[13px] font-semibold text-zinc-100">
          {clip.title}
        </h3>

        <p className="mt-1 font-mono text-[11px] text-zinc-500">
          {clip.resolution} · {clip.fps}fps · {clip.sizeMb} MB
        </p>

        {/* Footer actions */}
        <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-2.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onShare(clip);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-violet-600/25 hover:text-white"
          >
            <Share2 className="h-3 w-3" />
            Teilen
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((prev) => !prev);
              }}
              aria-label="Weitere Aktionen"
              className="flex h-6 w-7 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {menuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 bottom-8 z-30 w-48 rounded-xl border border-white/[0.1] bg-[#181b26] p-1.5 shadow-2xl"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenEditor(clip);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-white/[0.06]"
                >
                  <Scissors className="h-3.5 w-3.5 text-violet-400" />
                  Im Editor trimmen
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleFavorite(clip.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-white/[0.06]"
                >
                  <Star className="h-3.5 w-3.5 text-amber-400" />
                  {clip.isFavorite ? "Favorit entfernen" : "Zu Favoriten"}
                </button>
                {clip.filePath && onRevealFile && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onRevealFile(clip);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-white/[0.06]"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                    Im Explorer zeigen
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onDelete(clip.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-400 transition hover:bg-rose-500/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {clip.filePath ? "Datei löschen" : "Aus Liste entfernen"}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
