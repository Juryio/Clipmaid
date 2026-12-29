import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Film, Flame, Pause, Play } from "lucide-react";
import {
  fetchClipAudioPreviewTracks,
  fetchClipWaveform,
} from "../services/tauriBridge";
import { formatDuration, formatShortTime } from "../utils/format";
import type { ClipItem, StreakDay } from "../types/clipmaid";

type StreamRole = "game" | "chat" | "mic";

interface RightPanelProps {
  selectedClip: ClipItem | null;
  streakDays: StreakDay[];
  currentStreak: number;
  onOpenEditor: (clip: ClipItem) => void;
}

export function RightPanel({
  selectedClip,
  streakDays,
  currentStreak,
  onOpenEditor,
}: RightPanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const secondaryAudioRefs = useRef<Record<number, HTMLAudioElement | null>>({});
  const trimStartSecRef = useRef(selectedClip?.trimStartSec ?? 0);
  trimStartSecRef.current = selectedClip?.trimStartSec ?? 0;
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [waveform, setWaveform] = useState<number[]>([]);
  const [audioPreviewUrls, setAudioPreviewUrls] = useState<
    (string | undefined)[]
  >([]);

  const streamRoles = useMemo<StreamRole[]>(() => {
    if (!selectedClip) return [];
    const roles = selectedClip.audioTrackRoles;
    if (roles.length > 0) {
      return roles.map((r) =>
        r === "chat" ? "chat" : r === "mic" ? "mic" : "game",
      );
    }
    const count = selectedClip.audioTracks ?? 0;
    if (count >= 3) return ["game", "chat", "mic"];
    if (count === 2) return ["game", "mic"];
    if (count === 1) return ["game"];
    return [];
  }, [selectedClip]);

  const roleAudioConfig = useCallback(
    (role: StreamRole) => {
      if (!selectedClip) return { muted: false, volume: 1 };
      if (role === "chat") {
        return {
          muted: selectedClip.chatMuted,
          volume: Math.min(1, Math.max(0, selectedClip.chatVolumePct / 100)),
        };
      }
      if (role === "mic") {
        return {
          muted: selectedClip.micMuted,
          volume: Math.min(1, Math.max(0, selectedClip.micVolumePct / 100)),
        };
      }
      return {
        muted: selectedClip.gameMuted,
        volume: Math.min(1, Math.max(0, selectedClip.gameVolumePct / 100)),
      };
    },
    [selectedClip],
  );

  useEffect(() => {
    secondaryAudioRefs.current = {};
    setIsPlaying(false);
    const initialTime = trimStartSecRef.current;
    setCurrentTime(initialTime);
    const video = videoRef.current;
    if (video) {
      video.pause();
      if (video.readyState >= 1) {
        video.currentTime = initialTime;
      }
    }

    let cancelled = false;
    setWaveform([]);
    setAudioPreviewUrls([]);
    if (selectedClip?.filePath) {
      const filePath = selectedClip.filePath;
      const trackCount = selectedClip.audioTracks ?? 0;
      void fetchClipWaveform(filePath, 28).then((peaks) => {
        if (!cancelled) {
          setWaveform(peaks);
        }
      });
      if (trackCount > 1) {
        void fetchClipAudioPreviewTracks(filePath, trackCount).then((urls) => {
          if (!cancelled) {
            setAudioPreviewUrls(urls);
          }
        });
      }
    }
    return () => {
      cancelled = true;
    };
  }, [selectedClip?.id, selectedClip?.filePath, selectedClip?.audioTracks]);

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      const primaryCfg = roleAudioConfig(streamRoles[0] ?? "game");
      video.muted = primaryCfg.muted;
      video.volume = primaryCfg.volume;
    }

    audioPreviewUrls.forEach((url, idx) => {
      if (idx === 0 || !url) return;
      const audio = secondaryAudioRefs.current[idx];
      if (!audio) return;
      const role = streamRoles[idx] ?? (idx === 1 ? "mic" : "chat");
      const cfg = roleAudioConfig(role);
      audio.muted = cfg.muted;
      audio.volume = cfg.volume;
      if (video && !video.paused && audio.paused && audio.readyState >= 2) {
        if (Math.abs(audio.currentTime - video.currentTime) > 0.12) {
          audio.currentTime = video.currentTime;
        }
        void audio.play().catch(() => {});
      }
    });
  }, [audioPreviewUrls, roleAudioConfig, streamRoles]);

  const syncSecondaryAudioTime = (targetSec: number) => {
    Object.values(secondaryAudioRefs.current).forEach((audio) => {
      if (!audio || audio.readyState < 1) return;
      if (Math.abs(audio.currentTime - targetSec) > 0.08) {
        audio.currentTime = targetSec;
      }
    });
  };

  const syncSecondaryAudioPlayback = (shouldPlay: boolean) => {
    Object.values(secondaryAudioRefs.current).forEach((audio) => {
      if (!audio) return;
      if (shouldPlay) {
        void audio.play().catch(() => {});
      } else {
        audio.pause();
      }
    });
  };

  const togglePlayback = () => {
    const video = videoRef.current;
    if (!video || !selectedClip?.videoUrl) return;
    if (video.paused) {
      syncSecondaryAudioTime(video.currentTime);
      void video
        .play()
        .then(() => {
          syncSecondaryAudioPlayback(true);
          setIsPlaying(true);
        })
        .catch(() => {
          syncSecondaryAudioPlayback(false);
          setIsPlaying(false);
        });
    } else {
      video.pause();
      syncSecondaryAudioPlayback(false);
      setIsPlaying(false);
    }
  };

  const seekToRatio = (ratio: number) => {
    const video = videoRef.current;
    const duration = selectedClip?.durationSec ?? 0;
    if (!video || duration <= 0) return;
    const targetSec = Math.max(0, Math.min(duration, ratio * duration));
    if (video.readyState >= 1) {
      video.currentTime = targetSec;
    }
    syncSecondaryAudioTime(targetSec);
    setCurrentTime(Math.floor(targetSec));
  };

  const duration = selectedClip?.durationSec ?? 0;
  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0;

  return (
    <aside className="flex w-[276px] shrink-0 flex-col overflow-y-auto border-l border-rule bg-paper-2">
      {/* Streak Section */}
      <section className="p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-warning-soft text-warning">
            <Flame className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex items-baseline gap-2">
              <span className="display-head text-2xl text-ink tabular-nums">
                {currentStreak}
              </span>
              <span className="text-sm font-medium text-ink">
                {currentStreak === 1 ? "Tag" : "Tage"}{" "}
                <span className="text-warning">Streak</span>
              </span>
            </div>
            <p className="mt-0.5 text-xs text-muted">
              {currentStreak > 0
                ? "Jeden Tag geclippt"
                : "Starte deine Streak mit einem Clip"}
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-7 gap-1 text-center">
          {streakDays.map((day) => (
            <div key={day.label} className="flex flex-col items-center gap-1.5">
              <span
                className={`text-[11px] font-medium ${
                  day.status === "today" ? "text-ink" : "text-muted"
                }`}
              >
                {day.label}
              </span>
              {day.status === "done" ? (
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-success text-accent-ink">
                  <Check
                    className="h-3.5 w-3.5 stroke-[2.5]"
                    aria-hidden="true"
                  />
                </span>
              ) : day.status === "today" ? (
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-warning text-accent-ink">
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent-ink" />
                </span>
              ) : (
                <span className="flex h-6 w-6 items-center justify-center rounded-full border border-rule bg-paper" />
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Preview Section */}
      <section className="border-t border-rule p-4">
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
            <Film className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Vorschau
          </div>
          <span className="text-xs tabular-nums text-muted">
            {formatDuration(currentTime)} / {formatDuration(duration)}
          </span>
        </div>

        {selectedClip ? (
          <>
            {audioPreviewUrls.map((url, idx) =>
              idx > 0 && url ? (
                <audio
                  key={`${selectedClip.id}-preview-audio-${idx}`}
                  ref={(el) => {
                    secondaryAudioRefs.current[idx] = el;
                  }}
                  src={url}
                  preload="auto"
                  onCanPlay={(e) => {
                    const audio = e.currentTarget;
                    const role = streamRoles[idx] ?? (idx === 1 ? "mic" : "chat");
                    const cfg = roleAudioConfig(role);
                    audio.muted = cfg.muted;
                    audio.volume = cfg.volume;
                    const video = videoRef.current;
                    if (video && !video.paused && audio.paused) {
                      audio.currentTime = video.currentTime;
                      void audio.play().catch(() => {});
                    }
                  }}
                />
              ) : null,
            )}
            <div className="group relative aspect-video w-full overflow-hidden rounded-2xl border border-rule bg-frame">
              {selectedClip.videoUrl ? (
                <video
                  ref={videoRef}
                  src={selectedClip.videoUrl}
                  poster={selectedClip.thumbnailUrl}
                  preload="auto"
                  playsInline
                  aria-label={selectedClip.title}
                  onPlay={() => {
                    syncSecondaryAudioTime(videoRef.current?.currentTime ?? 0);
                    syncSecondaryAudioPlayback(true);
                    setIsPlaying(true);
                  }}
                  onPause={() => {
                    syncSecondaryAudioPlayback(false);
                    setIsPlaying(false);
                  }}
                  onWaiting={() => {
                    syncSecondaryAudioPlayback(false);
                  }}
                  onStalled={() => {
                    syncSecondaryAudioPlayback(false);
                  }}
                  onPlaying={() => {
                    syncSecondaryAudioTime(videoRef.current?.currentTime ?? 0);
                    syncSecondaryAudioPlayback(true);
                    setIsPlaying(true);
                  }}
                  onLoadedMetadata={(e) => {
                    if (trimStartSecRef.current > 0 && e.currentTarget.currentTime === 0) {
                      e.currentTarget.currentTime = trimStartSecRef.current;
                    }
                  }}
                  onSeeked={(e) => {
                    syncSecondaryAudioTime(e.currentTarget.currentTime);
                  }}
                  onTimeUpdate={(e) => {
                    const t = e.currentTarget.currentTime;
                    setCurrentTime(Math.floor(t));
                    Object.values(secondaryAudioRefs.current).forEach(
                      (audio) => {
                        if (!audio) return;
                        if (Math.abs(audio.currentTime - t) > 0.25) {
                          audio.currentTime = t;
                        }
                      },
                    );
                  }}
                  onEnded={() => {
                    syncSecondaryAudioPlayback(false);
                    setIsPlaying(false);
                  }}
                  className="h-full w-full bg-frame object-cover"
                />
              ) : selectedClip.thumbnailUrl ? (
                <img
                  src={selectedClip.thumbnailUrl}
                  alt={selectedClip.title}
                  className="h-full w-full bg-frame object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-frame text-muted">
                  <Film className="h-8 w-8" aria-hidden="true" />
                </div>
              )}

              {selectedClip.videoUrl && (
                <button
                  type="button"
                  onClick={togglePlayback}
                  aria-label={
                    isPlaying ? "Vorschau pausieren" : "Vorschau abspielen"
                  }
                  className="absolute inset-0 flex items-center justify-center bg-scrim-soft transition-colors hover:bg-scrim"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent text-accent-ink">
                    {isPlaying ? (
                      <Pause
                        className="h-4 w-4 fill-current"
                        aria-hidden="true"
                      />
                    ) : (
                      <Play
                        className="h-4 w-4 translate-x-[1px] fill-current"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </button>
              )}

              <div className="absolute inset-x-0 bottom-0 h-1 rounded-full bg-rule-2">
                <div
                  className="h-full w-full origin-left rounded-full bg-accent transition-transform duration-150"
                  style={{ transform: `scaleX(${progressRatio})` }}
                />
              </div>
            </div>

            {waveform.length > 0 && (
              <div
                className="mt-3 flex h-7 items-end gap-[3px] px-0.5"
                title="Klicken zum Springen"
              >
                {waveform.map((height, idx) => {
                  const barRatio = idx / waveform.length;
                  const trimStartRatio =
                    duration > 0 ? selectedClip.trimStartSec / duration : 0;
                  const trimEndRatio =
                    duration > 0 ? selectedClip.trimEndSec / duration : 1;
                  const inTrim =
                    barRatio >= trimStartRatio && barRatio <= trimEndRatio;
                  const passed = barRatio <= progressRatio;

                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => seekToRatio(barRatio)}
                      aria-label={`Zu Position ${Math.round(barRatio * 100)}% springen`}
                      className="flex h-full flex-1 items-end"
                    >
                      <span
                        className={`w-full rounded-full transition-colors ${
                          passed
                            ? "bg-accent"
                            : inTrim
                              ? "bg-accent-2"
                              : "bg-rule-2"
                        }`}
                        style={{ height: `${Math.max(16, height)}%` }}
                      />
                    </button>
                  );
                })}
              </div>
            )}

            <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
              <span className="text-xs text-muted tabular-nums">
                Trimm: {formatShortTime(selectedClip.trimStartSec)} bis{" "}
                {formatShortTime(selectedClip.trimEndSec)}
              </span>
              <button
                type="button"
                onClick={() => onOpenEditor(selectedClip)}
                className="font-medium text-accent transition-colors hover:text-ink"
              >
                Im Editor öffnen
              </button>
            </div>
          </>
        ) : (
          <div className="flex aspect-video w-full flex-col items-center justify-center rounded-2xl border border-dashed border-rule-2 bg-paper p-4 text-center">
            <Film className="mb-2 h-6 w-6 text-muted" aria-hidden="true" />
            <p className="text-xs font-medium text-ink-2">
              Kein Clip ausgewählt
            </p>
            <p className="mt-0.5 text-xs text-muted">
              Wähle einen Clip oder importiere ein Video.
            </p>
          </div>
        )}
      </section>
    </aside>
  );
}
