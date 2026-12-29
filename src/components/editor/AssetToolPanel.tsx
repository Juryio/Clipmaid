import { type DragEvent, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Film,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Music,
  Plus,
  Search,
  Sliders,
  Sparkles,
  Type,
  X,
} from "lucide-react";
import type {
  MediaAsset,
  StudioFilterPresetId,
  StudioTransitionType,
  TextStyle,
} from "../../editor/types";
import type { ClipItem } from "../../types/clipmaid";
import { formatDuration } from "../../utils/format";
import { buildCanvasCssFilter } from "./CanvasCompositor";

export const CLIPMAID_ASSET_DRAG_MIME = "application/x-clipmaid-asset";

export type AssetToolCategory =
  | "media"
  | "audio"
  | "text"
  | "transitions"
  | "filters"
  | "adjustment";

export type ClipmaidAssetDragPayload =
  | {
      kind: "media-asset";
      assetId: string;
      audioOnly?: boolean;
      audioStreamIndex?: number;
      audioRole?: string;
    }
  | {
      kind: "library-clip";
      clipId: string;
    }
  | {
      kind: "text-preset";
      label: string;
      style: Partial<TextStyle>;
    }
  | {
      kind: "transition";
      transitionType: StudioTransitionType;
      durationSec: number;
    }
  | {
      kind: "filter";
      filterPreset: StudioFilterPresetId;
    }
  | {
      kind: "adjustment";
      label: string;
      filterPreset: StudioFilterPresetId;
    };

export interface AssetToolPanelProps {
  assets: Record<string, MediaAsset>;
  libraryClips?: ClipItem[];
  activeFilterPreset?: StudioFilterPresetId | null;
  onImportMedia: () => void;
  onAddAssetToTimeline: (
    asset: MediaAsset,
    options?: {
      audioOnly?: boolean;
      audioStreamIndex?: number;
      audioRole?: string;
    },
  ) => void;
  onAddLibraryClipToTimeline: (clip: ClipItem) => void;
  onAddTextPreset: (preset: {
    label: string;
    style: Partial<TextStyle>;
  }) => void;
  onApplyTransition: (
    type: StudioTransitionType,
    durationSec?: number,
  ) => void;
  onApplyFilterPreset: (preset: StudioFilterPresetId) => void;
  onAddAdjustmentLayer: (preset?: {
    label: string;
    filterPreset: StudioFilterPresetId;
  }) => void;
}

interface TextPresetItem {
  id: string;
  label: string;
  group: "titles" | "callouts";
  previewText: string;
  style: Partial<TextStyle>;
}

