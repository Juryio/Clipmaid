import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Check, RotateCcw } from "lucide-react";
import { evaluateClipTransform, upsertKeyframe } from "../../editor/keyframes";
import type {
  AnimatableProperty,
  Clip,
  ClipTransform,
  FreezeClip,
  ImageClip,
  KeyframeMap,
  ProjectState,
  SnapGuide,
  TextClip,
  VideoClip,
} from "../../editor/types";
import { computeClipBoundingBox } from "./CanvasCompositor";

export type VisualTransformClip = VideoClip | ImageClip | FreezeClip | TextClip;

export interface TransformOverlayProps {
  project: ProjectState;
  playheadSec: number;
  selectedClipIds: readonly string[];
  displayWidth: number;
  displayHeight: number;
  cropMode?: boolean;
  snappingEnabled?: boolean;
  hiddenClipId?: string | null;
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
  onExitCropMode?: () => void;
}

type ResizeHandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

type DragSession =
  | {
      mode: "move";
      pointerId: number;
      clipId: string;
      localTime: number;
      startClientX: number;
      startClientY: number;
      startTransform: ClipTransform;
      baseTransform: ClipTransform;
      baseKeyframes: KeyframeMap;
      startBboxWidth: number;
      startBboxHeight: number;
      startRotationDeg: number;
      sourceW: number;
      sourceH: number;
      lastTransform: ClipTransform;
      lastKeyframes?: KeyframeMap;
    }
  | {
      mode: "resize";
      handle: ResizeHandleId;
      pointerId: number;
      clipId: string;
      localTime: number;
      startClientX: number;
      startClientY: number;
      startTransform: ClipTransform;
      baseTransform: ClipTransform;
      baseKeyframes: KeyframeMap;
      startBboxWidth: number;
      startBboxHeight: number;
      lastTransform: ClipTransform;
      lastKeyframes?: KeyframeMap;
    }
  | {
      mode: "rotate";
      pointerId: number;
      clipId: string;
      localTime: number;
      centerClientX: number;
      centerClientY: number;
      startPointerAngleDeg: number;
      startTransform: ClipTransform;
      baseTransform: ClipTransform;
      baseKeyframes: KeyframeMap;
      lastTransform: ClipTransform;
      lastKeyframes?: KeyframeMap;
    }
  | {
      mode: "crop";
      handle: ResizeHandleId;
      pointerId: number;
      clipId: string;
      startClientX: number;
      startClientY: number;
      startTransform: ClipTransform;
      baseTransform: ClipTransform;
      startBboxWidth: number;
      startBboxHeight: number;
      lastTransform: ClipTransform;
    };

const MIN_CROP_SIZE = 0.05;
const MIN_SCALE_PCT = 5;
const MAX_SCALE_PCT = 800;
const SNAP_THRESHOLD_SCREEN_PX = 8;
const ROTATION_STEM_PX = 24;

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function normalizeAngleDeg(deg: number): number {
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return Math.round(a * 10) / 10;
}

function isVisualTransformClip(clip: Clip | undefined): clip is VisualTransformClip {
  return (
    Boolean(clip) &&
    (clip!.kind === "video" ||
      clip!.kind === "image" ||
      clip!.kind === "freeze" ||
      clip!.kind === "text")
  );
}

function applyTransformChannelChanges(
  clip: VisualTransformClip,
  baseTransform: ClipTransform,
  baseKeyframes: KeyframeMap,
  localTime: number,
  changes: Partial<
    Record<"positionX" | "positionY" | "scaleX" | "scaleY" | "rotation", number>
  >,
): { nextTransform: ClipTransform; nextKeyframes?: KeyframeMap } {
  const nextTransform: ClipTransform = {
    ...baseTransform,
    crop: { ...baseTransform.crop },
  };
  let nextKeyframes: KeyframeMap | undefined;
  let workingClip: Clip = { ...clip, keyframes: baseKeyframes };

  for (const prop of Object.keys(changes) as Array<
    keyof typeof changes & AnimatableProperty
  >) {
    const val = changes[prop];
    if (val === undefined) continue;
    const list = baseKeyframes[prop];
    if (list && list.length > 0) {
      const existing = list.find((kf) => Math.abs(kf.localTime - localTime) <= 0.02);
      workingClip = upsertKeyframe(
        workingClip,
        prop,
        localTime,
        val,
        existing?.easing ?? "linear",
      );
      nextKeyframes = workingClip.keyframes;
    } else {
      nextTransform[prop] = val;
    }
  }

  return { nextTransform, nextKeyframes };
}

