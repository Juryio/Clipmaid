import {
  ArrowUpRight,
  AudioLines,
  Scissors,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { ClipPropertiesPatch } from "../../../editor/commands";
import {
  evaluateClipVolumeDb,
  hasKeyframeAt,
  upsertKeyframe,
} from "../../../editor/keyframes";
import type {
  AudioClip,
  Clip,
  KeyframeMap,
  MediaAsset,
  VideoClip,
} from "../../../editor/types";
import {
  InspectorSection,
  KeyframeButton,
  ScrubSlider,
} from "./KeyframeButton";

export interface AudioTabProps {
  clip: VideoClip | AudioClip;
  asset?: MediaAsset;
  allClips: Record<string, Clip>;
  playheadSec: number;
  disabled?: boolean;
  onBeginTx: (label: string) => void;
  onPreviewPatch: (patch: ClipPropertiesPatch) => void;
  onCommitTx: () => void;
  onCancelTx?: () => void;
  onCommitDiscrete: (label: string, patch: ClipPropertiesPatch) => void;
  onExtractAudio?: (clipId: string) => void;
  onSelectClip?: (clipId: string) => void;
  onSeekToTime?: (timelineSec: number) => void;
}

function clampLocalTime(clip: VideoClip | AudioClip, playheadSec: number): number {
  const raw = playheadSec - clip.startTime;
  const maxDur = Math.max(0, clip.duration);
  if (!Number.isFinite(raw)) return 0;
  return Math.min(maxDur, Math.max(0, raw));
}

function roleBadgeClass(role: string): string {
  const lower = role.toLowerCase();
  if (lower === "game") return "bg-track-game-bg text-track-game border-rule";
  if (lower === "chat") return "bg-track-chat-bg text-track-chat border-rule";
  if (lower === "mic") return "bg-track-mic-bg text-track-mic border-rule";
  return "bg-accent-soft text-accent border-rule";
}

function roleDisplayLabel(role: string): string {
  const lower = role.toLowerCase();
  if (lower === "game") return "Game";
  if (lower === "chat") return "Chat";
  if (lower === "mic") return "Mic";
  return role;
}

function formatDb(val: number): string {
  if (val <= -60) return "-∞ dB";
  const sign = val > 0.05 ? "+" : "";
  return `${sign}${val.toFixed(1)} dB`;
}

export function AudioTab({
  clip,
  asset,
  allClips,
  playheadSec,
  disabled = false,
  onBeginTx,
  onPreviewPatch,
  onCommitTx,
  onCancelTx,
  onCommitDiscrete,
  onExtractAudio,
  onSelectClip,
  onSeekToTime,
}: AudioTabProps) {
  const localTime = clampLocalTime(clip, playheadSec);
  const effectiveVolumeDb = evaluateClipVolumeDb(clip, localTime);
  const isVideo = clip.kind === "video";
  const isDetached = isVideo && clip.audioDetached;

  const linkedAudioClips = isDetached
    ? Object.values(allClips).filter(
        (c): c is AudioClip =>
          c.kind === "audio" &&
          (c.id === clip.linkedClipId ||
            c.linkedClipId === clip.id ||
            (c.assetId === clip.assetId &&
              Math.abs(c.startTime - clip.startTime) < 0.05)),
      )
    : [];

  const handleVolumeDbChange = (nextDb: number) => {
    const channel = clip.keyframes.volumeDb;
    if (channel && channel.length > 0) {
      const activeKf = hasKeyframeAt(clip, "volumeDb", localTime, 0.02)
        ? channel.find((k) => Math.abs(k.localTime - localTime) <= 0.02)
        : undefined;
      const nextClip = upsertKeyframe(
        clip,
        "volumeDb",
        localTime,
        nextDb,
        activeKf?.easing ?? "linear",
        0.02,
      );
      onPreviewPatch({
        keyframes: nextClip.keyframes,
      });
    } else {
      onPreviewPatch({
        audio: { volumeDb: nextDb },
      });
    }
  };

  const handleKeyframesCommit = (label: string, nextKeyframes: KeyframeMap) => {
    onCommitDiscrete(label, { keyframes: nextKeyframes });
  };

  const safeDur = Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0;
  const maxFade = Math.min(5, Math.max(0, Number(safeDur.toFixed(2))));

  if (isDetached) {
    return (
      <div className="divide-y divide-rule">
        <InspectorSection title="Audio Status">
          <div className="space-y-2.5 border border-rule bg-paper p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-none border border-accent bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">
                <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
                Audio extrahiert
              </span>
            </div>
            <p className="text-xs text-muted">
              Die Audiospuren dieses Videoclips liegen als eigene Audioclips auf
              der Timeline.
            </p>
            {linkedAudioClips.length > 0 && onSelectClip && (
              <div className="space-y-1 pt-1">
                {linkedAudioClips.map((aud) => (
                  <button
                    key={aud.id}
                    type="button"
                    onClick={() => onSelectClip(aud.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-none border border-rule-2 bg-paper-2 px-2.5 py-1.5 text-xs text-ink transition-colors hover:border-accent hover:bg-paper-3"
                  >
                    <span className="flex items-center gap-1.5">
                      <span
                        className={`rounded-none border px-1.5 py-0.5 text-[10px] font-medium ${roleBadgeClass(aud.audioRole)}`}
                      >
                        {roleDisplayLabel(aud.audioRole)}
                      </span>
                      <span className="tabular-nums text-ink-2">
                        Spur {aud.audioStreamIndex + 1}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-accent">
                      Auswählen
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </InspectorSection>
      </div>
    );
  }

  return (
    <div className="divide-y divide-rule">
      <InspectorSection
        title="Clip-Pegel"
        action={
          <div className="flex items-center gap-1.5">
            {clip.kind === "audio" && (
              <span
                className={`rounded-none border px-1.5 py-0.5 text-[10px] font-medium ${roleBadgeClass(clip.audioRole)}`}
              >
                {roleDisplayLabel(clip.audioRole)}
              </span>
            )}
            <button
              type="button"
              disabled={disabled}
              aria-pressed={clip.audio.muted}
              onClick={() =>
                onCommitDiscrete(
                  clip.audio.muted ? "Clip-Audio aktivieren" : "Clip stummschalten",
                  { audio: { muted: !clip.audio.muted } },
                )
              }
              className={`inline-flex items-center gap-1 rounded-none border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                clip.audio.muted
                  ? "border-error bg-error-soft text-error"
                  : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
              }`}
            >
              {clip.audio.muted ? (
                <VolumeX className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Volume2 className="h-3 w-3" aria-hidden="true" />
              )}
              {clip.audio.muted ? "Stumm" : "Aktiv"}
            </button>
          </div>
        }
      >
        <ScrubSlider
          label="Lautstärke"
          value={Number(effectiveVolumeDb.toFixed(1))}
          min={-60}
          max={20}
          step={0.5}
          decimals={1}
          formatValue={formatDb}
          disabled={disabled}
          leadingAction={
            <KeyframeButton
              clip={clip}
              property="volumeDb"
              propertyLabel="Lautstärke"
              playheadSec={playheadSec}
              currentValue={effectiveVolumeDb}
              disabled={disabled}
              onCommitKeyframes={handleKeyframesCommit}
              onSeekToTime={onSeekToTime}
            />
          }
          onBeginTx={onBeginTx}
          onPreviewChange={handleVolumeDbChange}
          onCommitTx={onCommitTx}
          onCancelTx={onCancelTx}
        />

        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <ScrubSlider
            label="Fade In"
            value={Math.min(maxFade, Number(clip.audio.fadeInSec.toFixed(2)))}
            min={0}
            max={maxFade}
            step={0.05}
            decimals={2}
            unit="s"
            disabled={disabled || maxFade <= 0}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ audio: { fadeInSec: Math.min(maxFade, Math.max(0, v)) } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
          <ScrubSlider
            label="Fade Out"
            value={Math.min(maxFade, Number(clip.audio.fadeOutSec.toFixed(2)))}
            min={0}
            max={maxFade}
            step={0.05}
            decimals={2}
            unit="s"
            disabled={disabled || maxFade <= 0}
            onBeginTx={onBeginTx}
            onPreviewChange={(v) =>
              onPreviewPatch({ audio: { fadeOutSec: Math.min(maxFade, Math.max(0, v)) } })
            }
            onCommitTx={onCommitTx}
            onCancelTx={onCancelTx}
          />
        </div>
      </InspectorSection>

      {isVideo && asset && asset.audioStreams.length > 0 && (
        <InspectorSection
          title="Tonspuren-Mixer"
          action={
            onExtractAudio ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onExtractAudio(clip.id)}
                className="inline-flex items-center gap-1 rounded-none border border-rule-2 bg-paper px-2 py-0.5 text-[11px] font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Scissors className="h-3 w-3 text-accent" aria-hidden="true" />
                Audio extrahieren
              </button>
            ) : null
          }
        >
          <div className="space-y-3">
            {asset.audioStreams.map((stream) => {
              const role = stream.role;
              const volPct = clip.audio.trackVolumesPct[role] ?? 100;
              const isRoleMuted = clip.audio.trackMutes[role] ?? false;

              return (
                <div
                  key={`stream-${stream.index}`}
                  className="space-y-1.5 border border-rule bg-paper p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded-none border px-1.5 py-0.5 text-[11px] font-medium ${roleBadgeClass(role)}`}
                    >
                      {roleDisplayLabel(role)}
                    </span>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={isRoleMuted}
                      onClick={() =>
                        onCommitDiscrete(`Spur ${roleDisplayLabel(role)} Mute`, {
                          audio: {
                            trackMutes: {
                              ...clip.audio.trackMutes,
                              [role]: !isRoleMuted,
                            },
                          },
                        })
                      }
                      className={`inline-flex items-center gap-1 rounded-none border px-1.5 py-0.5 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        isRoleMuted
                          ? "border-error bg-error-soft text-error"
                          : "border-rule bg-paper-2 text-muted hover:text-ink"
                      }`}
                    >
                      {isRoleMuted ? (
                        <VolumeX className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Volume2 className="h-3 w-3" aria-hidden="true" />
                      )}
                      {isRoleMuted ? "Stumm" : "Aktiv"}
                    </button>
                  </div>

                  <ScrubSlider
                    label="Pegel"
                    txLabel={`Spur ${roleDisplayLabel(role)} Pegel`}
                    value={Math.round(volPct)}
                    min={0}
                    max={200}
                    step={1}
                    unit="%"
                    disabled={disabled}
                    onBeginTx={onBeginTx}
                    onPreviewChange={(v) =>
                      onPreviewPatch({
                        audio: {
                          trackVolumesPct: {
                            ...clip.audio.trackVolumesPct,
                            [role]: v,
                          },
                        },
                      })
                    }
                    onCommitTx={onCommitTx}
                    onCancelTx={onCancelTx}
                  />
                </div>
              );
            })}
          </div>
        </InspectorSection>
      )}
    </div>
  );
}