const TEXT_PRESETS: readonly TextPresetItem[] = [
  {
    id: "default-title",
    label: "Default Title",
    group: "titles",
    previewText: "TITLE",
    style: {
      content: "TITLE",
      fontFamily: "Segoe UI",
      fontSize: 72,
      bold: true,
      italic: false,
      align: "center",
      color: "#FFFFFF",
      outlineColor: "#000000",
      outlineWidth: 4,
      bgOpacity: 0,
      inAnimation: "fade",
      outAnimation: "fade",
    },
  },
  {
    id: "lower-third",
    label: "Lower Third",
    group: "callouts",
    previewText: "Player Name",
    style: {
      content: "Player Name",
      fontFamily: "Bahnschrift",
      fontSize: 42,
      bold: true,
      italic: false,
      align: "left",
      color: "#F4F6FB",
      outlineWidth: 0,
      bgColor: "#141624",
      bgOpacity: 0.85,
      bgPadding: 14,
      bgRadius: 2,
      inAnimation: "slide-up",
      outAnimation: "fade",
    },
  },
  {
    id: "gaming-callout",
    label: "Gaming Callout",
    group: "callouts",
    previewText: "CLUTCH!",
    style: {
      content: "CLUTCH!",
      fontFamily: "Impact",
      fontSize: 78,
      bold: true,
      italic: false,
      align: "center",
      color: "#E879F9",
      outlineColor: "#0B0C14",
      outlineWidth: 6,
      bgOpacity: 0,
      shadowBlur: 14,
      shadowColor: "#7E22CE",
      inAnimation: "scale-up",
      outAnimation: "fade",
    },
  },
  {
    id: "subtitle-box",
    label: "Subtitle Box",
    group: "callouts",
    previewText: "Subtitle text",
    style: {
      content: "Subtitle text",
      fontFamily: "Segoe UI",
      fontSize: 38,
      bold: false,
      italic: false,
      align: "center",
      color: "#FFFFFF",
      outlineWidth: 0,
      bgColor: "#0D0F17",
      bgOpacity: 0.78,
      bgPadding: 10,
      bgRadius: 4,
      inAnimation: "none",
      outAnimation: "none",
    },
  },
  {
    id: "neon-header",
    label: "Neon Header",
    group: "titles",
    previewText: "HIGHLIGHT",
    style: {
      content: "HIGHLIGHT",
      fontFamily: "Cascadia Code",
      fontSize: 64,
      bold: true,
      italic: false,
      align: "center",
      color: "#60A5FA",
      outlineColor: "#1E1B4B",
      outlineWidth: 4,
      bgColor: "#17142B",
      bgOpacity: 0.6,
      bgPadding: 14,
      bgRadius: 2,
      shadowColor: "#A855F7",
      shadowBlur: 16,
      inAnimation: "scale-up",
      outAnimation: "fade",
    },
  },
];

interface TransitionPresetItem {
  type: StudioTransitionType;
  label: string;
  group: "blends" | "slides" | "zoom";
  durationSec: number;
  hint: string;
}

const TRANSITION_ITEMS: readonly TransitionPresetItem[] = [
  {
    type: "dissolve",
    label: "Cross Dissolve",
    group: "blends",
    durationSec: 0.5,
    hint: "Smooth alpha crossfade",
  },
  {
    type: "fadeblack",
    label: "Dip to Black",
    group: "blends",
    durationSec: 0.5,
    hint: "Fade through black midpoint",
  },
  {
    type: "slideleft",
    label: "Slide Left",
    group: "slides",
    durationSec: 0.45,
    hint: "Push incoming clip left",
  },
  {
    type: "slideright",
    label: "Slide Right",
    group: "slides",
    durationSec: 0.45,
    hint: "Push incoming clip right",
  },
  {
    type: "slideup",
    label: "Slide Up",
    group: "slides",
    durationSec: 0.45,
    hint: "Push incoming clip up",
  },
  {
    type: "slidedown",
    label: "Slide Down",
    group: "slides",
    durationSec: 0.45,
    hint: "Push incoming clip down",
  },
  {
    type: "zoomin",
    label: "Zoom In",
    group: "zoom",
    durationSec: 0.45,
    hint: "Center scale transition",
  },
];

interface FilterPresetItem {
  id: StudioFilterPresetId;
  label: string;
  group: "cinema" | "tone";
  hint: string;
}

const FILTER_ITEMS: readonly FilterPresetItem[] = [
  {
    id: "none",
    label: "None",
    group: "tone",
    hint: "Reset to original color",
  },
  {
    id: "cinematic",
    label: "Cinematic",
    group: "cinema",
    hint: "Balanced contrast and film rolloff",
  },
  {
    id: "vivid",
    label: "Vivid",
    group: "tone",
    hint: "Boosted saturation and punch",
  },
  {
    id: "warm",
    label: "Warm",
    group: "tone",
    hint: "Golden warmth and gentle contrast",
  },
  {
    id: "cool",
    label: "Cool",
    group: "tone",
    hint: "Crisp blue shift",
  },
  {
    id: "bw",
    label: "Monochrome",
    group: "cinema",
    hint: "High contrast grayscale",
  },
  {
    id: "vintage",
    label: "Vintage",
    group: "cinema",
    hint: "Soft fade and warm sepia",
  },
  {
    id: "crisp",
    label: "Crisp",
    group: "tone",
    hint: "Sharp contrast and clarity",
  },
];

