import {
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Crop,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  computeProjectDuration,
  formatSmpteTimecode,
  parseSmpteTimecode,
  snapToFrame,
} from "../../editor/math";
import type { PlaybackEngine } from "../../editor/playbackEngine";
import type {
  ClipTransform,
  KeyframeMap,
  PreviewMagnification,
  ProjectState,
  StudioAspectRatio,
} from "../../editor/types";
import { TransformOverlay } from "./TransformOverlay";

export interface PlayerMonitorProps {
  project: ProjectState;
  playbackEngine: PlaybackEngine;
  playheadSec: number;
  isPlaying: boolean;
  shuttleRate: number;
  magnification: PreviewMagnification;
  onChangeMagnification: (magnification: PreviewMagnification) => void;
  previewMuted: boolean;
  onTogglePreviewMute: () => void;
  selectedClipIds: readonly string[];
  cropMode?: boolean;
  snappingEnabled?: boolean;
  hiddenClipId?: string | null;
  onSeek: (timeSec: number) => void;
  onStepFrame?: (deltaFrames: number) => void;
  onTogglePlay: () => void;
  onChangeAspectRatio: (aspectRatio: StudioAspectRatio) => void;
  onCaptureSnapshot: () => void | Promise<void>;
  onExitCropMode?: () => void;
  onBeginTransformDrag: (label: string) => void;
  onPreviewTransform: (
    clipId: string,
    nextTransform: ClipTransform,
    nextKeyframes?: KeyframeMap,
  ) => void;
  onCommitTransformDrag: (
    clipId: string,
    finalTransform: ClipTransform,
    finalKeyframes?: KeyframeMap,
  ) => void;
  onCancelTransformDrag: () => void;
  onStartInlineTextEdit: (clipId: string) => void;
  onCommitInlineTextEdit: (clipId: string, newText: string) => void;
  onCancelInlineTextEdit?: (clipId: string) => void;
}

const ASPECT_OPTIONS: ReadonlyArray<{ value: StudioAspectRatio; label: string }> = [
  { value: "original", label: "Original" },
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
  { value: "1:1", label: "1:1" },
  { value: "4:5", label: "4:5" },
  { value: "4:3", label: "4:3" },
];

