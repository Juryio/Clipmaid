import { useEffect, useRef } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
} from "lucide-react";
import type { ClipPropertiesPatch } from "../../../editor/commands";
import type {
  TextAnimationPreset,
  TextClip,
  TextStyle,
} from "../../../editor/types";
import { InspectorSection, ScrubSlider } from "./KeyframeButton";

const FONT_FAMILIES: TextStyle["fontFamily"][] = [
  "Segoe UI",
  "Bahnschrift",
  "Cascadia Code",
  "Georgia",
  "Impact",
];

// User video-content color swatches exported into rendered text overlays
const TEXT_COLOR_SWATCHES = [
  "#FFFFFF",
  "#000000",
  "#A855F7",
  "#3B82F6",
  "#EC4899",
  "#22D3EE",
  "#FACC15",
  "#EF4444",
] as const;

const ANIMATION_OPTIONS: { value: TextAnimationPreset; label: string }[] = [
  { value: "none", label: "Keine" },
  { value: "fade", label: "Einblenden" },
  { value: "slide-up", label: "Slide Hoch" },
  { value: "slide-down", label: "Slide Runter" },
  { value: "scale-up", label: "Scale Up" },
];

export interface TextTabProps {
  clip: TextClip;
  disabled?: boolean;
  onBeginTx: (label: string) => void;
  onPreviewPatch: (patch: ClipPropertiesPatch) => void;
  onCommitTx: () => void;
  onCancelTx?: () => void;
  onCommitDiscrete: (label: string, patch: ClipPropertiesPatch) => void;
}

