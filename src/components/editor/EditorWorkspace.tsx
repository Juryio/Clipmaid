import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FolderOpen,
  Keyboard,
  LayoutGrid,
  Pencil,
  Redo2,
  Save,
  Undo2,
  X,
} from "lucide-react";
import {
  SHORTCUT_DEFINITIONS,
  type ShortcutDefinition,
} from "../../editor/shortcuts";
import type {
  ExportAudioFormat,
  ExportVideoFormat,
} from "../../editor/exportBuilder";
import { formatDuration } from "../../utils/format";

export type StudioExportPreset =
  | "lossless"
  | "high_quality"
  | "discord_10mb"
  | "discord_25mb";

export interface EditorWorkspaceProps {
  projectName: string;
  onRenameProject: (name: string) => void;
  saveStatusText: string;
  onSaveProject?: () => void;
  hasPrevClip: boolean;
  hasNextClip: boolean;
  onPrevClip: () => void;
  onNextClip: () => void;
  onBack: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  isExporting: boolean;
  exportProgressPct: number | null;
  exportError: string | null;
  lastExportFileName: string | null;
  hasInOutRange: boolean;
  projectDurationSec: number;
  onStartExport: (
    preset: StudioExportPreset,
    useInOutRange: boolean,
    replaceOriginal: boolean,
    videoFormat: ExportVideoFormat,
    audioFormat: ExportAudioFormat,
  ) => void;
  onRevealLastExport?: () => void;
  assetPanel: ReactNode;
  playerPanel: ReactNode;
  inspectorPanel: ReactNode;
  timelinePanel: ReactNode;
}

interface WorkspaceLayoutState {
  leftWidthPx: number;
  rightWidthPx: number;
  topHeightPct: number;
}

const LAYOUT_STORAGE_KEY = "clipmaid.editor.layout.v1";

const DEFAULT_LAYOUT: WorkspaceLayoutState = {
  leftWidthPx: 296,
  rightWidthPx: 308,
  topHeightPct: 58,
};

const MIN_LEFT_PX = 220;
const MAX_LEFT_PX = 480;
const MIN_RIGHT_PX = 240;
const MAX_RIGHT_PX = 480;
const MIN_CENTER_PX = 340;
const MIN_TOP_PCT = 36;
const MAX_TOP_PCT = 76;

const SHORTCUT_CATEGORIES: readonly ShortcutDefinition["category"][] = [
  "Transport",
  "Tools",
  "Editing",
  "Markers",
  "Selection",
  "View",
];

const EXPORT_PRESETS: ReadonlyArray<{
  id: StudioExportPreset;
  title: string;
  badge: string;
  description: string;
}> = [
  {
    id: "lossless",
    title: "Lossless",
    badge: "Master",
    description: "Stream copy when untouched or high-bitrate studio master",
  },
  {
    id: "high_quality",
    title: "High Quality",
    badge: "Recommended",
    description: "Hardware-accelerated encode matching canvas resolution and FPS",
  },
  {
    id: "discord_10mb",
    title: "Discord 10 MB",
    badge: "10 MB Cap",
    description: "Target bitrate calculated to stay under standard Discord limit",
  },
  {
    id: "discord_25mb",
    title: "Discord 25 MB",
    badge: "25 MB Cap",
    description: "Target bitrate calculated for Nitro Basic upload limit",
  },
];

const VIDEO_FORMAT_OPTIONS: ReadonlyArray<{
  id: ExportVideoFormat;
  label: string;
}> = [
  { id: "mp4", label: "MP4 (.mp4)" },
  { id: "mkv", label: "MKV (.mkv)" },
  { id: "webm", label: "WebM (.webm)" },
  { id: "mov", label: "MOV (.mov)" },
  { id: "none", label: "Nur Audio (kein Video)" },
];

const AUDIO_OPTIONS_BY_VIDEO_FORMAT: Record<
  ExportVideoFormat,
  ReadonlyArray<{ id: ExportAudioFormat; label: string }>