const MAG_OPTIONS: ReadonlyArray<{ value: string; label: string; parsed: PreviewMagnification }> = [
  { value: "fit", label: "Fit", parsed: "fit" },
  { value: "0.5", label: "50%", parsed: 0.5 },
  { value: "1", label: "100%", parsed: 1 },
  { value: "2", label: "200%", parsed: 2 },
];

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function PlayerMonitor({
  project,
  playbackEngine,
  playheadSec,
  isPlaying,
  shuttleRate,
  magnification,
  onChangeMagnification,
  previewMuted,
  onTogglePreviewMute,
  selectedClipIds,
  cropMode = false,
  snappingEnabled = true,
  hiddenClipId,
  onSeek,
  onStepFrame,
  onTogglePlay,
  onChangeAspectRatio,
  onCaptureSnapshot,
  onExitCropMode,
  onBeginTransformDrag,
  onPreviewTransform,
  onCommitTransformDrag,
  onCancelTransformDrag,
  onStartInlineTextEdit,
  onCommitInlineTextEdit,
  onCancelInlineTextEdit,
}: PlayerMonitorProps) {
  const monitorRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const skipBlurCommitRef = useRef(false);
  const isCapturingRef = useRef(false);

  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 360,
  });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isEditingTc, setIsEditingTc] = useState(false);
  const [tcDraft, setTcDraft] = useState("");
  const [isCapturing, setIsCapturing] = useState(false);
  const [localHiddenClipId, setLocalHiddenClipId] = useState<string | null>(null);

  const fps = project.canvas.fps > 0 ? project.canvas.fps : 60;
  const canvasW = Math.max(2, project.canvas.width);
  const canvasH = Math.max(2, project.canvas.height);
  const projectDurationSec = useMemo(() => computeProjectDuration(project), [project]);
  const formattedTimecode = formatSmpteTimecode(playheadSec, fps);
  const formattedDuration = formatSmpteTimecode(projectDurationSec, fps);

  const effectiveHiddenClipId = hiddenClipId !== undefined ? hiddenClipId : localHiddenClipId;

  // Observe stage viewport size for proportional "fit" scaling
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    };

    updateSize();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        setStageSize({ width, height });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Attach canvas to PlaybackEngine
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    playbackEngine.attachCanvas(canvas);
    return () => {
      playbackEngine.attachCanvas(null);
    };
  }, [playbackEngine]);

  // Keep intrinsic canvas buffer dimensions synced with project canvas settings
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== canvasW || canvas.height !== canvasH) {
      canvas.width = canvasW;
      canvas.height = canvasH;
    }
    playbackEngine.markDirty();
  }, [playbackEngine, canvasW, canvasH]);

  // Track browser fullscreen state
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === monitorRef.current);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const displayDimensions = useMemo(() => {
    if (magnification === "fit") {
      const pad = 24;
      const availW = Math.max(64, stageSize.width - pad);
      const availH = Math.max(64, stageSize.height - pad);
      const scale = Math.max(0.05, Math.min(availW / canvasW, availH / canvasH));
      return {
        width: Math.max(1, Math.round(canvasW * scale)),
        height: Math.max(1, Math.round(canvasH * scale)),
      };
    }
    const numericScale = magnification;
    return {
      width: Math.max(1, Math.round(canvasW * numericScale)),
      height: Math.max(1, Math.round(canvasH * numericScale)),
    };
  }, [magnification, stageSize.width, stageSize.height, canvasW, canvasH]);

  const handleMagnificationChange = (ev: ChangeEvent<HTMLSelectElement>) => {
    const found = MAG_OPTIONS.find((opt) => opt.value === ev.target.value);
    if (found) {
      onChangeMagnification(found.parsed);
    }
  };

  const handleAspectChange = (ev: ChangeEvent<HTMLSelectElement>) => {
    onChangeAspectRatio(ev.target.value as StudioAspectRatio);
  };

  const handleSnapshotClick = async () => {
    if (isCapturingRef.current || isCapturing) return;
    isCapturingRef.current = true;
    setIsCapturing(true);
    try {
      await onCaptureSnapshot();
    } finally {
      isCapturingRef.current = false;
      setIsCapturing(false);
    }
  };

  const handleToggleFullscreen = async () => {
    const container = monitorRef.current;
    if (!container) return;
    try {
      if (document.fullscreenElement === container) {
        await document.exitFullscreen();
      } else if (container.requestFullscreen) {
        await container.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen rejection in restricted contexts
    }
  };

  const handleStep = useCallback(
    (deltaFrames: number) => {
      if (onStepFrame) {
        onStepFrame(deltaFrames);
        return;
      }
      const next = snapToFrame(
        clamp(playheadSec + deltaFrames / fps, 0, projectDurationSec),
        fps,
      );
      onSeek(next);
    },
    [onStepFrame, playheadSec, fps, projectDurationSec, onSeek],
  );

  const handleTimecodeFocus = (ev: FocusEvent<HTMLInputElement>) => {
    skipBlurCommitRef.current = false;
    setIsEditingTc(true);
    setTcDraft(formattedTimecode);
    ev.currentTarget.select();
  };

  const commitTimecodeDraft = () => {
    const parsed = parseSmpteTimecode(tcDraft, fps);
    setIsEditingTc(false);
    if (parsed !== null) {
      const clamped = snapToFrame(clamp(parsed, 0, projectDurationSec), fps);
      onSeek(clamped);
    }
  };

  const handleTimecodeBlur = () => {
    if (skipBlurCommitRef.current) {
      skipBlurCommitRef.current = false;
      return;
    }
    commitTimecodeDraft();
  };

  const handleTimecodeKeyDown = (ev: ReactKeyboardEvent<HTMLInputElement>) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      ev.stopPropagation();
      skipBlurCommitRef.current = true;
      commitTimecodeDraft();
      ev.currentTarget.blur();
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      skipBlurCommitRef.current = true;
      setIsEditingTc(false);
      ev.currentTarget.blur();
      return;
    }
    ev.stopPropagation();
  };

  const handleStartTextEdit = useCallback(
    (clipId: string) => {
      if (hiddenClipId === undefined) {
        setLocalHiddenClipId(clipId);
        playbackEngine.setHiddenClipId(clipId);
      }
      onStartInlineTextEdit(clipId);
    },
    [hiddenClipId, playbackEngine, onStartInlineTextEdit],
  );

  const handleCommitTextEdit = useCallback(
    (clipId: string, newText: string) => {
      if (hiddenClipId === undefined) {
        setLocalHiddenClipId(null);
        playbackEngine.setHiddenClipId(null);
      }
      onCommitInlineTextEdit(clipId, newText);
    },
    [hiddenClipId, playbackEngine, onCommitInlineTextEdit],
  );

  const handleCancelTextEdit = useCallback(
    (clipId: string) => {
      if (hiddenClipId === undefined) {
        setLocalHiddenClipId(null);
        playbackEngine.setHiddenClipId(null);
      }
      if (onCancelInlineTextEdit) {
        onCancelInlineTextEdit(clipId);
      }
    },
    [hiddenClipId, playbackEngine, onCancelInlineTextEdit],
  );

  const showShuttleBadge = shuttleRate !== 0 && shuttleRate !== 1;
  const shuttleLabel = shuttleRate > 0 ? `${shuttleRate}x` : `${shuttleRate}x`;

  return (
    <section
      ref={monitorRef}
      aria-label="Player monitor"
      className="flex h-full min-h-0 flex-col rounded-none border border-rule bg-[var(--color-editor-panel,var(--color-paper))] text-ink select-none"
    >
      {/* Top Monitor Strip (h-9) */}
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-rule bg-[var(--color-editor-panel-2,var(--color-paper-2))] px-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-ink">Player</span>
          <span className="border-l border-rule pl-2 text-[11px] text-muted tabular-nums">
            {canvasW}x{canvasH}
          </span>
          <span className="text-[11px] text-muted tabular-nums">{fps} fps</span>
        </div>

        <div className="flex items-center gap-2">
          {cropMode && (
            <div className="flex items-center gap-1 rounded-none border border-[var(--color-editor-accent-magenta,var(--color-accent))] bg-paper px-2 py-0.5 text-[11px] text-[var(--color-editor-accent-magenta,var(--color-accent))]">
              <Crop className="h-3 w-3" />
              <span>Crop Mode</span>
              {onExitCropMode && (
                <button
                  type="button"
                  onClick={onExitCropMode}
                  aria-label="Exit crop mode"
                  title="Exit Crop Mode (Esc)"
                  className="ml-1 inline-flex items-center rounded-none text-ink hover:text-[var(--color-editor-accent-magenta,var(--color-accent))] transition-colors"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          <select
            aria-label="Preview magnification"
            value={String(magnification)}
            onChange={handleMagnificationChange}
            className="h-6 rounded-none border border-rule-2 bg-paper px-2 text-xs text-ink tabular-nums hover:bg-paper-3 transition-colors"
          >
            {MAG_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleSnapshotClick}
            disabled={isCapturing}
            aria-label="Capture snapshot"
            title="Capture Snapshot"
            className="inline-flex h-6 items-center gap-1.5 rounded-none border border-rule-2 bg-paper px-2 text-xs text-ink hover:bg-paper-3 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Camera className="h-3.5 w-3.5" />
            <span>Snapshot</span>
          </button>
        </div>
      </header>

      {/* Center Canvas Stage */}
      <div
        ref={stageRef}
        className={`relative flex flex-1 min-h-0 min-w-0 bg-[var(--color-editor-bg,var(--color-frame))] ${
          magnification === "fit" ? "overflow-hidden" : "overflow-auto p-3"
        }`}
      >
        <div
          className="relative m-auto shrink-0 border border-rule bg-frame"
          style={{
            width: `${displayDimensions.width}px`,
            height: `${displayDimensions.height}px`,
          }}
        >
          <canvas
            ref={canvasRef}
            className="block h-full w-full"
            aria-label="Video preview canvas"
          />
          <TransformOverlay
            project={project}
            playheadSec={playheadSec}
            selectedClipIds={selectedClipIds}
            displayWidth={displayDimensions.width}
            displayHeight={displayDimensions.height}
            cropMode={cropMode}
            snappingEnabled={snappingEnabled}
            hiddenClipId={effectiveHiddenClipId}
            onBeginTransformDrag={onBeginTransformDrag}
            onPreviewTransform={onPreviewTransform}
            onCommitTransformDrag={onCommitTransformDrag}
            onCancelTransformDrag={onCancelTransformDrag}
            onStartInlineTextEdit={handleStartTextEdit}
            onCommitInlineTextEdit={handleCommitTextEdit}
            onCancelInlineTextEdit={handleCancelTextEdit}
            onExitCropMode={onExitCropMode}
          />
        </div>
      </div>

      {/* Bottom Transport Bar (h-10) */}
      <footer className="flex h-10 shrink-0 items-center justify-between gap-1.5 overflow-hidden border-t border-rule bg-[var(--color-editor-panel-2,var(--color-paper-2))] px-2">
        {/* Left: Editable SMPTE Timecode + Duration */}
        <div className="flex min-w-0 shrink items-center gap-1">
          <input
            type="text"
            aria-label="Playhead SMPTE timecode"
            value={isEditingTc ? tcDraft : formattedTimecode}
            onFocus={handleTimecodeFocus}
            onChange={(e) => setTcDraft(e.target.value)}
            onBlur={handleTimecodeBlur}
            onKeyDown={handleTimecodeKeyDown}
            className="h-6 w-[4.75rem] shrink-0 rounded-none border border-rule bg-paper px-1 text-center text-[11px] font-medium text-[var(--color-editor-accent-blue,var(--color-accent))] tabular-nums hover:border-rule-2 transition-colors"
          />
          <span className="hidden text-xs text-muted xl:inline">/</span>
          <span className="hidden truncate text-[11px] text-muted tabular-nums xl:inline">
            {formattedDuration}
          </span>
        </div>

        {/* Center: Transport Controls + Shuttle Indicator */}
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => onSeek(0)}
            aria-label="Jump to start"
            title="Jump to Start (Home)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-transparent text-ink-2 hover:border-rule hover:bg-paper-3 hover:text-ink transition-colors"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => handleStep(-1)}
            aria-label="Previous frame"
            title="Previous Frame (Left Arrow)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-transparent text-ink-2 hover:border-rule hover:bg-paper-3 hover:text-ink transition-colors"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? "Pause" : "Play"}
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            className="inline-flex h-7 w-8 items-center justify-center rounded-none bg-[var(--color-editor-accent,var(--color-accent))] text-accent-ink hover:opacity-90 transition-opacity"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => handleStep(1)}
            aria-label="Next frame"
            title="Next Frame (Right Arrow)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-transparent text-ink-2 hover:border-rule hover:bg-paper-3 hover:text-ink transition-colors"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onSeek(projectDurationSec)}
            aria-label="Jump to end"
            title="Jump to End (End)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-transparent text-ink-2 hover:border-rule hover:bg-paper-3 hover:text-ink transition-colors"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>

          {showShuttleBadge && (
            <span
              aria-label="Shuttle speed"
              className="ml-1 inline-flex h-5 items-center rounded-none border border-[var(--color-editor-accent-magenta,var(--color-accent))] bg-paper px-1.5 text-[11px] font-medium text-[var(--color-editor-accent-magenta,var(--color-accent))] tabular-nums"
            >
              {shuttleLabel}
            </span>
          )}
        </div>

        {/* Right: Mute Toggle, Aspect Ratio Selector, Fullscreen Toggle */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onTogglePreviewMute}
            aria-label={previewMuted ? "Unmute preview" : "Mute preview"}
            aria-pressed={previewMuted}
            title={previewMuted ? "Unmute Preview" : "Mute Preview"}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-none border transition-colors ${
              previewMuted
                ? "border-[var(--color-editor-accent-magenta,var(--color-accent))] bg-paper text-[var(--color-editor-accent-magenta,var(--color-accent))]"
                : "border-transparent text-ink-2 hover:border-rule hover:bg-paper-3 hover:text-ink"
            }`}
          >
            {previewMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>

          <select
            aria-label="Canvas aspect ratio"
            value={project.canvas.aspectRatio}
            onChange={handleAspectChange}
            className="h-6 rounded-none border border-rule-2 bg-paper px-1.5 text-xs text-ink tabular-nums hover:bg-paper-3 transition-colors"
          >
            {ASPECT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-transparent text-ink-2 hover:border-rule hover:bg-paper-3 hover:text-ink transition-colors"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </footer>
    </section>
  );
}