export function TextTab({
  clip,
  disabled = false,
  onBeginTx,
  onPreviewPatch,
  onCommitTx,
  onCancelTx,
  onCommitDiscrete,
}: TextTabProps) {
  const { style } = clip;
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
      <InspectorSection title="Inhalt">
        <textarea
          rows={3}
          value={style.content}
          disabled={disabled}
          aria-label="Textinhalt"
          placeholder="Text eingeben"
          onFocus={() => beginTx("Textinhalt bearbeiten")}
          onChange={(e) => {
            if (!txActiveRef.current) beginTx("Textinhalt bearbeiten");
            onPreviewPatch({ style: { content: e.target.value } });
          }}
          onBlur={commitTx}
          className="w-full resize-y rounded-none border border-rule-2 bg-paper px-2.5 py-2 text-xs text-ink placeholder:text-muted disabled:cursor-not-allowed disabled:opacity-50"
        />
      </InspectorSection>

      <InspectorSection title="Typografie">
        <label className="block text-xs text-muted">
          Schriftart
          <select
            value={style.fontFamily}
            disabled={disabled}
            onChange={(e) =>
              onCommitDiscrete("Schriftart ändern", {
                style: {
                  fontFamily: e.target.value as TextStyle["fontFamily"],
                },
              })
            }
            className="mt-1 h-8 w-full rounded-none border border-rule-2 bg-paper px-2 text-xs text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            {FONT_FAMILIES.map((font) => (
              <option key={font} value={font}>
                {font}
              </option>
            ))}
          </select>
        </label>

        <ScrubSlider
          label="Schriftgröße"
          value={Math.round(style.fontSize)}
          min={16}
          max={180}
          step={1}
          unit="px"
          disabled={disabled}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) => onPreviewPatch({ style: { fontSize: v } })}
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              aria-pressed={style.bold}
              aria-label="Fett"
              title="Fett"
              onClick={() =>
                onCommitDiscrete("Fett umschalten", {
                  style: { bold: !style.bold },
                })
              }
              className={`inline-flex h-7 w-8 items-center justify-center rounded-none border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                style.bold
                  ? "border-accent bg-accent-soft text-ink"
                  : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
              }`}
            >
              <Bold className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-pressed={style.italic}
              aria-label="Kursiv"
              title="Kursiv"
              onClick={() =>
                onCommitDiscrete("Kursiv umschalten", {
                  style: { italic: !style.italic },
                })
              }
              className={`inline-flex h-7 w-8 items-center justify-center rounded-none border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                style.italic
                  ? "border-accent bg-accent-soft text-ink"
                  : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
              }`}
            >
              <Italic className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div
            className="flex items-center gap-1"
            role="radiogroup"
            aria-label="Textausrichtung"
          >
            {(
              [
                { value: "left", label: "Linksbündig", Icon: AlignLeft },
                { value: "center", label: "Zentriert", Icon: AlignCenter },
                { value: "right", label: "Rechtsbündig", Icon: AlignRight },
              ] as const
            ).map(({ value, label, Icon }) => {
              const active = style.align === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={label}
                  title={label}
                  disabled={disabled}
                  onClick={() =>
                    onCommitDiscrete(`Ausrichtung ${label}`, {
                      style: { align: value },
                    })
                  }
                  className={`inline-flex h-7 w-8 items-center justify-center rounded-none border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    active
                      ? "border-accent bg-accent-soft text-ink"
                      : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-ink-2">Textfarbe</span>
            <input
              type="color"
              value={style.color}
              disabled={disabled}
              aria-label="Textfarbe wählen"
              onFocus={() => beginTx("Textfarbe ändern")}
              onChange={(e) => {
                if (!txActiveRef.current) beginTx("Textfarbe ändern");
                onPreviewPatch({ style: { color: e.target.value } });
              }}
              onBlur={commitTx}
              className="h-6 w-9 cursor-pointer rounded-none border border-rule-2 bg-paper p-0.5 disabled:cursor-not-allowed disabled:opacity-50"
            />
          </div>
          <div className="grid grid-cols-8 gap-1">
            {TEXT_COLOR_SWATCHES.map((swatch) => {
              const active = style.color.toUpperCase() === swatch;
              return (
                <button
                  key={swatch}
                  type="button"
                  disabled={disabled}
                  aria-label={`Textfarbe ${swatch}`}
                  onClick={() =>
                    onCommitDiscrete("Textfarbe wählen", {
                      style: { color: swatch },
                    })
                  }
                  style={{ backgroundColor: swatch }}
                  className={`h-5 w-full rounded-none border transition-transform disabled:cursor-not-allowed disabled:opacity-50 ${
                    active ? "border-accent ring-1 ring-accent" : "border-rule-2"
                  }`}
                />
              );
            })}
          </div>
        </div>
      </InspectorSection>

      <InspectorSection title="Kontur">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-2">Konturfarbe</span>
          <input
            type="color"
            value={style.outlineColor}
            disabled={disabled}
            aria-label="Konturfarbe wählen"
            onFocus={() => beginTx("Konturfarbe ändern")}
            onChange={(e) => {
              if (!txActiveRef.current) beginTx("Konturfarbe ändern");
              onPreviewPatch({ style: { outlineColor: e.target.value } });
            }}
            onBlur={commitTx}
            className="h-6 w-9 cursor-pointer rounded-none border border-rule-2 bg-paper p-0.5 disabled:cursor-not-allowed disabled:opacity-50"
          />
        </div>

        <ScrubSlider
          label="Konturstärke"
          value={Number(style.outlineWidth.toFixed(1))}
          min={0}
          max={12}
          step={0.5}
          decimals={1}
          unit="px"
          disabled={disabled}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) =>
            onPreviewPatch({ style: { outlineWidth: v } })
          }
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />
      </InspectorSection>

      <InspectorSection title="Hintergrundbox">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-2">Boxfarbe</span>
          <input
            type="color"
            value={style.bgColor}
            disabled={disabled}
            aria-label="Hintergrundbox-Farbe wählen"
            onFocus={() => beginTx("Boxfarbe ändern")}
            onChange={(e) => {
              if (!txActiveRef.current) beginTx("Boxfarbe ändern");
              onPreviewPatch({ style: { bgColor: e.target.value } });
            }}
            onBlur={commitTx}
            className="h-6 w-9 cursor-pointer rounded-none border border-rule-2 bg-paper p-0.5 disabled:cursor-not-allowed disabled:opacity-50"
          />
        </div>

        <ScrubSlider
          label="Box-Deckkraft"
          value={Math.round(style.bgOpacity * 100)}
          min={0}
          max={100}
          step={1}
          unit="%"
          disabled={disabled}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) =>
            onPreviewPatch({ style: { bgOpacity: Number((v / 100).toFixed(2)) } })
          }
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />

        <div className="space-y-2.5">
          <ScrubSlider
            label="Innenabstand"
            value={Math.round(style.bgPadding)}
            min={0}
            max={32}
            step={1}
            unit="px"
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ style: { bgPadding: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
          <ScrubSlider
            label="Eckenradius"
            value={Math.round(style.bgRadius)}
            min={0}
            max={24}
            step={1}
            unit="px"
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ style: { bgRadius: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Schatten">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-2">Schattenfarbe</span>
          <input
            type="color"
            value={style.shadowColor}
            disabled={disabled}
            aria-label="Schattenfarbe wählen"
            onFocus={() => beginTx("Schattenfarbe ändern")}
            onChange={(e) => {
              if (!txActiveRef.current) beginTx("Schattenfarbe ändern");
              onPreviewPatch({ style: { shadowColor: e.target.value } });
            }}
            onBlur={commitTx}
            className="h-6 w-9 cursor-pointer rounded-none border border-rule-2 bg-paper p-0.5 disabled:cursor-not-allowed disabled:opacity-50"
          />
        </div>

        <ScrubSlider
          label="Weichzeichnung"
          value={Math.round(style.shadowBlur)}
          min={0}
          max={24}
          step={1}
          unit="px"
          disabled={disabled}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) => onPreviewPatch({ style: { shadowBlur: v } })}
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />

        <div className="space-y-2.5">
          <ScrubSlider
            label="Versatz X"
            value={Math.round(style.shadowOffsetX)}
            min={-24}
            max={24}
            step={1}
            unit="px"
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ style: { shadowOffsetX: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
          <ScrubSlider
            label="Versatz Y"
            value={Math.round(style.shadowOffsetY)}
            min={-24}
            max={24}
            step={1}
            unit="px"
            disabled={disabled}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ style: { shadowOffsetY: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Animation">
        <div className="space-y-2.5">
          <label className="block text-xs text-muted">
            Eingangsanimation
            <select
              value={style.inAnimation}
              disabled={disabled}
              onChange={(e) =>
                onCommitDiscrete("Eingangsanimation ändern", {
                  style: {
                    inAnimation: e.target.value as TextAnimationPreset,
                  },
                })
              }
              className="mt-1 h-8 w-full rounded-none border border-rule-2 bg-paper px-2 text-xs text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              {ANIMATION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <ScrubSlider
            label="Eingangsdauer"
            value={Number(style.inDurationSec.toFixed(2))}
            min={0}
            max={2}
            step={0.05}
            decimals={2}
            unit="s"
            disabled={disabled || style.inAnimation === "none"}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ style: { inDurationSec: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />

          <label className="block text-xs text-muted">
            Ausgangsanimation
            <select
              value={style.outAnimation}
              disabled={disabled}
              onChange={(e) =>
                onCommitDiscrete("Ausgangsanimation ändern", {
                  style: {
                    outAnimation: e.target.value as TextAnimationPreset,
                  },
                })
              }
              className="mt-1 h-8 w-full rounded-none border border-rule-2 bg-paper px-2 text-xs text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              {ANIMATION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <ScrubSlider
            label="Ausgangsdauer"
            value={Number(style.outDurationSec.toFixed(2))}
            min={0}
            max={2}
            step={0.05}
            decimals={2}
            unit="s"
            disabled={disabled || style.outAnimation === "none"}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ style: { outDurationSec: v } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
        </div>
      </InspectorSection>
    </div>
  );
}
