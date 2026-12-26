import { useEffect, useRef, useState } from "react";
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
  priority?: boolean;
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
          className="inline-flex items-center gap-1 rounded-lg border border-accent bg-paper px-1.5 py-0.5 text-[11px] font-medium text-accent"
        >
          <Mic className="h-2.5 w-2.5" aria-hidden="true" />
          {badge.label}
        </span>
      );
    case "kill":
      return (
        <span
          key={idx}
          className="inline-flex items-center gap-1 rounded-lg border border-warning bg-paper px-1.5 py-0.5 text-[11px] font-medium text-warning"
        >
          <Check className="h-2.5 w-2.5" aria-hidden="true" />
          {badge.label}
        </span>
      );
    case "desktop":
    default:
      return (
        <span
          key={idx}
          className="inline-flex items-center rounded-lg border border-rule bg-paper px-1.5 py-0.5 text-[11px] font-medium text-ink-2"
        >
          {badge.label}
        </span>
      );
  }
}

export function ClipCard({
  clip,
  isSelected,
  priority = false,
  onSelect,
  onOpenEditor,
  onToggleFavorite,
  onShare,
  onDelete,
  onRevealFile,
}: ClipCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) {
      setConfirmDelete(false);
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (
        menuContainerRef.current &&
        event.target instanceof Node &&
        !menuContainerRef.current.contains(event.target)
      ) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  return (
    <article
      onClick={() => onSelect(clip)}
      onDoubleClick={() => onOpenEditor(clip)}
      className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-[20px] border bg-paper-2 transition-colors hover:bg-paper-3 ${
        isSelected ? "border-accent shadow-sm" : "border-rule"
      }`}
    >
      {/* Thumbnail */}
      <div className="relative aspect-video w-full overflow-hidden bg-frame">
        <ClipThumbnail
          thumbnailUrl={clip.thumbnailUrl}
          videoUrl={clip.videoUrl}
          alt={clip.title}
          priority={priority}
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
          aria-label={
            clip.isFavorite ? "Aus Favoriten entfernen" : "Als Favorit markieren"
          }
          className={`absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-lg bg-scrim transition-opacity ${
            clip.isFavorite
              ? "text-warning opacity-100"
              : "text-overlay-ink opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-warning"
          }`}
        >
          <Star
            aria-hidden="true"
            className={`h-3.5 w-3.5 ${clip.isFavorite ? "fill-current" : ""}`}
          />
        </button>

        {/* Center hover play badge */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-scrim-soft opacity-0 transition-opacity group-hover:opacity-100">
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-accent text-accent-ink">
            <Play
              aria-hidden="true"
              className="h-4 w-4 translate-x-[1px] fill-current"
            />
          </div>
        </div>

        {/* Bottom-right duration */}
        {clip.durationSec > 0 && (
          <span className="absolute right-2 bottom-2 rounded-lg bg-scrim px-2 py-0.5 text-[11px] font-medium tabular-nums text-overlay-ink">
            {formatDuration(clip.durationSec)}
          </span>
        )}
      </div>

      {/* Metadata body */}
      <div className="flex flex-1 flex-col p-3.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span
            className={`truncate font-medium ${
              clip.category === "desktop"
                ? "text-clip-desktop"
                : "text-clip-gaming"
            }`}
          >
            {clip.game}
          </span>
          <span className="shrink-0 text-muted tabular-nums">
            {formatRelativeTime(clip.createdAtMs)}
          </span>
        </div>

        <h3 className="mt-1 truncate text-sm font-medium text-ink">
          {clip.title}
        </h3>

        <div className="mt-1 flex flex-wrap items-center gap-2.5 text-xs text-muted tabular-nums">
          <span>{clip.resolution}</span>
          <span>{clip.fps} FPS</span>
          <span>{clip.sizeMb} MB</span>
        </div>

        {/* Footer actions */}
        <div className="mt-3 flex items-center justify-between border-t border-rule pt-2.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onShare(clip);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 py-1 text-xs font-medium text-ink transition-colors hover:bg-paper-3"
          >
            <Share2 className="h-3 w-3" aria-hidden="true" />
            Teilen
          </button>

          <div ref={menuContainerRef} className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((prev) => !prev);
              }}
              aria-label="Weitere Aktionen"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className="flex h-7 w-7 items-center justify-center rounded-xl text-muted transition-colors hover:bg-paper-3 hover:text-ink"
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 bottom-8 z-30 w-52 rounded-xl border border-rule-2 bg-paper-3 p-1.5 shadow-card"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenEditor(clip);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-2"
                >
                  <Scissors
                    className="h-3.5 w-3.5 text-accent"
                    aria-hidden="true"
                  />
                  Im Editor trimmen
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleFavorite(clip.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-2"
                >
                  <Star
                    className="h-3.5 w-3.5 text-warning"
                    aria-hidden="true"
                  />
                  {clip.isFavorite ? "Favorit entfernen" : "Zu Favoriten"}
                </button>
                {clip.filePath && onRevealFile && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onRevealFile(clip);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-2"
                  >
                    <FolderOpen
                      className="h-3.5 w-3.5 text-accent"
                      aria-hidden="true"
                    />
                    Im Explorer zeigen
                  </button>
                )}

                {!confirmDelete ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setConfirmDelete(true)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-error transition-colors hover:bg-error-soft"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {clip.filePath ? "Datei löschen" : "Aus Liste entfernen"}
                  </button>
                ) : (
                  <div className="mt-1 flex items-center gap-1 border-t border-rule pt-1.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onDelete(clip.id);
                      }}
                      className="flex-1 bg-error px-2 py-1.5 text-center text-xs font-medium text-accent-ink transition-opacity hover:opacity-90"
                    >
                      Löschen bestätigen
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => setConfirmDelete(false)}
                      className="border border-rule-2 bg-paper px-2 py-1.5 text-xs text-ink-2 transition-colors hover:bg-paper-2"
                    >
                      Abbrechen
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
