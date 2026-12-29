import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  AudioLines,
  Bookmark,
  ChevronDown,
  Crop,
  FlipHorizontal2,
  Group,
  Link2,
  LocateFixed,
  Magnet,
  Maximize2,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Repeat,
  RotateCw,
  ScanLine,
  Scissors,
  Snowflake,
  Trash2,
  Undo2,
  Ungroup,
} from "lucide-react";
import type { CursorMode } from "../../editor/types";

export interface TimelineToolbarProps {
  cursorMode: CursorMode;
  onChangeCursorMode: (mode: CursorMode) => void;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
  onUndo: () => void;
  onRedo: () => void;

  canSplit: boolean;
  canDeleteLeft: boolean;
  canDeleteRight: boolean;
  canDelete: boolean;
  canRippleDelete: boolean;
  canFreeze: boolean;
  canReverse: boolean;
  isReversedActive: boolean;
  isReversingBusy?: boolean;
  reverseDisabledReason?: string;
  canFlipH: boolean;
  isFlipHActive: boolean;
  canRotate90: boolean;
  canCrop: boolean;
  isCropActive: boolean;
  canExtractAudio: boolean;
  canGroup: boolean;
  canUngroup: boolean;

  onSplit: () => void;
  onDeleteLeft: () => void;
  onDeleteRight: () => void;
  onDelete: () => void;
  onRippleDelete: () => void;
  onAddMarker: () => void;
  onFreezeFrame: () => void;
  onToggleReverse: () => void;
  onToggleFlipH: () => void;
  onRotate90: () => void;
  onToggleCrop: () => void;
  onExtractAudio: () => void;
  onGroup: () => void;
  onUngroup: () => void;

  previewAxisEnabled: boolean;
  magnetEnabled: boolean;
  snappingEnabled: boolean;
  linkageEnabled: boolean;
  onTogglePreviewAxis: () => void;
  onToggleMagnet: () => void;
  onToggleSnapping: () => void;
  onToggleLinkage: () => void;

  pixelsPerSecond: number;
  minPps: number;
  maxPps: number;
  onZoomToFit: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onZoomChange: (pps: number) => void;
}

