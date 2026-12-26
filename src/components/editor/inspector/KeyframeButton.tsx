import {
  type ChangeEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { ChevronLeft, ChevronRight, Diamond } from "lucide-react";
import {
  hasKeyframeAt,
  removeKeyframe,
  sortKeyframes,
  upsertKeyframe,
} from "../../../editor/keyframes";
import type {
  AnimatableProperty,
  Clip,
  EasingMode,
  KeyframeMap,
} from "../../../editor/types";

const EASING_OPTIONS: { value: EasingMode; label: string }[] = [
  { value: "linear", label: "Linear" },
  { value: "ease-in", label: "Ease In" },
  { value: "ease-out", label: "Ease Out" },
  { value: "ease-in-out", label: "Ease In/Out" },
  { value: "step", label: "Step" },
];

const KEYFRAME_EPSILON = 0.02;

function clampLocalTime(clip: Clip, playheadSec: number): number {
  const raw = playheadSec - clip.startTime;
  const maxDur = Math.max(0, clip.duration);
  if (!Number.isFinite(raw)) return 0;
  return Math.min(maxDur, Math.max(0, raw));
}

export interface KeyframeButtonProps {
  clip: Clip;
  property: AnimatableProperty;
  propertyLabel: string;
  playheadSec: number;
  currentValue: number;
  disabled?: boolean;
  onCommitKeyframes: (label: string, nextKeyframes: KeyframeMap) => void;
  onSeekToTime?: (timelineSec: number) => void;
}

export function KeyframeButton({
  clip,
  property,
  propertyLabel,
  playheadSec,
  currentValue,
  disabled = false,
  onCommitKeyframes,
  onSeekToTime,
}: KeyframeButtonProps) {
  const localTime = clampLocalTime(clip, playheadSec);
  const channel = sortKeyframes(clip.keyframes[property] ?? []);
  const isActive = hasKeyframeAt(clip, property, localTime, KEYFRAME_EPSILON);
  const hasOther = channel.length > 0 && !isActive;

  const activeKf = isActive
    ? channel.find((kf) => Math.abs(kf.localTime - localTime) <= KEYFRAME_EPSILON)
    : undefined;

  const prevKf = [...channel]
    .reverse()
    .find((kf) => kf.localTime < localTime - KEYFRAME_EPSILON);
  const nextKf = channel.find(
    (kf) => kf.localTime > localTime + KEYFRAME_EPSILON,
  );

  const handleToggle = () => {
    if (disabled) return;
    if (isActive) {
      const nextClip = removeKeyframe(clip, property, localTime, KEYFRAME_EPSILON);
      onCommitKeyframes(`Keyframe entfernen (${propertyLabel})`, nextClip.keyframes);
    } else {
      const nextClip = upsertKeyframe(
        clip,
        property,
        localTime,
        currentValue,
        "linear",
        KEYFRAME_EPSILON,
      );
      onCommitKeyframes(`Keyframe setzen (${propertyLabel})`, nextClip.keyframes);
    }
  };

  const handleEasingChange = (e: ChangeEvent<HTMLSelectElement>) => {
    if (disabled || !activeKf) return;
    const easing = e.target.value as EasingMode;
    const nextClip = upsertKeyframe(
      clip,
      property,
      activeKf.localTime,
      activeKf.value,
      easing,
      KEYFRAME_EPSILON,
    );
    onCommitKeyframes(`Easing ändern (${propertyLabel})`, nextClip.keyframes);
  };

  return (
    <div className="inline-flex items-center gap-1">
      {channel.length > 0 && onSeekToTime && (
        <button
          type="button"
          disabled={disabled || !prevKf}
          onClick={() => prevKf && onSeekToTime(clip.startTime + prevKf.localTime)}
          title="Vorheriger Keyframe"
          aria-label={`Vorheriger Keyframe für ${propertyLabel}`}
          className="inline-flex h-5 w-4 items-center justify-center rounded-none border border-rule bg-paper text-muted transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft className="h-3 w-3" aria-hidden="true" />
        </button>
      )}

      <button
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        aria-pressed={isActive}
        title={
          isActive
            ? `Keyframe bei ${localTime.toFixed(2)}s entfernen`
            : `Keyframe bei ${localTime.toFixed(2)}s setzen`
        }
        aria-label={`Keyframe ${propertyLabel}`}
        className={`relative inline-flex h-5 w-5 items-center justify-center rounded-none border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
          isActive
            ? "border-accent bg-accent-soft text-accent"
            : hasOther
              ? "border-accent/60 bg-paper text-accent hover:bg-paper-3"
              : "border-rule bg-paper text-muted hover:border-rule-2 hover:text-ink"
        }`}
      >
        <Diamond
          className={`h-2.5 w-2.5 ${isActive ? "fill-current" : ""}`}
          aria-hidden="true"
        />
        {hasOther && (
          <span
            aria-hidden="true"
            className="absolute right-0.5 top-0.5 h-1 w-1 rounded-none bg-accent"
          />
        )}
      </button>

      {channel.length > 0 && onSeekToTime && (
        <button
          type="button"
          disabled={disabled || !nextKf}
          onClick={() => nextKf && onSeekToTime(clip.startTime + nextKf.localTime)}
          title="Nächster Keyframe"
          aria-label={`Nächster Keyframe für ${propertyLabel}`}
          className="inline-flex h-5 w-4 items-center justify-center rounded-none border border-rule bg-paper text-muted transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronRight className="h-3 w-3" aria-hidden="true" />
        </button>
      )}

      {activeKf && (
        <select
          value={activeKf.easing}
          disabled={disabled}
          onChange={handleEasingChange}
          aria-label={`Easing für ${propertyLabel}`}
          className="h-5 rounded-none border border-rule bg-paper px-1 text-[10px] text-ink-2 transition-colors hover:border-rule-2"
        >
          {EASING_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export interface ScrubSliderProps {
  label: string;
  txLabel?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  decimals?: number;
  formatValue?: (val: number) => string;
  disabled?: boolean;
  leadingAction?: ReactNode;
  onBeginTx: (label: string) => void;
  onPreviewChange: (value: number) => void;
  onCommitTx: () => void;
  onCancelTx?: () => void;
}

function clampAndStep(raw: number, min: number, max: number, step: number): number {
  if (!Number.isFinite(raw)) return min;
  const clamped = Math.min(max, Math.max(min, raw));
  if (step <= 0) return clamped;
  const snapped = Math.round((clamped - min) / step) * step + min;
  const precision = Math.max(0, (step.toString().split(".")[1] ?? "").length);
  return Number(Math.min(max, Math.max(min, snapped)).toFixed(precision));
}

export function ScrubSlider({
  label,
  txLabel,
  value,
  min,
  max,
  step = 1,
  unit = "",
  decimals,
  formatValue,
  disabled = false,
  leadingAction,
  onBeginTx,
  onPreviewChange,
  onCommitTx,
  onCancelTx,
}: ScrubSliderProps) {
  const effectiveLabel = txLabel ?? label;
  const txActiveRef = useRef(false);
  const skipBlurCommitRef = useRef(false);
  const onCommitTxRef = useRef(onCommitTx);
  const onCancelTxRef = useRef(onCancelTx);
  const scrubStartRef = useRef<{ x: number; startVal: number } | null>(null);
  const [editingText, setEditingText] = useState<string | null>(null);

  useEffect(() => {
    onCommitTxRef.current = onCommitTx;
    onCancelTxRef.current = onCancelTx;
  }, [onCommitTx, onCancelTx]);

  const safeValue = Number.isFinite(value) ? value : min;
  const inferredDecimals =
    decimals ?? Math.max(0, (step.toString().split(".")[1] ?? "").length);

  const beginTx = () => {
    if (disabled || txActiveRef.current) return;
    txActiveRef.current = true;
    onBeginTx(effectiveLabel);
  };

  const commitTx = () => {
    if (!txActiveRef.current) return;
    txActiveRef.current = false;
    onCommitTxRef.current();
  };

  const cancelTx = () => {
    if (!txActiveRef.current) return;
    txActiveRef.current = false;
    onCancelTxRef.current?.();
  };

  useEffect(() => {
    return () => {
      if (txActiveRef.current) {
        txActiveRef.current = false;
        onCommitTxRef.current();
      }
    };
  }, []);

  const handleRangeChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (!txActiveRef.current) {
      beginTx();
    }
    const next = clampAndStep(Number(e.target.value), min, max, step);
    onPreviewChange(next);
  };

  const handleRangeKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowDown" ||
      e.key === "Home" ||
      e.key === "End" ||
      e.key === "PageUp" ||
      e.key === "PageDown"
    ) {
      beginTx();
    } else if (e.key === "Escape" && txActiveRef.current) {
      txActiveRef.current = false;
      onCancelTx?.();
    }
  };

  const handleLabelPointerDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (disabled || e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture failures
    }
    scrubStartRef.current = { x: e.clientX, startVal: safeValue };
    beginTx();
  };

  const handleLabelPointerMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!scrubStartRef.current || disabled) return;
    const dx = e.clientX - scrubStartRef.current.x;
    const span = max - min;
    const pxRange = 160;
    const delta = (dx / pxRange) * span;
    const next = clampAndStep(scrubStartRef.current.startVal + delta, min, max, step);
    onPreviewChange(next);
  };

  const handleLabelPointerUp = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!scrubStartRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors
      }
    }
    scrubStartRef.current = null;
    commitTx();
  };

  const handleLabelPointerCancel = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!scrubStartRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors
      }
    }
    scrubStartRef.current = null;
    cancelTx();
  };

  const displayText = formatValue
    ? formatValue(safeValue)
    : `${safeValue.toFixed(inferredDecimals)}${unit ? ` ${unit}` : ""}`;

  const handleNumberFocus = () => {
    if (disabled) return;
    skipBlurCommitRef.current = false;
    beginTx();
    setEditingText(String(Number(safeValue.toFixed(inferredDecimals))));
  };

  const handleNumberChange = (e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setEditingText(raw);
    const parsed = Number(raw);
    if (raw.trim() !== "" && Number.isFinite(parsed)) {
      onPreviewChange(clampAndStep(parsed, min, max, step));
    }
  };

  const commitNumberEdit = () => {
    if (editingText !== null) {
      const parsed = Number(editingText);
      if (editingText.trim() !== "" && Number.isFinite(parsed)) {
        onPreviewChange(clampAndStep(parsed, min, max, step));
      }
      setEditingText(null);
    }
    commitTx();
  };

  const handleNumberBlur = () => {
    if (skipBlurCommitRef.current) {
      skipBlurCommitRef.current = false;
      return;
    }
    commitNumberEdit();
  };

  const handleNumberKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      skipBlurCommitRef.current = true;
      commitNumberEdit();
      e.currentTarget.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      skipBlurCommitRef.current = true;
      setEditingText(null);
      cancelTx();
      e.currentTarget.blur();
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {leadingAction}
          <span
            onPointerDown={handleLabelPointerDown}
            onPointerMove={handleLabelPointerMove}
            onPointerUp={handleLabelPointerUp}
            onPointerCancel={handleLabelPointerCancel}
            title={disabled ? undefined : "Ziehen zum Anpassen"}
            className={`truncate text-xs text-ink-2 select-none ${
              disabled ? "opacity-60" : "cursor-ew-resize"
            }`}
          >
            {label}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {editingText !== null ? (
            <input
              type="number"
              value={editingText}
              min={min}
              max={max}
              step={step}
              disabled={disabled}
              autoFocus
              aria-label={`${label} Wert`}
              onChange={handleNumberChange}
              onBlur={handleNumberBlur}
              onKeyDown={handleNumberKeyDown}
              className="h-5 w-16 rounded-none border border-accent bg-paper px-1 text-right text-xs text-ink tabular-nums"
            />
          ) : (
            <button
              type="button"
              disabled={disabled}
              onClick={handleNumberFocus}
              aria-label={`${label} bearbeiten (${displayText})`}
              className="h-5 min-w-[3.5rem] rounded-none border border-rule bg-paper px-1.5 text-right text-xs text-ink tabular-nums transition-colors hover:border-rule-2 hover:bg-paper-3 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {displayText}
            </button>
          )}
        </div>
      </div>

      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, safeValue))}
        disabled={disabled}
        aria-label={label}
        onPointerDown={beginTx}
        onPointerUp={commitTx}
        onPointerCancel={cancelTx}
        onKeyDown={handleRangeKeyDown}
        onKeyUp={commitTx}
        onBlur={commitTx}
        onChange={handleRangeChange}
        className="h-1.5 w-full cursor-pointer rounded-none bg-paper-3 accent-accent disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
}

export function InspectorSection({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2.5 border-b border-rule px-3 py-3 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-ink-2">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
