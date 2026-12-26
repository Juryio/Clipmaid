import { useRef } from "react";
import {
  Crop,
  FlipHorizontal2,
  FlipVertical2,
  Lock,
  RotateCcw,
  Unlock,
} from "lucide-react";
import type { ClipPropertiesPatch } from "../../../editor/commands";
import {
  evaluateClipTransform,
  hasKeyframeAt,
  upsertKeyframe,
} from "../../../editor/keyframes";
import {
  type AnimatableProperty,
  type ClipTransform,
  DEFAULT_CLIP_TRANSFORM,
  type FreezeClip,
  type ImageClip,
  type KeyframeMap,
  type TextClip,
  type VideoClip,
} from "../../../editor/types";
import {
  InspectorSection,
  KeyframeButton,
  ScrubSlider,
} from "./KeyframeButton";

export type TransformableClip = VideoClip | ImageClip | FreezeClip | TextClip;

export interface VideoTabProps {
  clip: TransformableClip;
  canvasWidth: number;
  canvasHeight: number;
  playheadSec: number;
  disabled?: boolean;
  isInteractiveCrop?: boolean;
  onToggleInteractiveCrop?: () => void;
  onBeginTx: (label: string) => void;
  onPreviewPatch: (patch: ClipPropertiesPatch) => void;
  onCommitTx: () => void;
  onCancelTx?: () => void;
  onCommitDiscrete: (label: string, patch: ClipPropertiesPatch) => void;
  onSeekToTime?: (timelineSec: number) => void;
}

function clampLocalTime(clip: TransformableClip, playheadSec: number): number {
  const raw = playheadSec - clip.startTime;
  const maxDur = Math.max(0, clip.duration);
  if (!Number.isFinite(raw)) return 0;
  return Math.min(maxDur, Math.max(0, raw));
}

function buildAnimatablePatch(
  clip: TransformableClip,
  prop: Exclude<AnimatableProperty, "volumeDb">,
  nextVal: number,
  localTime: number,
): ClipPropertiesPatch {
  const channel = clip.keyframes[prop];
  if (channel && channel.length > 0) {
    const activeKf = hasKeyframeAt(clip, prop, localTime, 0.02)
      ? channel.find((k) => Math.abs(k.localTime - localTime) <= 0.02)
      : undefined;
    const nextClip = upsertKeyframe(
      clip,
      prop,
      localTime,
      nextVal,
      activeKf?.easing ?? "linear",
      0.02,
    );
    return {
      transform: { [prop]: nextVal },
      keyframes: nextClip.keyframes,
    };
  }
  return {
    transform: { [prop]: nextVal },
  };
}