> = {
  mp4: [
    { id: "aac", label: "AAC (Standard)" },
    { id: "mp3", label: "MP3" },
    { id: "opus", label: "Opus" },
    { id: "flac", label: "FLAC" },
  ],
  mkv: [
    { id: "aac", label: "AAC" },
    { id: "mp3", label: "MP3" },
    { id: "opus", label: "Opus" },
    { id: "flac", label: "FLAC (Verlustfrei)" },
    { id: "wav", label: "WAV / PCM" },
  ],
  mov: [
    { id: "aac", label: "AAC" },
    { id: "mp3", label: "MP3" },
    { id: "flac", label: "FLAC" },
    { id: "wav", label: "WAV / PCM" },
  ],
  webm: [{ id: "opus", label: "Opus (WebM-Standard)" }],
  none: [
    { id: "mp3", label: "MP3 (.mp3)" },
    { id: "wav", label: "WAV (.wav)" },
    { id: "m4a", label: "M4A / AAC (.m4a)" },
    { id: "flac", label: "FLAC (.flac)" },
    { id: "ogg", label: "OGG / Opus (.ogg)" },
  ],
};

function clampLayout(
  layout: WorkspaceLayoutState,
  containerWidth?: number,
  containerHeight?: number,
): WorkspaceLayoutState {
  let leftWidthPx = Math.max(
    MIN_LEFT_PX,
    Math.min(MAX_LEFT_PX, Math.round(layout.leftWidthPx)),
  );
  let rightWidthPx = Math.max(
    MIN_RIGHT_PX,
    Math.min(MAX_RIGHT_PX, Math.round(layout.rightWidthPx)),
  );

  if (containerWidth && containerWidth > 0) {
    const maxCombinedSides = Math.max(
      MIN_LEFT_PX + MIN_RIGHT_PX,
      containerWidth - MIN_CENTER_PX - 12,
    );
    const totalSides = leftWidthPx + rightWidthPx;
    if (totalSides > maxCombinedSides) {
      const excess = totalSides - maxCombinedSides;
      const trimRight = Math.min(rightWidthPx - MIN_RIGHT_PX, Math.ceil(excess / 2));
      rightWidthPx -= trimRight;
      const remainingExcess = excess - trimRight;
      leftWidthPx = Math.max(MIN_LEFT_PX, leftWidthPx - remainingExcess);
    }
  }

  let effectiveMaxTopPct = MAX_TOP_PCT;
  let effectiveMinTopPct = MIN_TOP_PCT;
  if (containerHeight && containerHeight > 0) {
    const minTopByPx = (200 / containerHeight) * 100;
    const maxTopByPx = ((containerHeight - 160 - 6) / containerHeight) * 100;
    effectiveMinTopPct = Math.max(MIN_TOP_PCT, minTopByPx);
    effectiveMaxTopPct = Math.min(MAX_TOP_PCT, maxTopByPx);
    if (effectiveMaxTopPct < effectiveMinTopPct) {
      effectiveMaxTopPct = effectiveMinTopPct;
    }
  }

  const topHeightPct = Math.max(
    effectiveMinTopPct,
    Math.min(effectiveMaxTopPct, Math.round(layout.topHeightPct * 10) / 10),
  );

  return { leftWidthPx, rightWidthPx, topHeightPct };
}

function loadSavedLayout(): WorkspaceLayoutState {
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return DEFAULT_LAYOUT;
    const parsed = JSON.parse(raw) as Partial<WorkspaceLayoutState>;
    if (
      typeof parsed.leftWidthPx === "number" &&
      typeof parsed.rightWidthPx === "number" &&
      typeof parsed.topHeightPct === "number"
    ) {
      return clampLayout({
        leftWidthPx: parsed.leftWidthPx,
        rightWidthPx: parsed.rightWidthPx,
        topHeightPct: parsed.topHeightPct,
      });
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_LAYOUT;
}

function saveLayout(layout: WorkspaceLayoutState): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Ignore storage write errors
  }
}

