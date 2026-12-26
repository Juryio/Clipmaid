import { Layers, Trash2 } from "lucide-react";
import { clampTransitionDuration } from "../../../editor/math";
import type {
  Clip,
  StudioTransitionType,
  Transition,
} from "../../../editor/types";
import { InspectorSection, ScrubSlider } from "./KeyframeButton";

const TRANSITION_TYPES: { id: StudioTransitionType; label: string }[] = [
  { id: "dissolve", label: "Cross Dissolve" },
  { id: "fadeblack", label: "Schwarzblende" },
  { id: "slideleft", label: "Slide Links" },
  { id: "slideright", label: "Slide Rechts" },
  { id: "slideup", label: "Slide Hoch" },
  { id: "slidedown", label: "Slide Runter" },
  { id: "zoomin", label: "Zoom In" },
];

export interface TransitionTabProps {
  transition: Transition;
  leftClip?: Clip;
  rightClip?: Clip;
  canApplyToAllV1: boolean;
  disabled?: boolean;
  onBeginTx: (label: string) => void;
  onPreviewDuration: (durationSec: number) => void;
  onCommitTx: () => void;
  onCancelTx?: () => void;
  onChangeType: (type: StudioTransitionType) => void;
  onApplyToAllV1: () => void;
  onRemoveTransition: () => void;
}

export function TransitionTab({
  transition,
  leftClip,
  rightClip,
  canApplyToAllV1,
  disabled = false,
  onBeginTx,
  onPreviewDuration,
  onCommitTx,
  onCancelTx,
  onChangeType,
  onApplyToAllV1,
  onRemoveTransition,
}: TransitionTabProps) {
  const rawMax =
    leftClip && rightClip
      ? 0.45 * Math.min(leftClip.duration, rightClip.duration)
      : 2.0;
  const maxDuration = Math.max(0, Number(rawMax.toFixed(2)));
  const minDuration = maxDuration <= 0 ? 0 : Math.min(0.05, maxDuration);
  const clampedValue =
    leftClip && rightClip
      ? clampTransitionDuration(transition.durationSec, leftClip, rightClip)
      : Math.min(maxDuration, Math.max(minDuration, transition.durationSec));

  return (
    <div className="divide-y divide-rule">
      <InspectorSection title="Übergangstyp">
        <div
          className="grid grid-cols-2 gap-1.5"
          role="radiogroup"
          aria-label="Übergangstyp"
        >
          {TRANSITION_TYPES.map((opt) => {
            const active = transition.type === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled}
                onClick={() => onChangeType(opt.id)}
                className={`h-8 rounded-none border px-2 text-left text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? "border-accent bg-accent-soft text-ink"
                    : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </InspectorSection>

      <InspectorSection title="Dauer">
        <ScrubSlider
          label="Übergangsdauer"
          value={Number(clampedValue.toFixed(2))}
          min={minDuration}
          max={maxDuration}
          step={0.05}
          decimals={2}
          unit="s"
          disabled={disabled}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) => {
            const safeVal =
              leftClip && rightClip
                ? clampTransitionDuration(v, leftClip, rightClip)
                : v;
            onPreviewDuration(safeVal);
          }}
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />
        <p className="text-[11px] text-muted tabular-nums">
          Maximal zulässig: {maxDuration.toFixed(2)} s
        </p>
      </InspectorSection>

      <InspectorSection title="Aktionen">
        <div className="space-y-2">
          <button
            type="button"
            disabled={disabled || !canApplyToAllV1}
            onClick={onApplyToAllV1}
            className="flex h-8 w-full items-center justify-center gap-1.5 rounded-none border border-rule-2 bg-paper px-3 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Auf alle V1-Schnitte anwenden
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={onRemoveTransition}
            className="flex h-8 w-full items-center justify-center gap-1.5 rounded-none border border-error bg-error-soft px-3 text-xs font-medium text-error transition-colors hover:bg-error hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Übergang entfernen
          </button>
        </div>
      </InspectorSection>
    </div>
  );
}