const CATEGORY_TABS: ReadonlyArray<{
  id: AssetToolCategory;
  label: string;
  icon: typeof Film;
}> = [
  { id: "media", label: "Media", icon: Film },
  { id: "audio", label: "Audio", icon: Music },
  { id: "text", label: "Text", icon: Type },
  { id: "transitions", label: "Transitions", icon: ArrowLeftRight },
  { id: "filters", label: "Filters", icon: Sparkles },
  { id: "adjustment", label: "Adjustment", icon: Sliders },
];

const SUB_FILTERS: Record<
  AssetToolCategory,
  ReadonlyArray<{ id: string; label: string }>
> = {
  media: [
    { id: "all", label: "All" },
    { id: "project", label: "Project" },
    { id: "library", label: "Library" },
    { id: "images", label: "Images" },
  ],
  audio: [
    { id: "all", label: "All" },
    { id: "files", label: "Audio Files" },
    { id: "streams", label: "Clip Tracks" },
  ],
  text: [
    { id: "all", label: "All" },
    { id: "titles", label: "Titles" },
    { id: "callouts", label: "Callouts" },
  ],
  transitions: [
    { id: "all", label: "All" },
    { id: "blends", label: "Blends" },
    { id: "slides", label: "Slides" },
    { id: "zoom", label: "Zoom" },
  ],
  filters: [
    { id: "all", label: "All" },
    { id: "cinema", label: "Cinema" },
    { id: "tone", label: "Tone" },
  ],
  adjustment: [
    { id: "all", label: "All" },
    { id: "neutral", label: "Neutral" },
    { id: "graded", label: "Presets" },
  ],
};

function startAssetDrag(
  e: DragEvent<HTMLElement>,
  payload: ClipmaidAssetDragPayload,
): void {
  e.dataTransfer.effectAllowed = "copy";
  e.dataTransfer.setData(CLIPMAID_ASSET_DRAG_MIME, JSON.stringify(payload));
}

function formatAudioRoleLabel(role: string): string {
  if (role === "game") return "Game";
  if (role === "chat") return "Chat";
  if (role === "mic") return "Mic";
  return role;
}