export function EditorWorkspace({
  projectName,
  onRenameProject,
  saveStatusText,
  onSaveProject,
  hasPrevClip,
  hasNextClip,
  onPrevClip,
  onNextClip,
  onBack,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  isExporting,
  exportProgressPct,
  exportError,
  lastExportFileName,
  hasInOutRange,
  projectDurationSec,
  onStartExport,
  onRevealLastExport,
  assetPanel,
  playerPanel,
  inspectorPanel,
  timelinePanel,
}: EditorWorkspaceProps) {
  const deckContainerRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const [layout, setLayout] = useState<WorkspaceLayoutState>(loadSavedLayout);
  const latestLayoutRef = useRef<WorkspaceLayoutState>(layout);
  const [activeSplitter, setActiveSplitter] = useState<
    "left" | "right" | "horizontal" | null
  >(null);

  const [isEditingName, setIsEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(projectName);

  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [selectedPreset, setSelectedPreset] =
    useState<StudioExportPreset>("high_quality");
  const [videoFormat, setVideoFormat] = useState<ExportVideoFormat>("mp4");
  const [audioFormat, setAudioFormat] = useState<ExportAudioFormat>("aac");
  const [useInOutRange, setUseInOutRange] = useState(false);
  const [replaceOriginal, setReplaceOriginal] = useState(false);

  const availableAudioFormats = AUDIO_OPTIONS_BY_VIDEO_FORMAT[videoFormat];
  const handleVideoFormatChange = useCallback((nextVideo: ExportVideoFormat) => {
    setVideoFormat(nextVideo);
    const valid = AUDIO_OPTIONS_BY_VIDEO_FORMAT[nextVideo];
    setAudioFormat((prev) =>
      valid.some((opt) => opt.id === prev) ? prev : valid[0].id,
    );
  }, []);

  const dragRef = useRef<{
    kind: "left" | "right" | "horizontal";
    startX: number;
    startY: number;
    startLayout: WorkspaceLayoutState;
    containerWidth: number;
    containerHeight: number;
  } | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);
  const dragRafIdRef = useRef<number | null>(null);

  const openExportModal = useCallback(() => {
    setShortcutsOpen(false);
    setUseInOutRange(hasInOutRange);
    setReplaceOriginal(false);
    setExportModalOpen(true);
  }, [hasInOutRange]);

  useEffect(() => {
    if (!exportModalOpen && !isExporting) {
      setReplaceOriginal(false);
    }
  }, [exportModalOpen, isExporting]);

  useEffect(() => {
    if (!isExporting) {
      setReplaceOriginal(false);
    }
  }, [projectName, isExporting]);

  useEffect(() => {
    const el = deckContainerRef.current;
    if (!el) return;

    const syncToContainerSize = (width: number, height: number) => {
      if (width <= 0 && height <= 0) return;
      const current = latestLayoutRef.current;
      const clamped = clampLayout(current, width, height);
      if (
        clamped.leftWidthPx !== current.leftWidthPx ||
        clamped.rightWidthPx !== current.rightWidthPx ||
        clamped.topHeightPct !== current.topHeightPct
      ) {
        latestLayoutRef.current = clamped;
        setLayout(clamped);
      }
    };

    const rect = el.getBoundingClientRect();
    syncToContainerSize(rect.width, rect.height);

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        syncToContainerSize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isEditingName) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [isEditingName]);

  useEffect(() => {
    if (!hasInOutRange) {
      setUseInOutRange(false);
    }
  }, [hasInOutRange]);

  const commitRename = useCallback(() => {
    const trimmed = nameDraft.trim();
    setIsEditingName(false);
    if (trimmed && trimmed !== projectName) {
      onRenameProject(trimmed);
    } else {
      setNameDraft(projectName);
    }
  }, [nameDraft, onRenameProject, projectName]);

  const cancelRename = useCallback(() => {
    setIsEditingName(false);
    setNameDraft(projectName);
  }, [projectName]);

  const handleResetLayout = useCallback(() => {
    const box = deckContainerRef.current?.getBoundingClientRect();
    const reset = clampLayout(DEFAULT_LAYOUT, box?.width, box?.height);
    latestLayoutRef.current = reset;
    setLayout(reset);
    saveLayout(reset);
  }, []);

  const cleanupSplitterListeners = useCallback(() => {
    if (dragRafIdRef.current !== null) {
      window.cancelAnimationFrame(dragRafIdRef.current);
      dragRafIdRef.current = null;
    }
    if (cleanupDragListenersRef.current) {
      cleanupDragListenersRef.current();
      cleanupDragListenersRef.current = null;
    }
  }, []);

  useEffect(() => cleanupSplitterListeners, [cleanupSplitterListeners]);

  const beginSplitterDrag = useCallback(
    (
      e: ReactPointerEvent<HTMLDivElement>,
      kind: "left" | "right" | "horizontal",
    ) => {
      e.preventDefault();
      const box = deckContainerRef.current?.getBoundingClientRect();
      if (!box) return;
      cleanupSplitterListeners();
      setActiveSplitter(kind);
      dragRef.current = {
        kind,
        startX: e.clientX,
        startY: e.clientY,
        startLayout: latestLayoutRef.current,
        containerWidth: box.width,
        containerHeight: box.height,
      };

      const onPointerMove = (ev: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag) return;

        let next: WorkspaceLayoutState;
        if (drag.kind === "left") {
          const dx = ev.clientX - drag.startX;
          next = clampLayout(
            {
              ...drag.startLayout,
              leftWidthPx: drag.startLayout.leftWidthPx + dx,
            },
            drag.containerWidth,
            drag.containerHeight,
          );
        } else if (drag.kind === "right") {
          const dx = ev.clientX - drag.startX;
          next = clampLayout(
            {
              ...drag.startLayout,
              rightWidthPx: drag.startLayout.rightWidthPx - dx,
            },
            drag.containerWidth,
            drag.containerHeight,
          );
        } else {
          const dy = ev.clientY - drag.startY;
          const pctDelta =
            drag.containerHeight > 0 ? (dy / drag.containerHeight) * 100 : 0;
          next = clampLayout(
            {
              ...drag.startLayout,
              topHeightPct: drag.startLayout.topHeightPct + pctDelta,
            },
            drag.containerWidth,
            drag.containerHeight,
          );
        }
        latestLayoutRef.current = next;
        if (dragRafIdRef.current === null) {
          dragRafIdRef.current = window.requestAnimationFrame(() => {
            dragRafIdRef.current = null;
            setLayout(latestLayoutRef.current);
          });
        }
      };

      const onPointerEnd = () => {
        if (dragRafIdRef.current !== null) {
          window.cancelAnimationFrame(dragRafIdRef.current);
          dragRafIdRef.current = null;
        }
        if (dragRef.current) {
          dragRef.current = null;
          setActiveSplitter(null);
          setLayout(latestLayoutRef.current);
          saveLayout(latestLayoutRef.current);
        }
        cleanupSplitterListeners();
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerEnd);
      window.addEventListener("pointercancel", onPointerEnd);
      cleanupDragListenersRef.current = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerEnd);
        window.removeEventListener("pointercancel", onPointerEnd);
      };
    },
    [cleanupSplitterListeners],
  );

  // Global workspace modal shortcuts (Ctrl+/ and Ctrl+E, Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ctrl = Boolean(e.ctrlKey || e.metaKey);
      const target = e.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable),
      );

      if (e.key === "Escape") {
        if (shortcutsOpen) {
          e.preventDefault();
          setShortcutsOpen(false);
          return;
        }
        if (exportModalOpen) {
          e.preventDefault();
          if (!isExporting) {
            setExportModalOpen(false);
          }
          return;
        }
      }

      if (ctrl && (e.key === "/" || e.code === "Slash")) {
        e.preventDefault();
        setExportModalOpen(false);
        setShortcutsOpen((open) => !open);
        return;
      }

      if (!isEditable && ctrl && e.key.toLowerCase() === "e") {
        e.preventDefault();
        openExportModal();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [exportModalOpen, isExporting, openExportModal, shortcutsOpen]);

  const groupedShortcuts = useMemo(() => {
    return SHORTCUT_CATEGORIES.map((category) => ({
      category,
      items: SHORTCUT_DEFINITIONS.filter((def) => def.category === category),
    }));
  }, []);

  const topDeckStyle = useMemo(
    () => ({
      height: `${layout.topHeightPct}%`,
    }),
    [layout.topHeightPct],
  );

  const clampedProgress =
    exportProgressPct !== null
      ? Math.max(0, Math.min(100, Math.round(exportProgressPct)))
      : null;

  return (
    <div className="editor-studio flex h-full w-full flex-col overflow-hidden bg-editor-bg text-ink select-none">
      {/* Top Studio Bar (44px) */}
      <header className="flex h-11 min-w-0 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-rule bg-editor-panel-2 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <button
            type="button"
            onClick={onBack}
            className="nowrap-btn inline-flex h-7 items-center gap-1.5 rounded-none border border-rule-2 bg-editor-panel px-2.5 text-xs font-medium text-ink transition-colors hover:bg-editor-panel-3"
            title="Back to Library"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Library</span>
          </button>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={onPrevClip}
              disabled={!hasPrevClip}
              className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-rule bg-editor-panel text-ink-2 transition-colors hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-40"
              title="Previous Clip"
              aria-label="Previous Clip"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onNextClip}
              disabled={!hasNextClip}
              className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-rule bg-editor-panel text-ink-2 transition-colors hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-40"
              title="Next Clip"
              aria-label="Next Clip"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="h-5 w-px shrink-0 bg-rule" aria-hidden="true" />

          {/* Inline Editable Project Name */}
          {isEditingName ? (
            <input
              ref={renameInputRef}
              type="text"
              value={nameDraft}
              maxLength={120}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitRename();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelRename();
                }
              }}
              aria-label="Project Name"
              className="h-7 w-56 rounded-none border border-editor-accent bg-editor-bg px-2 text-xs font-medium text-ink"
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setNameDraft(projectName);
                setIsEditingName(true);
              }}
              className="group inline-flex h-7 min-w-0 max-w-64 items-center gap-1.5 rounded-none border border-transparent px-2 text-xs font-medium text-ink transition-colors hover:border-rule hover:bg-editor-panel-3"
              title="Click to rename project"
            >
              <span className="truncate">{projectName}</span>
              <Pencil
                className="h-3 w-3 shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100"
                aria-hidden="true"
              />
            </button>
          )}

          <div className="flex min-w-0 shrink items-center gap-1.5 border-l border-rule pl-2.5 text-xs text-muted">
            <span className="truncate whitespace-nowrap">{saveStatusText}</span>
            {onSaveProject ? (
              <button
                type="button"
                onClick={onSaveProject}
                className="inline-flex h-6 items-center gap-1 rounded-none border border-rule bg-editor-panel px-2 text-xs text-ink-2 transition-colors hover:border-rule-2 hover:bg-editor-panel-3 hover:text-ink"
                title="Save Project"
              >
                <Save className="h-3 w-3" aria-hidden="true" />
                <span>Save</span>
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-rule bg-editor-panel text-ink-2 transition-colors hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-40"
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-rule bg-editor-panel text-ink-2 transition-colors hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-40"
              title="Redo (Ctrl+Y)"
              aria-label="Redo"
            >
              <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="h-5 w-px shrink-0 bg-rule" aria-hidden="true" />

          <button
            type="button"
            onClick={handleResetLayout}
            className="nowrap-btn inline-flex h-7 items-center gap-1.5 rounded-none border border-rule bg-editor-panel px-2.5 text-xs text-ink-2 transition-colors hover:border-rule-2 hover:bg-editor-panel-3 hover:text-ink"
            title="Reset Studio Pane Layout"
          >
            <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Reset Layout</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setExportModalOpen(false);
              setShortcutsOpen(true);
            }}
            className="nowrap-btn inline-flex h-7 items-center gap-1.5 rounded-none border border-rule bg-editor-panel px-2.5 text-xs text-ink-2 transition-colors hover:border-rule-2 hover:bg-editor-panel-3 hover:text-ink"
            title="Keyboard Shortcuts (Ctrl+/)"
          >
            <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Shortcuts</span>
          </button>

          <button
            type="button"
            onClick={openExportModal}
            className="nowrap-btn inline-flex h-7 items-center gap-1.5 rounded-none bg-editor-accent px-3 text-xs font-semibold text-accent-ink transition-opacity hover:opacity-90"
            title="Export Project (Ctrl+E)"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="tabular-nums">
              {isExporting
                ? clampedProgress !== null
                  ? `Exporting ${clampedProgress}%`
                  : "Exporting..."
                : "Export"}
            </span>
          </button>
        </div>
      </header>

      {/* Main 4-Quadrant Studio Deck */}
      <div
        ref={deckContainerRef}
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-editor-bg"
      >
        {/* Upper 3-Column Deck (Panel 1 | Panel 2 | Panel 3) */}
        <div
          style={topDeckStyle}
          className="flex min-h-[200px] w-full shrink-0 overflow-hidden"
        >
          {/* Panel 1: Asset Tool Panel */}
          <aside
            style={{ width: `${layout.leftWidthPx}px` }}
            className="flex h-full shrink-0 flex-col overflow-hidden bg-editor-panel"
            aria-label="Media and Tools"
          >
            {assetPanel}
          </aside>

          {/* Left Vertical Splitter */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize asset panel"
            onPointerDown={(e) => beginSplitterDrag(e, "left")}
            onDoubleClick={handleResetLayout}
            className="group relative flex h-full w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-editor-bg"
          >
            <div
              className={`h-full w-px transition-colors ${
                activeSplitter === "left"
                  ? "bg-editor-accent"
                  : "bg-rule group-hover:bg-editor-accent-blue"
              }`}
            />
          </div>

          {/* Panel 2: Player Monitor */}
          <main
            className="flex h-full min-w-[320px] flex-1 flex-col overflow-hidden bg-editor-bg"
            aria-label="Player Monitor"
          >
            {playerPanel}
          </main>

          {/* Right Vertical Splitter */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize inspector panel"
            onPointerDown={(e) => beginSplitterDrag(e, "right")}
            onDoubleClick={handleResetLayout}
            className="group relative flex h-full w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-editor-bg"
          >
            <div
              className={`h-full w-px transition-colors ${
                activeSplitter === "right"
                  ? "bg-editor-accent"
                  : "bg-rule group-hover:bg-editor-accent-blue"
              }`}
            />
          </div>

          {/* Panel 3: Details Inspector */}
          <aside
            style={{ width: `${layout.rightWidthPx}px` }}
            className="flex h-full shrink-0 flex-col overflow-hidden bg-editor-panel"
            aria-label="Details Inspector"
          >
            {inspectorPanel}
          </aside>
        </div>

        {/* Horizontal Splitter */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize timeline panel"
          onPointerDown={(e) => beginSplitterDrag(e, "horizontal")}
          onDoubleClick={handleResetLayout}
          className="group relative flex h-1.5 w-full shrink-0 cursor-row-resize items-center justify-center bg-editor-bg"
        >
          <div
            className={`h-px w-full transition-colors ${
              activeSplitter === "horizontal"
                ? "bg-editor-accent"
                : "bg-rule group-hover:bg-editor-accent-blue"
            }`}
          />
        </div>

        {/* Panel 4: Bottom Timeline */}
        <div
          className="flex min-h-[160px] flex-1 flex-col overflow-hidden bg-editor-panel"
          aria-label="Timeline"
        >
          {timelinePanel}
        </div>
      </div>

      {/* Keyboard Shortcuts Modal */}
      {shortcutsOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="studio-shortcuts-title"
          onClick={() => setShortcutsOpen(false)}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-3xl flex-col rounded-none border border-rule-2 bg-editor-panel shadow-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-rule bg-editor-panel-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <Keyboard className="h-4 w-4 text-editor-accent" aria-hidden="true" />
                <h2
                  id="studio-shortcuts-title"
                  className="text-sm font-semibold text-ink"
                >
                  Keyboard Shortcuts
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShortcutsOpen(false)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-rule bg-editor-panel text-ink-2 transition-colors hover:bg-editor-panel-3 hover:text-ink"
                aria-label="Close Shortcuts"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 overflow-y-auto p-4 md:grid-cols-2">
              {groupedShortcuts.map((group) => (
                <div
                  key={group.category}
                  className="rounded-none border border-rule bg-editor-bg p-3"
                >
                  <div className="mb-2 border-b border-rule pb-1.5 text-xs font-semibold text-editor-accent">
                    {group.category}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {group.items.map((item) => (
                      <div
                        key={item.action}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="text-ink-2">{item.label}</span>
                        <kbd className="shrink-0 rounded-none border border-rule-2 bg-editor-panel-2 px-1.5 py-0.5 text-xs font-medium tabular-nums text-ink">
                          {item.keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* Export Modal */}
      {exportModalOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="studio-export-title"
          onClick={() => {
            if (!isExporting) setExportModalOpen(false);
          }}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-y-auto rounded-none border border-rule-2 bg-editor-panel shadow-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-rule bg-editor-panel-2 px-4 py-3">
              <div className="flex items-center gap-3">
                <Download className="h-4 w-4 text-editor-accent" aria-hidden="true" />
                <h2
                  id="studio-export-title"
                  className="text-sm font-semibold text-ink"
                >
                  Export Project
                </h2>
                <span className="border-l border-rule pl-3 text-xs tabular-nums text-muted">
                  Duration {formatDuration(projectDurationSec)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                disabled={isExporting}
                className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-rule bg-editor-panel text-ink-2 transition-colors hover:bg-editor-panel-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                aria-label="Close Export"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {EXPORT_PRESETS.map((preset) => {
                  const active = selectedPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={isExporting}
                      onClick={() => setSelectedPreset(preset.id)}
                      className={`flex flex-col items-start gap-1 rounded-none border p-3 text-left transition-colors ${
                        active
                          ? "border-editor-accent bg-accent-soft"
                          : "border-rule bg-editor-bg hover:border-rule-2 hover:bg-editor-panel-2"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink">
                          {preset.title}
                        </span>
                        <span
                          className={`rounded-none border px-1.5 py-0.5 text-xs ${
                            active
                              ? "border-editor-accent text-editor-accent"
                              : "border-rule text-muted"
                          }`}
                        >
                          {preset.badge}
                        </span>
                      </div>
                      <span className="text-xs text-muted">
                        {preset.description}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col gap-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-ink-2">
                      Videoformat
                    </span>
                    <select
                      value={videoFormat}
                      disabled={isExporting}
                      onChange={(e) =>
                        handleVideoFormatChange(
                          e.target.value as ExportVideoFormat,
                        )
                      }
                      className="h-8 rounded-none border border-rule bg-editor-bg px-2 text-xs text-ink focus:border-editor-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {VIDEO_FORMAT_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-ink-2">
                      Audioformat
                    </span>
                    <select
                      value={audioFormat}
                      disabled={isExporting}
                      onChange={(e) =>
                        setAudioFormat(e.target.value as ExportAudioFormat)
                      }
                      className="h-8 rounded-none border border-rule bg-editor-bg px-2 text-xs text-ink focus:border-editor-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {availableAudioFormats.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <span className="text-[11px] text-muted">
                  Zieldatei:{" "}
                  {videoFormat === "none"
                    ? `.${audioFormat} (Nur Audio)`
                    : `.${videoFormat} (${audioFormat.toUpperCase()})`}
                </span>
              </div>

              {hasInOutRange ? (
                <label className="flex cursor-pointer items-center gap-2 rounded-none border border-rule bg-editor-bg px-3 py-2 text-xs text-ink-2">
                  <input
                    type="checkbox"
                    checked={useInOutRange}
                    disabled={isExporting}
                    onChange={(e) => setUseInOutRange(e.target.checked)}
                    className="h-3.5 w-3.5 accent-editor-accent"
                  />
                  <span>Export In/Out range only</span>
                </label>
              ) : null}

              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-ink-2">
                  Nach dem Export:
                </span>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setReplaceOriginal(false)}
                    className={`flex flex-col items-start gap-0.5 rounded-none border px-3 py-2 text-left transition-colors ${
                      !replaceOriginal
                        ? "border-editor-accent bg-accent-soft"
                        : "border-rule bg-editor-bg hover:border-rule-2 hover:bg-editor-panel-2"
                    }`}
                  >
                    <span className="text-xs font-semibold text-ink">
                      Original behalten
                    </span>
                    <span className="text-xs text-muted">
                      Export zusätzlich speichern
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setReplaceOriginal(true)}
                    className={`flex flex-col items-start gap-0.5 rounded-none border px-3 py-2 text-left transition-colors ${
                      replaceOriginal
                        ? "border-editor-accent bg-accent-soft"
                        : "border-rule bg-editor-bg hover:border-rule-2 hover:bg-editor-panel-2"
                    }`}
                  >
                    <span className="text-xs font-semibold text-ink">
                      Original ersetzen
                    </span>
                    <span className="text-xs text-muted">
                      Löscht den Original-Clip nach erfolgreichem Export
                    </span>
                  </button>
                </div>
              </div>

              {isExporting ? (
                <div className="flex flex-col gap-1.5 rounded-none border border-rule bg-editor-bg p-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-ink-2">Rendering timeline...</span>
                    <span className="tabular-nums text-editor-accent">
                      {clampedProgress !== null ? `${clampedProgress}%` : "Working"}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden bg-editor-panel-3">
                    <div
                      className="h-full bg-editor-accent"
                      style={{
                        width: `${clampedProgress ?? 15}%`,
                      }}
                    />
                  </div>
                </div>
              ) : null}

              {exportError ? (
                <div className="rounded-none border border-error bg-error-soft px-3 py-2 text-xs text-error">
                  {exportError}
                </div>
              ) : null}

              {lastExportFileName && !isExporting ? (
                <div className="flex items-center justify-between gap-3 rounded-none border border-success bg-success-soft px-3 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2 text-success">
                    <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{lastExportFileName}</span>
                  </div>
                  {onRevealLastExport ? (
                    <button
                      type="button"
                      onClick={onRevealLastExport}
                      className="nowrap-btn inline-flex h-6 shrink-0 items-center gap-1 rounded-none border border-rule-2 bg-editor-panel px-2 text-xs text-ink transition-colors hover:bg-editor-panel-3"
                    >
                      <FolderOpen className="h-3 w-3" aria-hidden="true" />
                      <span>Im Ordner anzeigen</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-rule bg-editor-panel-2 px-4 py-3">
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                disabled={isExporting}
                className="inline-flex h-8 items-center rounded-none border border-rule-2 bg-editor-panel px-3 text-xs text-ink transition-colors hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Close
              </button>
              <button
                type="button"
                disabled={isExporting}
                onClick={() =>
                  onStartExport(
                    selectedPreset,
                    useInOutRange,
                    replaceOriginal,
                    videoFormat,
                    audioFormat,
                  )
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-none bg-editor-accent px-4 text-xs font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isExporting ? "Exporting..." : "Start Export"}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
