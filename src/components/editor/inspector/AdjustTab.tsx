import { useEffect, useRef } from "react";
import { RotateCcw } from "lucide-react";
import type { ClipPropertiesPatch } from "../../../editor/commands";
import {
  type AdjustmentClip,
  DEFAULT_CLIP_ADJUSTMENTS,
  type FreezeClip,
  type ImageClip,
  type StudioFilterPresetId,
  type VideoClip,
} from "../../../editor/types";
import { InspectorSection, ScrubSlider } from "./KeyframeButton";

export type AdjustableClip =
  | VideoClip
  | ImageClip
  | FreezeClip
  | AdjustmentClip;

const FILTER_PRESETS: { id: StudioFilterPresetId; label: string }[] = [
  { id: "none", label: "Original" },
  { id: "cinematic", label: "Kino" },
  { id: "vivid", label: "Lebendig" },
  { id: "warm", label: "Warm" },
  { id: "cool", label: "Kühl" },
  { id: "bw", label: "S/W" },
  { id: "vintage", label: "Vintage" },
  { id: "crisp", label: "Crisp" },
];

export interface AdjustTabProps {
  clip: AdjustableClip;
  disabled?: boolean;
  onBeginTx: (label: string) => void;
  onPreviewPatch: (patch: ClipPropertiesPatch) => void;
  onCommitTx: () => void;
  onCancelTx?: () => void;
  onCommitDiscrete: (label: string, patch: ClipPropertiesPatch) => void;
}

export function AdjustTab({
  clip,
  disabled = false,
  onBeginTx,
  onPreviewPatch,
  onCommitTx,
  onCancelTx,
  onCommitDiscrete,
}: AdjustTabProps) {
  const { adjustments } = clip;
  const txActiveRef = useRef(false);
  const onCommitTxRef = useRef(onCommitTx);

  useEffect(() => {
    onCommitTxRef.current = onCommitTx;
  }, [onCommitTx]);

  useEffect(() => {
    return () => {
      if (txActiveRef.current) {
        txActiveRef.current = false;
        onCommitTxRef.current();
      }
    };
  }, []);

  const beginTx = (label: string) => {
    if (disabled || txActiveRef.current) return;
    txActiveRef.current = true;
    onBeginTx(label);
  };

  const commitTx = () => {
    if (!txActiveRef.current) return;
    txActiveRef.current = false;
    onCommitTxRef.current();
  };

  return (
    <div className="divide-y divide-rule">
      {clip.kind === "adjustment" && (
        <InspectorSection title="Anpassungsebene">
          <label className="block text-xs text-muted">
            Bezeichnung
            <input
              type="text"
              value={clip.label}
              disabled={disabled}
              onFocus={() => beginTx("Ebenenname ändern")}
              onChange={(e) => {
                if (!txActiveRef.current) beginTx("Ebenenname ändern");
                onPreviewPatch({ label: e.target.value });
              }}
              onBlur={commitTx}
              className="mt-1 h-8 w-full rounded-none border border-rule-2 bg-paper px-2.5 text-xs text-ink placeholder:text-muted disabled:cursor-not-allowed disabled:opacity-50"
            />
          </label>
        </InspectorSection>
      )}

      <InspectorSection title="Filter-Preset">
        <div
          className="grid grid-cols-2 gap-1.5"
          role="radiogroup"
          aria-label="Filter-Preset"
        >
          {FILTER_PRESETS.map((preset) => {
            const active = adjustments.filterPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled}
                onClick={() =>
                  onCommitDiscrete(`Filter ${preset.label}`, {
                    adjustments: { filterPreset: preset.id },
                  })
                }
                className={`h-7 rounded-none border px-2 text-left text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? "border-accent bg-accent-soft text-ink"
                    : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <ScrubSlider
          label="Filter-Intensität"
          value={Math.round(adjustments.filterIntensity)}
          min={0}
          max={100}
          step={1}
          unit="%"
          disabled={disabled || adjustments.filterPreset === "none"}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) =>
            onPreviewPatch({ adjustments: { filterIntensity: v } })
          }
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />
      </InspectorSection>

      <InspectorSection
        title="Farbkorrektur"
        action={
          <button
            type="button"
            disabled={disabled}
            onClick={() =>
              onCommitDiscrete("Anpassungen zurücksetzen", {
                adjustments: { ...DEFAULT_CLIP_ADJUSTMENTS },
              })
            }
            className="inline-flex items-center gap-1 rounded-none border border-rule bg-paper px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-rule-2 hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Zurücksetzen
          </button>
        }
      >
        <div className="space-y-3">
          <ScrubSlider
            label="Helligkeit"
            value={Math.round(adjustments.brightness)}
            min={-100}
            max={100}
            step={1}
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ adjustments: { brightness: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
          <ScrubSlider
            label="Kontrast"
            value={Math.round(adjustments.contrast)}
            min={-100}
            max={100}
            step={1}
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ adjustments: { contrast: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
          <ScrubSlider
            label="Sättigung"
            value={Math.round(adjustments.saturation)}
            min={-100}
            max={100}
            step={1}
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ adjustments: { saturation: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
          <ScrubSlider
            label="Temperatur"
            value={Math.round(adjustments.temperature)}
            min={-50}
            max={50}
            step={1}
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ adjustments: { temperature: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
          <ScrubSlider
            label="Vignette"
            value={Math.round(adjustments.vignette)}
            min={0}
            max={100}
            step={1}
            unit="%"
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ adjustments: { vignette: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
        </div>
      </InspectorSection>
    </div>
  );
}