function getHandleCursor(handle: ResizeHandleId, rotationDeg: number): string {
  const baseAngles: Record<ResizeHandleId, number> = {
    n: 0,
    ne: 45,
    e: 90,
    se: 135,
    s: 180,
    sw: 225,
    w: 270,
    nw: 315,
  };
  const angle = (((baseAngles[handle] + rotationDeg) % 180) + 180) % 180;
  if (angle < 22.5 || angle >= 157.5) return "ns-resize";
  if (angle < 67.5) return "nesw-resize";
  if (angle < 112.5) return "ew-resize";
  return "nwse-resize";
}

const RESIZE_HANDLES: ReadonlyArray<{
  id: ResizeHandleId;
  leftPct: number;
  topPct: number;
  signX: -1 | 0 | 1;
  signY: -1 | 0 | 1;
}> = [
  { id: "nw", leftPct: 0, topPct: 0, signX: -1, signY: -1 },
  { id: "n", leftPct: 50, topPct: 0, signX: 0, signY: -1 },
  { id: "ne", leftPct: 100, topPct: 0, signX: 1, signY: -1 },
  { id: "e", leftPct: 100, topPct: 50, signX: 1, signY: 0 },
  { id: "se", leftPct: 100, topPct: 100, signX: 1, signY: 1 },
  { id: "s", leftPct: 50, topPct: 100, signX: 0, signY: 1 },
  { id: "sw", leftPct: 0, topPct: 100, signX: -1, signY: 1 },
  { id: "w", leftPct: 0, topPct: 50, signX: -1, signY: 0 },
];