export function AssetToolPanel({
  assets,
  libraryClips = [],
  activeFilterPreset = null,
  onImportMedia,
  onAddAssetToTimeline,
  onAddLibraryClipToTimeline,
  onAddTextPreset,
  onApplyTransition,
  onApplyFilterPreset,
  onAddAdjustmentLayer,
}: AssetToolPanelProps) {
  const [category, setCategory] = useState<AssetToolCategory>("media");
  const [subFilterByCategory, setSubFilterByCategory] = useState<
    Record<AssetToolCategory, string>
  >({
    media: "all",
    audio: "all",
    text: "all",
    transitions: "all",
    filters: "all",
    adjustment: "all",
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [failedThumbIds, setFailedThumbIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const markThumbFailed = (id: string) => {
    setFailedThumbIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const activeSubFilter = subFilterByCategory[category] ?? "all";
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const projectAssets = useMemo(() => Object.values(assets), [assets]);

  const mediaProjectItems = useMemo(() => {
    return projectAssets.filter((asset) => {
      if (asset.kind === "audio") return false;
      if (activeSubFilter === "images" && asset.kind !== "image") return false;
      if (activeSubFilter === "library") return false;
      if (normalizedQuery && !asset.name.toLowerCase().includes(normalizedQuery)) {
        return false;
      }
      return true;
    });
  }, [activeSubFilter, normalizedQuery, projectAssets]);

  const mediaLibraryItems = useMemo(() => {
    if (activeSubFilter === "project" || activeSubFilter === "images") {
      return [];
    }
    const existingPaths = new Set(
      projectAssets.map((a) => a.filePath).filter((p): p is string => Boolean(p)),
    );
    const existingAssetIds = new Set(projectAssets.map((a) => a.id));
    const existingAssetUrls = new Set(
      projectAssets.map((a) => a.assetUrl).filter((u): u is string => Boolean(u)),
    );
    return libraryClips.filter((clip) => {
      const alreadyInProject =
        Boolean(clip.filePath && existingPaths.has(clip.filePath)) ||
        existingAssetIds.has(clip.id) ||
        existingAssetIds.has(`asset_lib_${clip.id}`) ||
        Boolean(clip.videoUrl && existingAssetUrls.has(clip.videoUrl));
      if (alreadyInProject && activeSubFilter !== "library") {
        // Keep library clip accessible only under Library sub-filter if already imported
        return false;
      }
      if (!normalizedQuery) return true;
      return (
        clip.title.toLowerCase().includes(normalizedQuery) ||
        clip.game.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [activeSubFilter, libraryClips, normalizedQuery, projectAssets]);

  const audioEntries = useMemo(() => {
    const entries: Array<{
      key: string;
      asset: MediaAsset;
      streamIndex: number;
      streamRole: string;
      isAudioFile: boolean;
    }> = [];

    for (const asset of projectAssets) {
      if (asset.kind === "audio") {
        if (activeSubFilter === "streams") continue;
        if (normalizedQuery && !asset.name.toLowerCase().includes(normalizedQuery)) {
          continue;
        }
        entries.push({
          key: asset.id,
          asset,
          streamIndex: asset.audioStreams[0]?.index ?? 0,
          streamRole: asset.audioStreams[0]?.role ?? "game",
          isAudioFile: true,
        });
      } else if (asset.kind === "video" && asset.audioStreams.length > 0) {
        if (activeSubFilter === "files") continue;
        for (const stream of asset.audioStreams) {
          const roleLabel = formatAudioRoleLabel(stream.role);
          const matchText = `${asset.name} ${roleLabel}`.toLowerCase();
          if (normalizedQuery && !matchText.includes(normalizedQuery)) {
            continue;
          }
          entries.push({
            key: `${asset.id}_s${stream.index}`,
            asset,
            streamIndex: stream.index,
            streamRole: stream.role,
            isAudioFile: false,
          });
        }
      }
    }

    return entries;
  }, [activeSubFilter, normalizedQuery, projectAssets]);

  const filteredTextPresets = useMemo(() => {
    return TEXT_PRESETS.filter((item) => {
      if (activeSubFilter !== "all" && item.group !== activeSubFilter) {
        return false;
      }
      if (normalizedQuery) {
        return (
          item.label.toLowerCase().includes(normalizedQuery) ||
          item.previewText.toLowerCase().includes(normalizedQuery)
        );
      }
      return true;
    });
  }, [activeSubFilter, normalizedQuery]);

  const filteredTransitions = useMemo(() => {
    return TRANSITION_ITEMS.filter((item) => {
      if (activeSubFilter !== "all" && item.group !== activeSubFilter) {
        return false;
      }
      if (normalizedQuery) {
        return (
          item.label.toLowerCase().includes(normalizedQuery) ||
          item.hint.toLowerCase().includes(normalizedQuery)
        );
      }
      return true;
    });
  }, [activeSubFilter, normalizedQuery]);

  const filteredFilters = useMemo(() => {
    return FILTER_ITEMS.filter((item) => {
      if (activeSubFilter !== "all" && item.group !== activeSubFilter) {
        return false;
      }
      if (normalizedQuery) {
        return (
          item.label.toLowerCase().includes(normalizedQuery) ||
          item.hint.toLowerCase().includes(normalizedQuery)
        );
      }
      return true;
    });
  }, [activeSubFilter, normalizedQuery]);

  const adjustmentItems = useMemo(() => {
    const items: Array<{
      id: string;
      label: string;
      filterPreset: StudioFilterPresetId;
      group: "neutral" | "graded";
      hint: string;
    }> = [
      {
        id: "adj-neutral",
        label: "Adjustment Layer",
        filterPreset: "none",
        group: "neutral",
        hint: "Grades all underlying tracks in span",
      },
      ...FILTER_ITEMS.filter((f) => f.id !== "none").map((f) => ({
        id: `adj-${f.id}`,
        label: `${f.label} Adjustment`,
        filterPreset: f.id,
        group: "graded" as const,
        hint: f.hint,
      })),
    ];

    return items.filter((item) => {
      if (activeSubFilter !== "all" && item.group !== activeSubFilter) {
        return false;
      }
      if (normalizedQuery) {
        return (
          item.label.toLowerCase().includes(normalizedQuery) ||
          item.hint.toLowerCase().includes(normalizedQuery)
        );
      }
      return true;
    });
  }, [activeSubFilter, normalizedQuery]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor-panel text-ink">
      {/* Top Category Rail */}
      <div
        role="tablist"
        aria-label="Asset Categories"
        className="grid shrink-0 grid-cols-3 border-b border-rule bg-editor-panel-2"
      >
        {CATEGORY_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = category === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setCategory(tab.id)}
              className={`flex h-9 items-center justify-center gap-1.5 rounded-none border-b-2 px-2 text-xs font-medium transition-colors ${
                active
                  ? "border-editor-accent bg-editor-panel text-ink"
                  : "border-transparent text-muted hover:bg-editor-panel-3 hover:text-ink-2"
              }`}
            >
              <Icon
                className={`h-3.5 w-3.5 shrink-0 ${
                  active ? "text-editor-accent" : "text-muted"
                }`}
                aria-hidden="true"
              />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Search & Sub-Navigation */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-rule bg-editor-panel px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${CATEGORY_TABS.find((t) => t.id === category)?.label ?? ""}...`}
              aria-label="Search assets"
              className="h-7 w-full rounded-none border border-rule bg-editor-bg pl-7 pr-7 text-xs text-ink placeholder:text-muted"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-1 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-none text-muted hover:text-ink"
                aria-label="Clear search"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {category === "media" || category === "audio" ? (
            <button
              type="button"
              onClick={onImportMedia}
              className="nowrap-btn inline-flex h-7 shrink-0 items-center gap-1 rounded-none border border-editor-accent bg-accent-soft px-2 text-xs font-medium text-ink transition-colors hover:bg-editor-accent hover:text-accent-ink"
              title="Import local video, audio, or image files"
            >
              <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Import</span>
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {SUB_FILTERS[category].map((sub) => {
            const active = activeSubFilter === sub.id;
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() =>
                  setSubFilterByCategory((prev) => ({
                    ...prev,
                    [category]: sub.id,
                  }))
                }
                className={`h-6 rounded-none border px-2 text-xs transition-colors ${
                  active
                    ? "border-editor-accent-blue bg-editor-panel-3 text-ink"
                    : "border-rule bg-editor-bg text-muted hover:border-rule-2 hover:text-ink-2"
                }`}
              >
                {sub.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Card Grid */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {category === "media" ? (
          <div className="flex flex-col gap-3">
            {mediaProjectItems.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs text-muted">
                  <span>Project Media</span>
                  <span className="tabular-nums">{mediaProjectItems.length}</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {mediaProjectItems.map((asset) => (
                    <div
                      key={asset.id}
                      draggable
                      onDragStart={(e) =>
                        startAssetDrag(e, {
                          kind: "media-asset",
                          assetId: asset.id,
                        })
                      }
                      className="group relative flex cursor-grab flex-col border border-rule bg-editor-bg transition-colors hover:border-editor-accent-blue"
                    >
                      <div className="relative flex h-16 items-center justify-center overflow-hidden bg-editor-panel-2">
                        {asset.kind === "image" &&
                        asset.assetUrl &&
                        !failedThumbIds.has(`asset:${asset.id}`) ? (
                          <img
                            src={asset.assetUrl}
                            alt={asset.name}
                            onError={() => markThumbFailed(`asset:${asset.id}`)}
                            className="h-full w-full object-cover"
                            draggable={false}
                          />
                        ) : (
                          <div className="flex items-center gap-1.5 text-muted">
                            {asset.kind === "image" ? (
                              <ImageIcon className="h-4 w-4 text-editor-accent-blue" aria-hidden="true" />
                            ) : (
                              <Film className="h-4 w-4 text-editor-accent-blue" aria-hidden="true" />
                            )}
                            <span className="text-xs tabular-nums">
                              {asset.width}x{asset.height}
                            </span>
                          </div>
                        )}
                        <span className="absolute bottom-1 left-1 bg-scrim px-1 py-0.5 text-xs tabular-nums text-overlay-ink">
                          {formatDuration(asset.durationSec)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onAddAssetToTimeline(asset)}
                          className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-none bg-editor-accent text-accent-ink opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                          title="Add to timeline"
                          aria-label={`Add ${asset.name} to timeline`}
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-1 px-1.5 py-1">
                        <span className="truncate text-xs text-ink" title={asset.name}>
                          {asset.name}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {mediaLibraryItems.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs text-muted">
                  <span>Clipmaid Library</span>
                  <span className="tabular-nums">{mediaLibraryItems.length}</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {mediaLibraryItems.map((clip) => (
                    <div
                      key={clip.id}
                      draggable
                      onDragStart={(e) =>
                        startAssetDrag(e, {
                          kind: "library-clip",
                          clipId: clip.id,
                        })
                      }
                      className="group relative flex cursor-grab flex-col border border-rule bg-editor-bg transition-colors hover:border-editor-accent"
                    >
                      <div className="relative flex h-16 items-center justify-center overflow-hidden bg-editor-panel-2">
                        {clip.thumbnailUrl && !failedThumbIds.has(`clip:${clip.id}`) ? (
                          <img
                            src={clip.thumbnailUrl}
                            alt={clip.title}
                            onError={() => markThumbFailed(`clip:${clip.id}`)}
                            className="h-full w-full object-cover"
                            draggable={false}
                          />
                        ) : (
                          <Film className="h-4 w-4 text-muted" aria-hidden="true" />
                        )}
                        <span className="absolute bottom-1 left-1 bg-scrim px-1 py-0.5 text-xs tabular-nums text-overlay-ink">
                          {formatDuration(clip.durationSec)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onAddLibraryClipToTimeline(clip)}
                          className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-none bg-editor-accent text-accent-ink opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                          title="Add library clip to timeline"
                          aria-label={`Add ${clip.title} to timeline`}
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="flex flex-col px-1.5 py-1">
                        <span className="truncate text-xs text-ink" title={clip.title}>
                          {clip.title}
                        </span>
                        <div className="flex items-center gap-1.5 text-xs text-muted">
                          <span className="truncate">{clip.game}</span>
                          <span className="border-l border-rule pl-1.5 tabular-nums">
                            {clip.resolution}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {mediaProjectItems.length === 0 && mediaLibraryItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 border border-rule bg-editor-bg px-3 py-6 text-center">
                <Film className="h-5 w-5 text-muted" aria-hidden="true" />
                <span className="text-xs text-muted">
                  No matching media assets
                </span>
                <button
                  type="button"
                  onClick={onImportMedia}
                  className="inline-flex h-7 items-center gap-1 rounded-none border border-rule-2 bg-editor-panel px-2.5 text-xs text-ink transition-colors hover:bg-editor-panel-3"
                >
                  <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import Media</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {category === "audio" ? (
          <div className="flex flex-col gap-1.5">
            {audioEntries.length > 0 ? (
              audioEntries.map((entry) => {
                const roleLabel = formatAudioRoleLabel(entry.streamRole);
                return (
                  <div
                    key={entry.key}
                    draggable
                    onDragStart={(e) =>
                      startAssetDrag(e, {
                        kind: "media-asset",
                        assetId: entry.asset.id,
                        audioOnly: true,
                        audioStreamIndex: entry.streamIndex,
                        audioRole: entry.streamRole,
                      })
                    }
                    className="group flex cursor-grab items-center justify-between gap-2 border border-rule bg-editor-bg px-2.5 py-2 transition-colors hover:border-editor-clip-audio-border"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center border border-editor-clip-audio-border bg-editor-clip-audio text-ink">
                        <Music className="h-3.5 w-3.5" aria-hidden="true" />
                      </div>
                      <div className="flex min-w-0 flex-col">
                        <span
                          className="truncate text-xs font-medium text-ink"
                          title={entry.asset.name}
                        >
                          {entry.asset.name}
                        </span>
                        <div className="flex items-center gap-1.5 text-xs text-muted">
                          <span>{entry.isAudioFile ? "Audio" : roleLabel}</span>
                          <span className="border-l border-rule pl-1.5 tabular-nums">
                            {formatDuration(entry.asset.durationSec)}
                          </span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onAddAssetToTimeline(entry.asset, {
                          audioOnly: true,
                          audioStreamIndex: entry.streamIndex,
                          audioRole: entry.streamRole,
                        })
                      }
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-none bg-editor-accent text-accent-ink opacity-70 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                      title="Add audio to A1"
                      aria-label={`Add ${entry.asset.name} audio`}
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 border border-rule bg-editor-bg px-3 py-6 text-center">
                <Music className="h-5 w-5 text-muted" aria-hidden="true" />
                <span className="text-xs text-muted">
                  No audio tracks available
                </span>
                <button
                  type="button"
                  onClick={onImportMedia}
                  className="inline-flex h-7 items-center gap-1 rounded-none border border-rule-2 bg-editor-panel px-2.5 text-xs text-ink transition-colors hover:bg-editor-panel-3"
                >
                  <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import Audio</span>
                </button>
              </div>
            )}
          </div>
        ) : null}

        {category === "text" ? (
          filteredTextPresets.length > 0 ? (
            <div className="grid grid-cols-2 gap-1.5">
              {filteredTextPresets.map((preset) => (
                <div
                  key={preset.id}
                  draggable
                  onDragStart={(e) =>
                    startAssetDrag(e, {
                      kind: "text-preset",
                      label: preset.label,
                      style: preset.style,
                    })
                  }
                  className="group relative flex cursor-grab flex-col border border-rule bg-editor-bg transition-colors hover:border-editor-clip-text-border"
                >
                  <div className="relative flex h-16 items-center justify-center overflow-hidden bg-editor-panel-2 px-2">
                    <span
                      className="truncate text-sm font-semibold"
                      style={{
                        fontFamily: preset.style.fontFamily,
                        color: preset.style.color,
                      }}
                    >
                      {preset.previewText}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onAddTextPreset({
                          label: preset.label,
                          style: preset.style,
                        })
                      }
                      className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-none bg-editor-accent text-accent-ink opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                      title="Add text at playhead"
                      aria-label={`Add ${preset.label}`}
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-1 px-1.5 py-1">
                    <span className="truncate text-xs text-ink">{preset.label}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="border border-rule bg-editor-bg px-3 py-6 text-center text-xs text-muted">
              No matching text presets
            </div>
          )
        ) : null}

        {category === "transitions" ? (
          filteredTransitions.length > 0 ? (
            <div className="grid grid-cols-2 gap-1.5">
              {filteredTransitions.map((item) => (
                <div
                  key={item.type}
                  draggable
                  onDragStart={(e) =>
                    startAssetDrag(e, {
                      kind: "transition",
                      transitionType: item.type,
                      durationSec: item.durationSec,
                    })
                  }
                  className="group relative flex cursor-grab flex-col border border-rule bg-editor-bg transition-colors hover:border-editor-accent-blue"
                >
                  <div className="relative flex h-14 items-center justify-center gap-1 overflow-hidden bg-editor-panel-2 px-2">
                    <div className="h-7 w-7 border border-editor-clip-video-border bg-editor-clip-video" />
                    <ArrowLeftRight
                      className="h-3.5 w-3.5 text-editor-accent-blue"
                      aria-hidden="true"
                    />
                    <div className="h-7 w-7 border border-editor-clip-text-border bg-editor-clip-text" />
                    <button
                      type="button"
                      onClick={() =>
                        onApplyTransition(item.type, item.durationSec)
                      }
                      className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-none bg-editor-accent text-accent-ink opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                      title="Apply transition at playhead seam"
                      aria-label={`Apply ${item.label}`}
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="flex flex-col px-1.5 py-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-medium text-ink">
                        {item.label}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-muted">
                        {item.durationSec.toFixed(2)}s
                      </span>
                    </div>
                    <span className="truncate text-xs text-muted">{item.hint}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="border border-rule bg-editor-bg px-3 py-6 text-center text-xs text-muted">
              No matching transitions
            </div>
          )
        ) : null}

        {category === "filters" ? (
          filteredFilters.length > 0 ? (
            <div className="grid grid-cols-2 gap-1.5">
              {filteredFilters.map((item) => {
                const active = activeFilterPreset === item.id;
                const previewCss = buildCanvasCssFilter({
                  filterPreset: item.id,
                  filterIntensity: 100,
                  brightness: 0,
                  contrast: 0,
                  saturation: 0,
                  temperature: 0,
                  vignette: 0,
                });
                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={(e) =>
                      startAssetDrag(e, {
                        kind: "filter",
                        filterPreset: item.id,
                      })
                    }
                    className={`group relative flex cursor-grab flex-col border bg-editor-bg transition-colors ${
                      active
                        ? "border-editor-accent"
                        : "border-rule hover:border-editor-accent-magenta"
                    }`}
                  >
                    <div className="relative h-14 overflow-hidden bg-editor-panel-2">
                      <div
                        className="grid h-full w-full grid-cols-3"
                        style={{ filter: previewCss }}
                      >
                        <div className="bg-editor-accent-blue" />
                        <div className="bg-editor-accent" />
                        <div className="bg-editor-accent-magenta" />
                      </div>
                      <button
                        type="button"
                        onClick={() => onApplyFilterPreset(item.id)}
                        className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-none bg-editor-accent text-accent-ink opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                        title="Apply filter to selected clip or add adjustment layer"
                        aria-label={`Apply ${item.label} filter`}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex flex-col px-1.5 py-1">
                      <span className="truncate text-xs font-medium text-ink">
                        {item.label}
                      </span>
                      <span className="truncate text-xs text-muted">{item.hint}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="border border-rule bg-editor-bg px-3 py-6 text-center text-xs text-muted">
              No matching filters
            </div>
          )
        ) : null}

        {category === "adjustment" ? (
          adjustmentItems.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {adjustmentItems.map((item) => (
                <div
                  key={item.id}
                  draggable
                  onDragStart={(e) =>
                    startAssetDrag(e, {
                      kind: "adjustment",
                      label: item.label,
                      filterPreset: item.filterPreset,
                    })
                  }
                  className="group flex cursor-grab items-center justify-between gap-2 border border-rule bg-editor-bg px-2.5 py-2 transition-colors hover:border-editor-clip-adjust-border"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center border border-editor-clip-adjust-border bg-editor-clip-adjust text-ink">
                      <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    </div>
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-xs font-medium text-ink">
                        {item.label}
                      </span>
                      <span className="truncate text-xs text-muted">
                        {item.hint}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onAddAdjustmentLayer({
                        label: item.label,
                        filterPreset: item.filterPreset,
                      })
                    }
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-none bg-editor-accent text-accent-ink opacity-70 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                    title="Insert Adjustment Layer at playhead"
                    aria-label={`Add ${item.label}`}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="border border-rule bg-editor-bg px-3 py-6 text-center text-xs text-muted">
              No matching adjustment layers
            </div>
          )
        ) : null}
      </div>
    </div>
  );
}