interface ToolbarBtnProps {
  label: string;
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

function ToolbarIconButton({
  label,
  title,
  active = false,
  disabled = false,
  onClick,
  children,
}: ToolbarBtnProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active || undefined}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-7 items-center gap-1 rounded-none border px-1.5 text-xs transition-colors ${
        active
          ? "border-accent bg-accent-soft text-accent"
          : "border-transparent bg-transparent text-ink-2 hover:border-rule hover:bg-paper-3 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

const CURSOR_MODE_LABELS: Record<CursorMode, string> = {
  select: "Select (A)",
  blade: "Blade (B)",
  "select-left": "Select Left Tool",
  "select-right": "Select Right Tool",
};

export function TimelineToolbar(props: TimelineToolbarProps) {
  const [cursorMenuOpen, setCursorMenuOpen] = useState(false);
  const cursorMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!cursorMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        cursorMenuRef.current &&
        !cursorMenuRef.current.contains(e.target as Node)
      ) {
        setCursorMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCursorMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [cursorMenuOpen]);

  const safeMinPps =
    Number.isFinite(props.minPps) && props.minPps > 0 ? props.minPps : 1;
  const safeMaxPps =
    Number.isFinite(props.maxPps) && props.maxPps > safeMinPps
      ? props.maxPps
      : safeMinPps;
  const safePps =
    Number.isFinite(props.pixelsPerSecond) && props.pixelsPerSecond > 0
      ? props.pixelsPerSecond
      : safeMinPps;

  const zoomSliderRatio =
    safeMaxPps > safeMinPps
      ? Math.max(
          0,
          Math.min(
            1,
            Math.log(Math.max(safeMinPps, safePps) / safeMinPps) /
              Math.log(safeMaxPps / safeMinPps),
          ),
        )
      : 0.5;

  const handleSliderInput = (ratio: number) => {
    if (!Number.isFinite(ratio)) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    const nextPps =
      safeMinPps * Math.pow(safeMaxPps / Math.max(0.1, safeMinPps), clamped);
    if (Number.isFinite(nextPps) && nextPps > 0) {
      props.onZoomChange(nextPps);
    }
  };

  return (
    <div
      className="relative flex h-9 shrink-0 items-center justify-between gap-2 border-t border-b border-rule bg-paper-2 px-2.5 select-none"
      role="toolbar"
      aria-label="Timeline Toolbar"
    >
      {/* Left Group: Cursor Mode + Undo / Redo */}
      <div className="flex shrink-0 items-center gap-1">
        <div ref={cursorMenuRef} className="relative flex items-center">
          <button
            type="button"
            title={CURSOR_MODE_LABELS[props.cursorMode]}
            aria-label={CURSOR_MODE_LABELS[props.cursorMode]}
            onClick={() =>
              props.onChangeCursorMode(
                props.cursorMode === "blade" ? "select" : "blade",
              )
            }
            className={`inline-flex h-7 items-center gap-1 rounded-none border px-2 text-xs transition-colors ${
              props.cursorMode !== "select"
                ? "border-accent bg-accent-soft text-accent"
                : "border-rule bg-paper-3 text-ink hover:border-rule-2"
            }`}
          >
            {props.cursorMode === "blade" ? (
              <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <MousePointer2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden xl:inline">
              {props.cursorMode === "blade"
                ? "Blade"
                : props.cursorMode === "select-left"
                  ? "Left"
                  : props.cursorMode === "select-right"
                    ? "Right"
                    : "Select"}
            </span>
          </button>
          <button
            type="button"
            aria-label="Cursor Mode Options"
            aria-expanded={cursorMenuOpen}
            title="Select cursor tool mode"
            onClick={() => setCursorMenuOpen((v) => !v)}
            className="inline-flex h-7 w-5 items-center justify-center rounded-none border border-l-0 border-rule bg-paper-3 text-muted hover:text-ink"
          >
            <ChevronDown className="h-3 w-3" aria-hidden="true" />
          </button>

          {cursorMenuOpen && (
            <div
              className="absolute top-8 left-0 z-50 w-44 border border-rule-2 bg-paper-2 p-1 shadow-card"
              onMouseLeave={() => setCursorMenuOpen(false)}
            >
              {(
                [
                  { id: "select", label: "Select (A)" },
                  { id: "blade", label: "Blade Split (B)" },
                  { id: "select-left", label: "Select Leftward Tool" },
                  { id: "select-right", label: "Select Rightward Tool" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    props.onChangeCursorMode(item.id);
                    setCursorMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-none px-2 py-1.5 text-left text-xs transition-colors ${
                    props.cursorMode === item.id
                      ? "bg-accent-soft text-accent"
                      : "text-ink-2 hover:bg-paper-3 hover:text-ink"
                  }`}
                >
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mx-1 h-4 w-px bg-rule" aria-hidden="true" />

        <ToolbarIconButton
          label="Undo"
          title={
            props.canUndo
              ? `Undo${props.undoLabel ? `: ${props.undoLabel}` : ""} (Ctrl+Z)`
              : "Nothing to undo (Ctrl+Z)"
          }
          disabled={!props.canUndo}
          onClick={props.onUndo}
        >
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Redo"
          title={
            props.canRedo
              ? `Redo${props.redoLabel ? `: ${props.redoLabel}` : ""} (Ctrl+Y)`
              : "Nothing to redo (Ctrl+Y)"
          }
          disabled={!props.canRedo}
          onClick={props.onRedo}
        >
          <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>
      </div>

      {/* Center Group: Edit Actions */}
      <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
        <ToolbarIconButton
          label="Split"
          title={
            props.canSplit
              ? "Split at Playhead (Ctrl+B)"
              : "Move playhead inside an unlocked clip to split (Ctrl+B)"
          }
          disabled={!props.canSplit}
          onClick={props.onSplit}
        >
          <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden 2xl:inline">Split</span>
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Delete Left"
          title={
            props.canDeleteLeft
              ? "Ripple Trim Left of Playhead (Q)"
              : "Place playhead inside a clip to trim left (Q)"
          }
          disabled={!props.canDeleteLeft}
          onClick={props.onDeleteLeft}
        >
          <ArrowLeftToLine className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Delete Right"
          title={
            props.canDeleteRight
              ? "Ripple Trim Right of Playhead (W)"
              : "Place playhead inside a clip to trim right (W)"
          }
          disabled={!props.canDeleteRight}
          onClick={props.onDeleteRight}
        >
          <ArrowRightToLine className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Delete"
          title={
            props.canDelete
              ? "Delete Selected (Del)"
              : "Select a clip or marker to delete (Del)"
          }
          disabled={!props.canDelete}
          onClick={props.onDelete}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Ripple Delete"
          title={
            props.canRippleDelete
              ? "Ripple Delete Selected (Shift+Del)"
              : "Select clip(s) to ripple delete (Shift+Del)"
          }
          disabled={!props.canRippleDelete}
          onClick={props.onRippleDelete}
        >
          <span className="text-[11px] font-medium">Ripple</span>
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Add Marker"
          title="Add Marker at Playhead (M)"
          onClick={props.onAddMarker}
        >
          <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <div className="mx-1 h-4 w-px bg-rule" aria-hidden="true" />

        <ToolbarIconButton
          label="Freeze Frame"
          title={
            props.canFreeze
              ? "Insert Freeze Frame at Playhead"
              : "Place playhead inside a video clip to freeze frame"
          }
          disabled={!props.canFreeze}
          onClick={props.onFreezeFrame}
        >
          <Snowflake className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Reverse"
          title={
            props.reverseDisabledReason ??
            (props.isReversingBusy
              ? "Generating reversed proxy..."
              : props.canReverse
                ? "Reverse Clip Playback (max 120s)"
                : "Select a video or audio clip <= 120s to reverse")
          }
          active={props.isReversedActive}
          disabled={!props.canReverse || Boolean(props.isReversingBusy)}
          onClick={props.onToggleReverse}
        >
          <Repeat
            className={`h-3.5 w-3.5 ${props.isReversingBusy ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Flip Horizontal"
          title={
            props.canFlipH
              ? "Mirror / Flip Horizontal"
              : "Select a visual clip to mirror"
          }
          active={props.isFlipHActive}
          disabled={!props.canFlipH}
          onClick={props.onToggleFlipH}
        >
          <FlipHorizontal2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Rotate 90 Degrees"
          title={
            props.canRotate90
              ? "Rotate 90° Clockwise"
              : "Select a visual clip to rotate"
          }
          disabled={!props.canRotate90}
          onClick={props.onRotate90}
        >
          <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Crop"
          title={
            props.canCrop
              ? "Crop Clip (Ctrl+Shift+C)"
              : "Select a video, image, or freeze clip to crop (Ctrl+Shift+C)"
          }
          active={props.isCropActive}
          disabled={!props.canCrop}
          onClick={props.onToggleCrop}
        >
          <Crop className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Extract Audio"
          title={
            props.canExtractAudio
              ? "Extract Audio to Audio Track (Shift+S)"
              : "Select a video clip with attached audio to extract (Shift+S)"
          }
          disabled={!props.canExtractAudio}
          onClick={props.onExtractAudio}
        >
          <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <div className="mx-1 h-4 w-px bg-rule" aria-hidden="true" />

        <ToolbarIconButton
          label="Group Clips"
          title={
            props.canGroup
              ? "Group Selected Clips (Ctrl+G)"
              : "Select 2+ clips to group (Ctrl+G)"
          }
          disabled={!props.canGroup}
          onClick={props.onGroup}
        >
          <Group className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Ungroup Clips"
          title={
            props.canUngroup
              ? "Ungroup Selected Clips (Ctrl+Shift+G)"
              : "Select a grouped clip to ungroup (Ctrl+Shift+G)"
          }
          disabled={!props.canUngroup}
          onClick={props.onUngroup}
        >
          <Ungroup className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>
      </div>

      {/* Right Group: Behavior Toggles & Zoom */}
      <div className="flex shrink-0 items-center gap-1">
        <ToolbarIconButton
          label="Preview Axis"
          title="Toggle Preview Axis Hover Guide (S)"
          active={props.previewAxisEnabled}
          onClick={props.onTogglePreviewAxis}
        >
          <ScanLine className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Main Track Magnet"
          title="Toggle Main Track V1 Magnet Ripple (P)"
          active={props.magnetEnabled}
          onClick={props.onToggleMagnet}
        >
          <Magnet className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Auto Snapping"
          title="Toggle Auto Snapping (N)"
          active={props.snappingEnabled}
          onClick={props.onToggleSnapping}
        >
          <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Track Linkage"
          title="Toggle Track Linkage (~)"
          active={props.linkageEnabled}
          onClick={props.onToggleLinkage}
        >
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <div className="mx-1 h-4 w-px bg-rule" aria-hidden="true" />

        <ToolbarIconButton
          label="Zoom to Fit"
          title="Zoom to Fit Timeline (Shift+Z)"
          onClick={props.onZoomToFit}
        >
          <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <ToolbarIconButton
          label="Zoom Out"
          title="Zoom Out (Ctrl+-)"
          onClick={props.onZoomOut}
        >
          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <input
          type="range"
          aria-label="Timeline Zoom"
          title={`Zoom: ${Math.round(safePps)} px/s`}
          min={0}
          max={1}
          step={0.01}
          value={zoomSliderRatio}
          onChange={(e) => handleSliderInput(Number(e.target.value))}
          className="h-1 w-20 cursor-pointer accent-accent"
        />

        <ToolbarIconButton
          label="Zoom In"
          title="Zoom In (Ctrl+=)"
          onClick={props.onZoomIn}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarIconButton>
      </div>
    </div>
  );
}
