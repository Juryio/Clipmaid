import { Loader2, Rewind } from "lucide-react";
import type { ClipPropertiesPatch } from "../../../editor/commands";
import { formatSmpteTimecode } from "../../../editor/math";
import type { AudioClip, VideoClip } from "../../../editor/types";
import { InspectorSection, ScrubSlider } from "./KeyframeButton";

const SPEED_PRESETS = [0.25, 0.5, 1, 1.5, 2, 4] as const;
const MAX_REVERSE_DURATION_SEC = 120;

export interface SpeedTabProps {
  clip: VideoClip | AudioClip;
  fps: number;
  disabled?: boolean;
  isReversingProxy?: boolean;
  onBeginTx: (label: string) => void;
  onPreviewPatch: (patch: ClipPropertiesPatch) => void;
  onCommitTx: () => void;
  onCancelTx?: () => void;
  onCommitDiscrete: (label: string, patch: ClipPropertiesPatch) => void;
  onToggleReverse?: (clipId: string) => void;
}

export function SpeedTab({
  clip,
  fps,
  disabled = false,
  isReversingProxy = false,
  onBeginTx,
  onPreviewPatch,
  onCommitTx,
  onCancelTx,
  onCommitDiscrete,
  onToggleReverse,
}: SpeedTabProps) {
  const sourceSpan = Math.max(0, clip.sourceOut - clip.sourceIn);
  const reverseBlockedByDuration = clip.duration > MAX_REVERSE_DURATION_SEC;
  const reverseTooltip = reverseBlockedByDuration
    ? "Clips über 120s erst teilen, um Rückwärts zu aktivieren"
    : isReversingProxy
      ? "Rückwärts-Proxy wird erstellt..."
      : "Wiedergaberichtung umkehren";

  return (
    <div className="divide-y divide-rule">
      <InspectorSection title="Geschwindigkeit">
        <ScrubSlider
          label="Tempo"
          txLabel="Geschwindigkeit ändern"
          value={Number(clip.speed.toFixed(2))}
          min={0.25}
          max={4.0}
          step={0.05}
          decimals={2}
          formatValue={(v) => `${v.toFixed(2)}x`}
          disabled={disabled}
          onBeginTx={onBeginTx}
          onPreviewChange={(v) => onPreviewPatch({ speed: v })}
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />

        <div className="grid grid-cols-6 gap-1 pt-1">
          {SPEED_PRESETS.map((preset) => {
            const active = Math.abs(clip.speed - preset) < 0.015;
            return (
              <button
                key={preset}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                onClick={() =>
                  onCommitDiscrete(`Geschwindigkeit ${preset}x`, {
                    speed: preset,
                  })
                }
                className={`h-7 rounded-none border text-[11px] font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? "border-accent bg-accent-soft text-ink"
                    : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
                }`}
              >
                {preset}x
              </button>
            );
          })}
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-2 border border-rule bg-paper px-2.5 py-2 text-xs text-ink-2">
          <span>Tonhöhe beibehalten</span>
          <input
            type="checkbox"
            checked={clip.keepPitch}
            disabled={disabled}
            onChange={(e) =>
              onCommitDiscrete("Tonhöhe umschalten", {
                keepPitch: e.target.checked,
              })
            }
            className="h-3.5 w-3.5 rounded-none accent-accent disabled:cursor-not-allowed disabled:opacity-50"
          />
        </label>

        <div className="space-y-1 border border-rule bg-paper p-2.5 text-xs tabular-nums">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Timeline-Dauer</span>
            <span className="font-medium text-ink">
              {formatSmpteTimecode(clip.duration, fps)} ({clip.duration.toFixed(2)} s)
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Quellbereich</span>
            <span className="text-ink-2">{sourceSpan.toFixed(2)} s</span>
          </div>
        </div>
      </InspectorSection>

      <InspectorSection title="Richtung">
        <button
          type="button"
          disabled={disabled || reverseBlockedByDuration || isReversingProxy}
          aria-pressed={clip.reversed}
          title={reverseTooltip}
          onClick={() => onToggleReverse?.(clip.id)}
          className={`flex h-9 w-full items-center justify-between gap-2 rounded-none border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            clip.reversed
              ? "border-accent bg-accent-soft text-ink"
              : "border-rule-2 bg-paper text-ink hover:bg-paper-3"
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <Rewind className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Rückwärts abspielen
          </span>
          <span className="text-[11px] text-muted">
            {clip.reversed ? "Aktiv" : "Aus"}
          </span>
        </button>

        {reverseBlockedByDuration && (
          <p className="border-l-2 border-warning bg-warning-soft px-2.5 py-1.5 text-[11px] text-warning">
            Clips über 120s erst teilen, um Rückwärts zu aktivieren
          </p>
        )}

        {isReversingProxy && (
          <div className="flex items-center gap-2 border border-accent bg-accent-soft px-2.5 py-1.5 text-xs text-ink">
            <Loader2
              className="h-3.5 w-3.5 shrink-0 animate-spin text-accent"
              aria-hidden="true"
            />
            <span>Rückwärts-Proxy wird erstellt...</span>
          </div>
        )}
      </InspectorSection>
    </div>
  );
}