export function VideoTab({
  clip,
  canvasWidth,
  canvasHeight,
  playheadSec,
  disabled = false,
  isInteractiveCrop = false,
  onToggleInteractiveCrop,
  onBeginTx,
  onPreviewPatch,
  onCommitTx,
  onCancelTx,
  onCommitDiscrete,
  onSeekToTime,
}: VideoTabProps) {
  const localTime = clampLocalTime(clip, playheadSec);
  const evaluated = evaluateClipTransform(clip, localTime);
  const isText = clip.kind === "text";
  const scaleRatioRef = useRef<{ axis: "scaleX" | "scaleY"; ratio: number } | null>(null);

  const posXLimit = Math.max(1920, canvasWidth);
  const posYLimit = Math.max(1080, canvasHeight);

  const handleKeyframesCommit = (label: string, nextKeyframes: KeyframeMap) => {
    onCommitDiscrete(label, { keyframes: nextKeyframes });
  };

  const beginScaleTx = (axis: "scaleX" | "scaleY", label: string) => {
    const otherAxis = axis === "scaleX" ? "scaleY" : "scaleX";
    const axisVal = evaluated[axis];
    const otherVal = evaluated[otherAxis];
    scaleRatioRef.current = {
      axis,
      ratio: axisVal > 0.5 ? otherVal / axisVal : 1,
    };
    onBeginTx(label);
  };

  const commitScaleTx = () => {
    scaleRatioRef.current = null;
    onCommitTx();
  };

  const cancelScaleTx = () => {
    scaleRatioRef.current = null;
    onCancelTx?.();
  };

  const handleScaleChange = (axis: "scaleX" | "scaleY", nextVal: number) => {
    const clamped = Math.min(400, Math.max(10, nextVal));
    if (!clip.transform.uniformScale) {
      onPreviewPatch(buildAnimatablePatch(clip, axis, clamped, localTime));
      return;
    }

    const otherAxis = axis === "scaleX" ? "scaleY" : "scaleX";
    const snap = scaleRatioRef.current;
    const ratio =
      snap && snap.axis === axis
        ? snap.ratio
        : evaluated[axis] > 0.5
          ? evaluated[otherAxis] / evaluated[axis]
          : 1;
    const nextOther = Math.min(400, Math.max(10, Math.round(clamped * ratio)));

    let workingClip: TransformableClip = clip;
    const nextTransform: Partial<ClipTransform> = {
      [axis]: clamped,
      [otherAxis]: nextOther,
    };

    const hasXKf = (clip.keyframes.scaleX?.length ?? 0) > 0;
    const hasYKf = (clip.keyframes.scaleY?.length ?? 0) > 0;
    if (hasXKf || hasYKf) {
      if (hasXKf) {
        const kfX = clip.keyframes.scaleX!.find(
          (k) => Math.abs(k.localTime - localTime) <= 0.02,
        );
        workingClip = upsertKeyframe(
          workingClip,
          "scaleX",
          localTime,
          axis === "scaleX" ? clamped : nextOther,
          kfX?.easing ?? "linear",
          0.02,
        );
      }
      if (hasYKf) {
        const kfY = clip.keyframes.scaleY!.find(
          (k) => Math.abs(k.localTime - localTime) <= 0.02,
        );
        workingClip = upsertKeyframe(
          workingClip,
          "scaleY",
          localTime,
          axis === "scaleY" ? clamped : nextOther,
          kfY?.easing ?? "linear",
          0.02,
        );
      }
      onPreviewPatch({
        transform: nextTransform,
        keyframes: workingClip.keyframes,
      });
    } else {
      onPreviewPatch({ transform: nextTransform });
    }
  };

  const handleCropChange = (
    field: "x" | "y" | "width" | "height",
    rawVal: number,
  ) => {
    const c = clip.transform.crop;
    const minSize = 0.05;
    let nextCrop = { ...c };

    if (field === "x") {
      const nx = Math.min(1 - minSize, Math.max(0, rawVal));
      const nw = Math.min(c.width, 1 - nx);
      nextCrop = { ...c, x: nx, width: Math.max(minSize, nw) };
    } else if (field === "y") {
      const ny = Math.min(1 - minSize, Math.max(0, rawVal));
      const nh = Math.min(c.height, 1 - ny);
      nextCrop = { ...c, y: ny, height: Math.max(minSize, nh) };
    } else if (field === "width") {
      const nw = Math.min(1 - c.x, Math.max(minSize, rawVal));
      nextCrop = { ...c, width: nw };
    } else {
      const nh = Math.min(1 - c.y, Math.max(minSize, rawVal));
      nextCrop = { ...c, height: nh };
    }

    onPreviewPatch({
      transform: {
        crop: {
          x: Number(nextCrop.x.toFixed(3)),
          y: Number(nextCrop.y.toFixed(3)),
          width: Number(nextCrop.width.toFixed(3)),
          height: Number(nextCrop.height.toFixed(3)),
        },
      },
    });
  };

  const handleResetTransform = () => {
    const remainingKeyframes: KeyframeMap = {};
    if (clip.keyframes.volumeDb && clip.keyframes.volumeDb.length > 0) {
      remainingKeyframes.volumeDb = clip.keyframes.volumeDb;
    }
    onCommitDiscrete("Transformation zurücksetzen", {
      transform: {
        ...DEFAULT_CLIP_TRANSFORM,
        crop: { ...DEFAULT_CLIP_TRANSFORM.crop },
      },
      keyframes: remainingKeyframes,
    });
  };

  const kfBtn = (prop: Exclude<AnimatableProperty, "volumeDb">, label: string, val: number) => (
    <KeyframeButton
      clip={clip}
      property={prop}
      propertyLabel={label}
      playheadSec={playheadSec}
      currentValue={val}
      disabled={disabled}
      onCommitKeyframes={handleKeyframesCommit}
      onSeekToTime={onSeekToTime}
    />
  );

  return (
    <div className="divide-y divide-rule">
      <InspectorSection
        title="Transformation"
        action={
          <button
            type="button"
            disabled={disabled}
            onClick={handleResetTransform}
            title="Transformation zurücksetzen"
            className="inline-flex items-center gap-1 rounded-none border border-rule bg-paper px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-rule-2 hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Zurücksetzen
          </button>
        }
      >
        <ScrubSlider
          label="Position X"
          value={Math.round(evaluated.positionX)}
          min={-posXLimit}
          max={posXLimit}
          step={1}
          unit="px"
          disabled={disabled}
          leadingAction={kfBtn("positionX", "Position X", evaluated.positionX)}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) =>
            onPreviewPatch(buildAnimatablePatch(clip, "positionX", v, localTime))
          }
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />

        <ScrubSlider
          label="Position Y"
          value={Math.round(evaluated.positionY)}
          min={-posYLimit}
          max={posYLimit}
          step={1}
          unit="px"
          disabled={disabled}
          leadingAction={kfBtn("positionY", "Position Y", evaluated.positionY)}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) =>
            onPreviewPatch(buildAnimatablePatch(clip, "positionY", v, localTime))
          }
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />

        <div className="space-y-2 border-t border-rule pt-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted">
              Skalierung
            </span>
            <button
              type="button"
              disabled={disabled}
              aria-pressed={clip.transform.uniformScale}
              onClick={() =>
                onCommitDiscrete("Seitenverhältnis sperren", {
                  transform: { uniformScale: !clip.transform.uniformScale },
                })
              }
              className={`inline-flex items-center gap-1 rounded-none border px-2 py-0.5 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                clip.transform.uniformScale
                  ? "border-accent bg-accent-soft text-ink"
                  : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
              }`}
            >
              {clip.transform.uniformScale ? (
                <Lock className="h-3 w-3 text-accent" aria-hidden="true" />
              ) : (
                <Unlock className="h-3 w-3" aria-hidden="true" />
              )}
              Gleichmäßig
            </button>
          </div>

          <ScrubSlider
            label="Skalierung X"
            value={Math.round(evaluated.scaleX)}
            min={10}
            max={400}
            step={1}
            unit="%"
            disabled={disabled}
            leadingAction={kfBtn("scaleX", "Skalierung X", evaluated.scaleX)}
            onBeginTx={(label) => beginScaleTx("scaleX", label)}
            onPreviewChange={(v) => handleScaleChange("scaleX", v)}
            onCommitTx={commitScaleTx}
            onCancelTx={cancelScaleTx}
          />

          <ScrubSlider
            label="Skalierung Y"
            value={Math.round(evaluated.scaleY)}
            min={10}
            max={400}
            step={1}
            unit="%"
            disabled={disabled}
            leadingAction={kfBtn("scaleY", "Skalierung Y", evaluated.scaleY)}
            onBeginTx={(label) => beginScaleTx("scaleY", label)}
            onPreviewChange={(v) => handleScaleChange("scaleY", v)}
            onCommitTx={commitScaleTx}
            onCancelTx={cancelScaleTx}
          />
        </div>

        <div className="space-y-2.5 border-t border-rule pt-2">
          <ScrubSlider
            label="Rotation"
            value={Number(evaluated.rotation.toFixed(1))}
            min={-360}
            max={360}
            step={0.5}
            decimals={1}
            unit="°"
            disabled={disabled}
            leadingAction={kfBtn("rotation", "Rotation", evaluated.rotation)}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch(buildAnimatablePatch(clip, "rotation", v, localTime))
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />

          <ScrubSlider
            label="Deckkraft"
            value={Math.round(evaluated.opacity)}
            min={0}
            max={100}
            step={1}
            unit="%"
            disabled={disabled}
            leadingAction={kfBtn("opacity", "Deckkraft", evaluated.opacity)}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch(buildAnimatablePatch(clip, "opacity", v, localTime))
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
        </div>

        {!isText && (
          <div className="grid grid-cols-2 gap-1.5 pt-1">
            <button
              type="button"
              disabled={disabled}
              aria-pressed={clip.transform.flipH}
              onClick={() =>
                onCommitDiscrete("Horizontal spiegeln", {
                  transform: { flipH: !clip.transform.flipH },
                })
              }
              className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-none border px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                clip.transform.flipH
                  ? "border-accent bg-accent-soft text-ink"
                  : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
              }`}
            >
              <FlipHorizontal2 className="h-3.5 w-3.5" aria-hidden="true" />
              Spiegeln H
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-pressed={clip.transform.flipV}
              onClick={() =>
                onCommitDiscrete("Vertikal spiegeln", {
                  transform: { flipV: !clip.transform.flipV },
                })
              }
              className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-none border px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                clip.transform.flipV
                  ? "border-accent bg-accent-soft text-ink"
                  : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
              }`}
            >
              <FlipVertical2 className="h-3.5 w-3.5" aria-hidden="true" />
              Spiegeln V
            </button>
          </div>
        )}
      </InspectorSection>

      {!isText && (
        <InspectorSection
          title="Zuschnitt"
          action={
            onToggleInteractiveCrop ? (
              <button
                type="button"
                disabled={disabled}
                aria-pressed={isInteractiveCrop}
                onClick={onToggleInteractiveCrop}
                className={`inline-flex items-center gap-1 rounded-none border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  isInteractiveCrop
                    ? "border-accent bg-accent text-accent-ink"
                    : "border-rule bg-paper text-ink-2 hover:border-rule-2 hover:bg-paper-3 hover:text-ink"
                }`}
              >
                <Crop className="h-3 w-3" aria-hidden="true" />
                {isInteractiveCrop ? "Zuschnitt aktiv" : "Interaktiver Zuschnitt"}
              </button>
            ) : null
          }
        >
          <div className="grid grid-cols-2 gap-x-2.5 gap-y-2">
            <ScrubSlider
              label="Crop X"
              value={clip.transform.crop.x}
              min={0}
              max={0.95}
              step={0.01}
              decimals={2}
              disabled={disabled}
              onBeginTx={onBeginTx}
              onPreviewChange={(v) => handleCropChange("x", v)}
              onCommitTx={onCommitTx}
              onCancelTx={onCancelTx}
            />
            <ScrubSlider
              label="Crop Y"
              value={clip.transform.crop.y}
              min={0}
              max={0.95}
              step={0.01}
              decimals={2}
              disabled={disabled}
              onBeginTx={onBeginTx}
              onPreviewChange={(v) => handleCropChange("y", v)}
              onCommitTx={onCommitTx}
              onCancelTx={onCancelTx}
            />
            <ScrubSlider
              label="Crop W"
              value={clip.transform.crop.width}
              min={0.05}
              max={Math.max(0.05, Number((1 - clip.transform.crop.x).toFixed(2)))}
              step={0.01}
              decimals={2}
              disabled={disabled}
              onBeginTx={onBeginTx}
              onPreviewChange={(v) => handleCropChange("width", v)}
              onCommitTx={onCommitTx}
              onCancelTx={onCancelTx}
            />
            <ScrubSlider
              label="Crop H"
              value={clip.transform.crop.height}
              min={0.05}
              max={Math.max(0.05, Number((1 - clip.transform.crop.y).toFixed(2)))}
              step={0.01}
              decimals={2}
              disabled={disabled}
              onBeginTx={onBeginTx}
              onPreviewChange={(v) => handleCropChange("height", v)}
              onCommitTx={onCommitTx}
              onCancelTx={onCancelTx}
            />
          </div>
        </InspectorSection>
      )}
    </div>
  );
}