export function TransformOverlay({
  project,
  playheadSec,
  selectedClipIds,
  displayWidth,
  displayHeight,
  cropMode = false,
  snappingEnabled = true,
  hiddenClipId = null,
  onBeginTransformDrag,
  onPreviewTransform,
  onCommitTransformDrag,
  onCancelTransformDrag,
  onStartInlineTextEdit,
  onCommitInlineTextEdit,
  onCancelInlineTextEdit,
  onExitCropMode,
}: TransformOverlayProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [liveReadout, setLiveReadout] = useState<string | null>(null);
  const [editingTextClipId, setEditingTextClipId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState("");
  const textDraftRef = useRef("");
  const originalTextRef = useRef("");
  const textCancelledRef = useRef(false);
  const textCommittedRef = useRef(false);
  const lastHiddenClipIdRef = useRef<string | null>(hiddenClipId);
  const onCancelTransformDragRef = useRef(onCancelTransformDrag);
  onCancelTransformDragRef.current = onCancelTransformDrag;

  const canvasW = project.canvas.width;
  const canvasH = project.canvas.height;
  const displayScale = canvasW > 0 ? displayWidth / canvasW : 0;

  const activeClip = useMemo((): VisualTransformClip | null => {
    for (const clipId of selectedClipIds) {
      const candidate = project.clips[clipId];
      if (!isVisualTransformClip(candidate)) continue;
      const track = project.tracks[candidate.trackId];
      if (!track || !track.visible || track.locked) continue;
      if (
        playheadSec >= candidate.startTime &&
        playheadSec < candidate.startTime + candidate.duration
      ) {
        return candidate;
      }
    }
    return null;
  }, [project.clips, project.tracks, selectedClipIds, playheadSec]);

  const localTime = activeClip
    ? clamp(playheadSec - activeClip.startTime, 0, activeClip.duration)
    : 0;

  const sourceDims = useMemo(() => {
    if (!activeClip || activeClip.kind === "text") {
      return { width: canvasW, height: canvasH };
    }
    const asset = project.assets[activeClip.assetId];
    return {
      width: asset && asset.width > 0 ? asset.width : canvasW,
      height: asset && asset.height > 0 ? asset.height : canvasH,
    };
  }, [activeClip, project.assets, canvasW, canvasH]);

  const bbox = useMemo(() => {
    if (!activeClip || canvasW <= 0 || canvasH <= 0) return null;
    return computeClipBoundingBox(
      activeClip,
      localTime,
      canvasW,
      canvasH,
      sourceDims.width,
      sourceDims.height,
    );
  }, [activeClip, localTime, canvasW, canvasH, sourceDims.width, sourceDims.height]);

  const evalTransform = useMemo(() => {
    if (!activeClip) return null;
    return evaluateClipTransform(activeClip, localTime);
  }, [activeClip, localTime]);

  const isInlineEditing =
    activeClip?.kind === "text" &&
    (editingTextClipId === activeClip.id || hiddenClipId === activeClip.id);

  // Sync text draft if hiddenClipId is driven externally
  useEffect(() => {
    const prevHiddenClipId = lastHiddenClipIdRef.current;
    lastHiddenClipIdRef.current = hiddenClipId;

    if (
      activeClip?.kind === "text" &&
      hiddenClipId === activeClip.id &&
      editingTextClipId !== activeClip.id
    ) {
      textCancelledRef.current = false;
      textCommittedRef.current = false;
      setEditingTextClipId(activeClip.id);
      setTextDraft(activeClip.style.content);
      textDraftRef.current = activeClip.style.content;
      originalTextRef.current = activeClip.style.content;
    } else if (
      hiddenClipId === null &&
      editingTextClipId !== null &&
      prevHiddenClipId === editingTextClipId
    ) {
      setEditingTextClipId(null);
    }
  }, [activeClip, hiddenClipId, editingTextClipId]);

  useEffect(() => {
    if (isInlineEditing && textareaRef.current) {
      textareaRef.current.focus();
      textareaRef.current.select();
    }
  }, [isInlineEditing]);

  // Commit inline editing cleanly if active clip disappears or crop mode starts
  useEffect(() => {
    if (editingTextClipId && (!activeClip || activeClip.id !== editingTextClipId || cropMode)) {
      if (!textCancelledRef.current && !textCommittedRef.current) {
        textCommittedRef.current = true;
        onCommitInlineTextEdit(editingTextClipId, textDraftRef.current);
      }
      setEditingTextClipId(null);
    }
  }, [activeClip, cropMode, editingTextClipId, onCommitInlineTextEdit]);

  const cancelActiveDrag = useCallback(() => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setSnapGuides([]);
    setLiveReadout(null);
    onCancelTransformDragRef.current();
  }, []);

  // Cancel any active drag transaction on unmount
  useEffect(() => {
    return () => {
      if (dragRef.current) {
        dragRef.current = null;
        onCancelTransformDragRef.current();
      }
    };
  }, []);

  // Cancel any active drag transaction if the active clip is lost or changes
  const activeClipId = activeClip?.id ?? null;
  useEffect(() => {
    if (dragRef.current && dragRef.current.clipId !== activeClipId) {
      dragRef.current = null;
      setSnapGuides([]);
      setLiveReadout(null);
      onCancelTransformDragRef.current();
    }
  }, [activeClipId]);

  // Escape cancels an active drag (or exits crop mode when idle)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      if (dragRef.current) {
        ev.preventDefault();
        ev.stopPropagation();
        cancelActiveDrag();
      } else if (cropMode && onExitCropMode) {
        ev.preventDefault();
        ev.stopPropagation();
        onExitCropMode();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [cancelActiveDrag, cropMode, onExitCropMode]);

  const beginMoveDrag = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (!activeClip || !bbox || !evalTransform || displayScale <= 0) return;
    if (cropMode && activeClip.kind !== "text") return;
    if (ev.button !== 0) return;

    ev.preventDefault();
    ev.stopPropagation();
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore pointer capture failures in non-browser tests
    }

    onBeginTransformDrag("Transform Clip");
    dragRef.current = {
      mode: "move",
      pointerId: ev.pointerId,
      clipId: activeClip.id,
      localTime,
      startClientX: ev.clientX,
      startClientY: ev.clientY,
      startTransform: evalTransform,
      baseTransform: activeClip.transform,
      baseKeyframes: activeClip.keyframes,
      startBboxWidth: bbox.width,
      startBboxHeight: bbox.height,
      startRotationDeg: bbox.rotationDeg,
      sourceW: sourceDims.width,
      sourceH: sourceDims.height,
      lastTransform: activeClip.transform,
      lastKeyframes: undefined,
    };
  };

  const beginResizeDrag = (
    ev: ReactPointerEvent<HTMLButtonElement>,
    handle: ResizeHandleId,
  ) => {
    if (!activeClip || !bbox || !evalTransform || displayScale <= 0) return;
    if (ev.button !== 0) return;

    ev.preventDefault();
    ev.stopPropagation();
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore
    }

    if (cropMode && activeClip.kind !== "text") {
      onBeginTransformDrag("Crop Clip");
      dragRef.current = {
        mode: "crop",
        handle,
        pointerId: ev.pointerId,
        clipId: activeClip.id,
        startClientX: ev.clientX,
        startClientY: ev.clientY,
        startTransform: evalTransform,
        baseTransform: activeClip.transform,
        startBboxWidth: Math.max(1, bbox.width),
        startBboxHeight: Math.max(1, bbox.height),
        lastTransform: activeClip.transform,
      };
      return;
    }

    onBeginTransformDrag("Resize Clip");
    dragRef.current = {
      mode: "resize",
      handle,
      pointerId: ev.pointerId,
      clipId: activeClip.id,
      localTime,
      startClientX: ev.clientX,
      startClientY: ev.clientY,
      startTransform: evalTransform,
      baseTransform: activeClip.transform,
      baseKeyframes: activeClip.keyframes,
      startBboxWidth: Math.max(1, bbox.width),
      startBboxHeight: Math.max(1, bbox.height),
      lastTransform: activeClip.transform,
      lastKeyframes: undefined,
    };
  };

  const beginRotateDrag = (ev: ReactPointerEvent<HTMLButtonElement>) => {
    if (!activeClip || !bbox || !evalTransform || !overlayRef.current) return;
    if (ev.button !== 0) return;

    ev.preventDefault();
    ev.stopPropagation();
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore
    }

    const rect = overlayRef.current.getBoundingClientRect();
    const centerClientX = rect.left + bbox.centerX * displayScale;
    const centerClientY = rect.top + bbox.centerY * displayScale;
    const startPointerAngleDeg =
      (Math.atan2(ev.clientY - centerClientY, ev.clientX - centerClientX) * 180) /
      Math.PI;

    onBeginTransformDrag("Rotate Clip");
    dragRef.current = {
      mode: "rotate",
      pointerId: ev.pointerId,
      clipId: activeClip.id,
      localTime,
      centerClientX,
      centerClientY,
      startPointerAngleDeg,
      startTransform: evalTransform,
      baseTransform: activeClip.transform,
      baseKeyframes: activeClip.keyframes,
      lastTransform: activeClip.transform,
      lastKeyframes: undefined,
    };
    setLiveReadout(`${Math.round(evalTransform.rotation)}°`);
  };

  const handlePointerMove = (ev: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== ev.pointerId) return;
    if (!activeClip || activeClip.id !== drag.clipId || displayScale <= 0) return;

    ev.preventDefault();

    if (drag.mode === "move") {
      const dxCanvas = (ev.clientX - drag.startClientX) / displayScale;
      const dyCanvas = (ev.clientY - drag.startClientY) / displayScale;

      let nextPosX = drag.startTransform.positionX + dxCanvas;
      let nextPosY = drag.startTransform.positionY + dyCanvas;
      const guides: SnapGuide[] = [];

      if (snappingEnabled && !ev.altKey) {
        const tol = Math.max(4, SNAP_THRESHOLD_SCREEN_PX / displayScale);
        const rad = (drag.startRotationDeg * Math.PI) / 180;
        const cos = Math.abs(Math.cos(rad));
        const sin = Math.abs(Math.sin(rad));
        const halfExtX = (drag.startBboxWidth * cos + drag.startBboxHeight * sin) / 2;
        const halfExtY = (drag.startBboxWidth * sin + drag.startBboxHeight * cos) / 2;

        const cx = canvasW / 2 + nextPosX;
        const cy = canvasH / 2 + nextPosY;

        const xCands = [
          { delta: canvasW / 2 - cx, pos: 0.5 },
          { delta: -(cx - halfExtX), pos: 0 },
          { delta: canvasW - (cx + halfExtX), pos: 1 },
        ];
        let bestX: { delta: number; pos: number } | null = null;
        for (const c of xCands) {
          if (Math.abs(c.delta) <= tol && (!bestX || Math.abs(c.delta) < Math.abs(bestX.delta))) {
            bestX = c;
          }
        }
        if (bestX) {
          nextPosX += bestX.delta;
          guides.push({ axis: "canvas-x", position: bestX.pos });
        }

        const yCands = [
          { delta: canvasH / 2 - cy, pos: 0.5 },
          { delta: -(cy - halfExtY), pos: 0 },
          { delta: canvasH - (cy + halfExtY), pos: 1 },
        ];
        let bestY: { delta: number; pos: number } | null = null;
        for (const c of yCands) {
          if (Math.abs(c.delta) <= tol && (!bestY || Math.abs(c.delta) < Math.abs(bestY.delta))) {
            bestY = c;
          }
        }
        if (bestY) {
          nextPosY += bestY.delta;
          guides.push({ axis: "canvas-y", position: bestY.pos });
        }
      }

      nextPosX = round2(nextPosX);
      nextPosY = round2(nextPosY);
      setSnapGuides(guides);
      setLiveReadout(`${Math.round(nextPosX)}, ${Math.round(nextPosY)}`);

      const { nextTransform, nextKeyframes } = applyTransformChannelChanges(
        activeClip,
        drag.baseTransform,
        drag.baseKeyframes,
        drag.localTime,
        { positionX: nextPosX, positionY: nextPosY },
      );
      drag.lastTransform = nextTransform;
      drag.lastKeyframes = nextKeyframes;
      onPreviewTransform(drag.clipId, nextTransform, nextKeyframes);
      return;
    }

    if (drag.mode === "rotate") {
      const currAngleDeg =
        (Math.atan2(ev.clientY - drag.centerClientY, ev.clientX - drag.centerClientX) * 180) /
        Math.PI;
      let nextRotation = drag.startTransform.rotation + (currAngleDeg - drag.startPointerAngleDeg);
      if (ev.shiftKey) {
        nextRotation = Math.round(nextRotation / 45) * 45;
      }
      nextRotation = normalizeAngleDeg(nextRotation);
      setLiveReadout(`${nextRotation}°`);

      const { nextTransform, nextKeyframes } = applyTransformChannelChanges(
        activeClip,
        drag.baseTransform,
        drag.baseKeyframes,
        drag.localTime,
        { rotation: nextRotation },
      );
      drag.lastTransform = nextTransform;
      drag.lastKeyframes = nextKeyframes;
      onPreviewTransform(drag.clipId, nextTransform, nextKeyframes);
      return;
    }

    if (drag.mode === "resize") {
      const dxCanvas = (ev.clientX - drag.startClientX) / displayScale;
      const dyCanvas = (ev.clientY - drag.startClientY) / displayScale;
      const rad = (drag.startTransform.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      const localDx = dxCanvas * cos + dyCanvas * sin;
      const localDy = -dxCanvas * sin + dyCanvas * cos;

      const meta = RESIZE_HANDLES.find((h) => h.id === drag.handle)!;
      const startW = drag.startBboxWidth;
      const startH = drag.startBboxHeight;
      const isCorner = meta.signX !== 0 && meta.signY !== 0;
      const keepUniform = drag.startTransform.uniformScale || ev.shiftKey;
      const fromCenter = ev.altKey;
      const scaleMult = fromCenter ? 2 : 1;

      let nextScaleX = drag.startTransform.scaleX;
      let nextScaleY = drag.startTransform.scaleY;

      if (keepUniform) {
        let ratio = 1;
        if (isCorner) {
          const denom = startW * startW + startH * startH;
          ratio =
            denom > 0
              ? 1 +
                ((meta.signX * localDx * startW + meta.signY * localDy * startH) * scaleMult) /
                  denom
              : 1;
        } else if (meta.signX !== 0) {
          ratio = 1 + (meta.signX * localDx * scaleMult) / startW;
        } else {
          ratio = 1 + (meta.signY * localDy * scaleMult) / startH;
        }
        const safeRatio = Math.max(0.01, ratio);
        const minFactor = Math.max(
          MIN_SCALE_PCT / Math.max(1, drag.startTransform.scaleX),
          MIN_SCALE_PCT / Math.max(1, drag.startTransform.scaleY),
        );
        const maxFactor = Math.min(
          MAX_SCALE_PCT / Math.max(1, drag.startTransform.scaleX),
          MAX_SCALE_PCT / Math.max(1, drag.startTransform.scaleY),
        );
        const clampedFactor = clamp(safeRatio, minFactor, Math.max(minFactor, maxFactor));
        nextScaleX = round2(drag.startTransform.scaleX * clampedFactor);
        nextScaleY = round2(drag.startTransform.scaleY * clampedFactor);
      } else {
        if (meta.signX !== 0) {
          const ratioX = 1 + (meta.signX * localDx * scaleMult) / startW;
          nextScaleX = round2(
            clamp(drag.startTransform.scaleX * Math.max(0.01, ratioX), MIN_SCALE_PCT, MAX_SCALE_PCT),
          );
        }
        if (meta.signY !== 0) {
          const ratioY = 1 + (meta.signY * localDy * scaleMult) / startH;
          nextScaleY = round2(
            clamp(drag.startTransform.scaleY * Math.max(0.01, ratioY), MIN_SCALE_PCT, MAX_SCALE_PCT),
          );
        }
      }

      let nextPosX = drag.startTransform.positionX;
      let nextPosY = drag.startTransform.positionY;

      if (!fromCenter) {
        const newW = startW * (nextScaleX / Math.max(0.01, drag.startTransform.scaleX));
        const newH = startH * (nextScaleY / Math.max(0.01, drag.startTransform.scaleY));
        const dW = newW - startW;
        const dH = newH - startH;
        const shiftLocalX = meta.signX !== 0 ? (meta.signX * dW) / 2 : 0;
        const shiftLocalY = meta.signY !== 0 ? (meta.signY * dH) / 2 : 0;

        nextPosX = round2(drag.startTransform.positionX + (shiftLocalX * cos - shiftLocalY * sin));
        nextPosY = round2(drag.startTransform.positionY + (shiftLocalX * sin + shiftLocalY * cos));
      }

      setLiveReadout(`${Math.round(nextScaleX)}% ${Math.round(nextScaleY)}%`);

      const { nextTransform, nextKeyframes } = applyTransformChannelChanges(
        activeClip,
        drag.baseTransform,
        drag.baseKeyframes,
        drag.localTime,
        {
          scaleX: nextScaleX,
          scaleY: nextScaleY,
          positionX: nextPosX,
          positionY: nextPosY,
        },
      );
      drag.lastTransform = nextTransform;
      drag.lastKeyframes = nextKeyframes;
      onPreviewTransform(drag.clipId, nextTransform, nextKeyframes);
      return;
    }

    if (drag.mode === "crop") {
      const dxCanvas = (ev.clientX - drag.startClientX) / displayScale;
      const dyCanvas = (ev.clientY - drag.startClientY) / displayScale;
      const rad = (drag.startTransform.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      const localDx = dxCanvas * cos + dyCanvas * sin;
      const localDy = -dxCanvas * sin + dyCanvas * cos;

      const meta = RESIZE_HANDLES.find((h) => h.id === drag.handle)!;
      const sc = drag.startTransform.crop;
      const flipH = drag.startTransform.flipH;
      const flipV = drag.startTransform.flipV;

      const effSignX = flipH ? -meta.signX : meta.signX;
      const effSignY = flipV ? -meta.signY : meta.signY;
      const effDx = flipH ? -localDx : localDx;
      const effDy = flipV ? -localDy : localDy;

      const dxNorm = (effDx / drag.startBboxWidth) * sc.width;
      const dyNorm = (effDy / drag.startBboxHeight) * sc.height;

      let left = sc.x;
      let right = sc.x + sc.width;
      let top = sc.y;
      let bottom = sc.y + sc.height;

      if (effSignX < 0) {
        left = clamp(sc.x + dxNorm, 0, right - MIN_CROP_SIZE);
      } else if (effSignX > 0) {
        right = clamp(sc.x + sc.width + dxNorm, left + MIN_CROP_SIZE, 1);
      }

      if (effSignY < 0) {
        top = clamp(sc.y + dyNorm, 0, bottom - MIN_CROP_SIZE);
      } else if (effSignY > 0) {
        bottom = clamp(sc.y + sc.height + dyNorm, top + MIN_CROP_SIZE, 1);
      }

      const nextCrop = {
        x: round2(left),
        y: round2(top),
        width: round2(Math.max(MIN_CROP_SIZE, right - left)),
        height: round2(Math.max(MIN_CROP_SIZE, bottom - top)),
      };

      const nextTransform: ClipTransform = {
        ...drag.baseTransform,
        crop: nextCrop,
      };
      drag.lastTransform = nextTransform;
      setLiveReadout(
        `${Math.round(nextCrop.width * 100)}% x ${Math.round(nextCrop.height * 100)}%`,
      );
      onPreviewTransform(drag.clipId, nextTransform);
    }
  };

  const handlePointerUp = (ev: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== ev.pointerId) return;

    ev.preventDefault();
    ev.stopPropagation();
    try {
      if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      }
    } catch {
      // Ignore
    }

    const { clipId, lastTransform } = drag;
    const lastKeyframes = drag.mode === "crop" ? undefined : drag.lastKeyframes;
    dragRef.current = null;
    setSnapGuides([]);
    setLiveReadout(null);
    onCommitTransformDrag(clipId, lastTransform, lastKeyframes);
  };

  const handlePointerCancel = (ev: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== ev.pointerId) return;
    ev.stopPropagation();
    cancelActiveDrag();
  };

  const handleDoubleClickBox = () => {
    if (!activeClip || activeClip.kind !== "text" || cropMode) return;
    textCancelledRef.current = false;
    textCommittedRef.current = false;
    originalTextRef.current = activeClip.style.content;
    textDraftRef.current = activeClip.style.content;
    setTextDraft(activeClip.style.content);
    setEditingTextClipId(activeClip.id);
    onStartInlineTextEdit(activeClip.id);
  };

  const commitInlineText = () => {
    if (!editingTextClipId) return;
    if (textCancelledRef.current || textCommittedRef.current) return;
    textCommittedRef.current = true;
    const id = editingTextClipId;
    const draft = textDraftRef.current;
    setEditingTextClipId(null);
    onCommitInlineTextEdit(id, draft);
  };

  const cancelInlineText = () => {
    if (!editingTextClipId) return;
    if (textCancelledRef.current || textCommittedRef.current) return;
    textCancelledRef.current = true;
    const id = editingTextClipId;
    setEditingTextClipId(null);
    if (onCancelInlineTextEdit) {
      onCancelInlineTextEdit(id);
    } else {
      onCommitInlineTextEdit(id, originalTextRef.current);
    }
  };

  const handleInlineTextKeyDown = (ev: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      cancelInlineText();
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      ev.stopPropagation();
      commitInlineText();
      return;
    }
    ev.stopPropagation();
  };

  const handleResetCrop = () => {
    if (!activeClip || activeClip.kind === "text") return;
    const resetTransform: ClipTransform = {
      ...activeClip.transform,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    };
    onBeginTransformDrag("Reset Crop");
    onCommitTransformDrag(activeClip.id, resetTransform);
  };

  if (!activeClip || !bbox || displayWidth <= 0 || displayHeight <= 0 || displayScale <= 0) {
    return null;
  }

  const boxLeftPx = bbox.centerX * displayScale;
  const boxTopPx = bbox.centerY * displayScale;
  const boxWidthPx = Math.max(12, bbox.width * displayScale);
  const boxHeightPx = Math.max(12, bbox.height * displayScale);
  const isCropActive = cropMode && activeClip.kind !== "text";

  return (
    <div
      ref={overlayRef}
      className="pointer-events-none absolute inset-0 select-none"
      aria-label="Canvas transform overlay"
    >
      {/* Alignment snap guides (clipped strictly to canvas bounds) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {snapGuides.map((guide, index) => {
          if (guide.axis === "canvas-x") {
            const leftCss =
              guide.position <= 0
                ? "0px"
                : guide.position >= 1
                  ? "calc(100% - 1px)"
                  : `${guide.position * 100}%`;
            return (
              <div
                key={`gx-${index}`}
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--color-editor-accent-blue,var(--color-accent))]"
                style={{ left: leftCss }}
              />
            );
          }
          const topCss =
            guide.position <= 0
              ? "0px"
              : guide.position >= 1
                ? "calc(100% - 1px)"
                : `${guide.position * 100}%`;
          return (
            <div
              key={`gy-${index}`}
              className="pointer-events-none absolute left-0 right-0 h-px bg-[var(--color-editor-accent-blue,var(--color-accent))]"
              style={{ top: topCss }}
            />
          );
        })}
      </div>

      {/* Inline Text Editor */}
      {isInlineEditing && activeClip.kind === "text" ? (
        <div
          className="pointer-events-auto absolute"
          style={{
            left: `${boxLeftPx}px`,
            top: `${boxTopPx}px`,
            width: `${Math.max(120, boxWidthPx + 24)}px`,
            minHeight: `${Math.max(44, boxHeightPx + 12)}px`,
            transform: `translate(-50%, -50%) rotate(${bbox.rotationDeg}deg)`,
          }}
        >
          <textarea
            ref={textareaRef}
            aria-label="Edit text overlay"
            value={textDraft}
            onChange={(e) => {
              textDraftRef.current = e.target.value;
              setTextDraft(e.target.value);
            }}
            onBlur={commitInlineText}
            onKeyDown={handleInlineTextKeyDown}
            rows={Math.max(1, textDraft.split(/\r?\n/).length)}
            className="w-full h-full min-h-[44px] resize-none rounded-none border border-[var(--color-editor-accent-magenta,var(--color-accent))] bg-scrim px-2 py-1 text-overlay-ink"
            style={{
              fontFamily: activeClip.style.fontFamily,
              fontSize: `${Math.max(12, activeClip.style.fontSize * (canvasH / 1080) * displayScale * (bbox.scaleY / 100))}px`,
              fontWeight: activeClip.style.bold ? 700 : 400,
              fontStyle: activeClip.style.italic ? "italic" : "normal",
              textAlign: activeClip.style.align,
              color: activeClip.style.color,
              lineHeight: 1.24,
            }}
          />
        </div>
      ) : (
        /* Interactive Bounding Box */
        <div
          role="region"
          aria-label={isCropActive ? "Clip crop box" : "Clip transform box"}
          onPointerDown={beginMoveDrag}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onDoubleClick={handleDoubleClickBox}
          className={`pointer-events-auto absolute rounded-none ${
            isCropActive
              ? "border border-dashed border-[var(--color-editor-accent-magenta,var(--color-accent))] cursor-default"
              : "border border-[var(--color-editor-accent,var(--color-accent))] cursor-move"
          }`}
          style={{
            left: `${boxLeftPx}px`,
            top: `${boxTopPx}px`,
            width: `${boxWidthPx}px`,
            height: `${boxHeightPx}px`,
            transform: `translate(-50%, -50%) rotate(${bbox.rotationDeg}deg)`,
          }}
        >
          {/* Rotation lollipop handle (transform mode only) */}
          {!isCropActive && (
            <>
              <div
                className="pointer-events-none absolute left-1/2 w-px bg-[var(--color-editor-accent,var(--color-accent))]"
                style={{
                  top: `-${ROTATION_STEM_PX}px`,
                  height: `${ROTATION_STEM_PX}px`,
                  transform: "translateX(-50%)",
                }}
              />
              <button
                type="button"
                aria-label="Rotate clip"
                title="Drag to rotate (Hold Shift to snap 45°)"
                onPointerDown={beginRotateDrag}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerCancel}
                className="absolute left-1/2 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-[var(--color-editor-accent,var(--color-accent))] bg-paper cursor-grab active:cursor-grabbing hover:bg-accent"
                style={{
                  top: `-${ROTATION_STEM_PX + 7}px`,
                  transform: "translateX(-50%)",
                }}
              />
            </>
          )}

          {/* 8 Scale / Crop Handles */}
          {RESIZE_HANDLES.map((handle) => {
            const isCorner = handle.signX !== 0 && handle.signY !== 0;
            const sizeClass = isCropActive
              ? isCorner
                ? "h-3 w-3 bg-[var(--color-editor-accent-magenta,var(--color-accent))] border border-paper"
                : handle.signX === 0
                  ? "h-1.5 w-5 bg-[var(--color-editor-accent-magenta,var(--color-accent))] border border-paper"
                  : "h-5 w-1.5 bg-[var(--color-editor-accent-magenta,var(--color-accent))] border border-paper"
              : isCorner
                ? "h-2.5 w-2.5 border border-[var(--color-editor-accent,var(--color-accent))] bg-paper hover:bg-accent"
                : "h-2 w-2 border border-[var(--color-editor-accent-blue,var(--color-accent))] bg-paper hover:bg-accent";

            return (
              <button
                key={handle.id}
                type="button"
                aria-label={`${isCropActive ? "Crop" : "Resize"} ${handle.id}`}
                onPointerDown={(e) => beginResizeDrag(e, handle.id)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerCancel}
                className={`absolute rounded-none ${sizeClass}`}
                style={{
                  left: `${handle.leftPct}%`,
                  top: `${handle.topPct}%`,
                  transform: "translate(-50%, -50%)",
                  cursor: getHandleCursor(handle.id, bbox.rotationDeg),
                }}
              />
            );
          })}

          {/* Live Readout Pill during active drag */}
          {liveReadout && (
            <div className="pointer-events-none absolute left-1/2 bottom-2 -translate-x-1/2 rounded-none border border-rule bg-scrim px-1.5 py-0.5 text-[11px] font-medium text-overlay-ink tabular-nums whitespace-nowrap">
              {liveReadout}
            </div>
          )}
        </div>
      )}

      {/* Crop Mode Done / Reset Overlay Pill */}
      {isCropActive && (
        <div
          className="pointer-events-auto absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-none border border-[var(--color-editor-accent-magenta,var(--color-accent))] bg-[var(--color-editor-panel,var(--color-paper-2))] px-2.5 py-1 text-xs text-ink shadow-card"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="font-medium text-[var(--color-editor-accent-magenta,var(--color-accent))]">
            Crop
          </span>
          <span className="text-muted tabular-nums border-l border-rule pl-2">
            {Math.round((evalTransform?.crop.width ?? 1) * 100)}% x{" "}
            {Math.round((evalTransform?.crop.height ?? 1) * 100)}%
          </span>
          <button
            type="button"
            onClick={handleResetCrop}
            className="ml-1 inline-flex items-center gap-1 rounded-none border border-rule-2 bg-paper px-2 py-0.5 text-[11px] text-ink hover:bg-paper-3 transition-colors"
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
          {onExitCropMode && (
            <button
              type="button"
              onClick={onExitCropMode}
              className="inline-flex items-center gap-1 rounded-none bg-[var(--color-editor-accent-magenta,var(--color-accent))] px-2 py-0.5 text-[11px] font-medium text-accent-ink hover:opacity-90 transition-opacity"
            >
              <Check className="h-3 w-3" />
              Done
            </button>
          )}
        </div>
      )}
    </div>
  );
}
