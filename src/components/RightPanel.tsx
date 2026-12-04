import { useEffect, useRef, useState } from "react";
import { Check, Film, Flame, Pause, Play } from "lucide-react";
import { fetchClipWaveform } from "../services/tauriBridge";
import { formatDuration, formatShortTime } from "../utils/format";
import type { ClipItem, StreakDay } from "../types/clipmaid";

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
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [waveform, setWaveform] = useState<number[]>([]);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(selectedClip?.trimStartSec ?? 0);
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = selectedClip?.trimStartSec ?? 0;
    }

    let cancelled = false;
    setWaveform([]);
    if (selectedClip?.filePath) {
      void fetchClipWaveform(selectedClip.filePath, 28).then((peaks) => {
        if (!cancelled) {
          setWaveform(peaks);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [selectedClip?.id, selectedClip?.filePath, selectedClip?.trimStartSec]);

  const togglePlayback = () => {
    const video = videoRef.current;
    if (!video || !selectedClip?.videoUrl) return;
    if (video.paused) {
      void video.play();
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const seekToRatio = (ratio: number) => {
    const video = videoRef.current;
    const duration = selectedClip?.durationSec ?? 0;
    if (!video || duration <= 0) return;
    const targetSec = Math.max(0, Math.min(duration, ratio * duration));
    video.currentTime = targetSec;
    setCurrentTime(Math.floor(targetSec));
  };

  const duration = selectedClip?.durationSec ?? 0;
  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0;

  return (
    <aside className="flex w-[276px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-white/[0.06] bg-[#0e1017] p-4">
      {/* Streak Card */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#13151e] p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/20 bg-amber-500/12 text-amber-400">
            <Flame className="h-5 w-5 fill-amber-500/70" />
          </div>
          <div>
            <p className="text-sm font-bold leading-tight text-white">
              {currentStreak} {currentStreak === 1 ? "Tag" : "Tage"}{" "}
              <span className="text-amber-400">Streak</span>
            </p>
            <p className="mt-0.5 text-[11px] text-zinc-400">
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
                className={`text-[10px] font-medium ${
                  day.status === "today" ? "text-zinc-200" : "text-zinc-500"
                }`}
              >
                {day.label}
              </span>
              {day.status === "done" ? (
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/35">
                  <Check className="h-3 w-3 stroke-[2.5]" />
                </span>
              ) : day.status === "today" ? (
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-500/20 ring-1 ring-amber-500/60">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                </span>
              ) : (
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-white/[0.07] bg-white/[0.02]" />
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Preview Card */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#13151e] p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Film className="h-3.5 w-3.5 text-violet-400" />
            Vorschau
          </div>
          <span className="font-mono text-[11px] tabular-nums text-zinc-400">
            {formatDuration(currentTime)} / {formatDuration(duration)}
          </span>
        </div>

        {selectedClip ? (
          <>
            <div className="group relative aspect-video w-full overflow-hidden rounded-xl border border-white/[0.08] bg-black">
              {selectedClip.videoUrl ? (
                <video
                  ref={videoRef}
                  src={selectedClip.videoUrl}
                  poster={selectedClip.thumbnailUrl}
                  playsInline
                  onTimeUpdate={(e) =>
                    setCurrentTime(Math.floor(e.currentTarget.currentTime))
                  }
                  onEnded={() => setIsPlaying(false)}
                  className="h-full w-full object-cover"
                />
              ) : selectedClip.thumbnailUrl ? (
                <img
                  src={selectedClip.thumbnailUrl}
                  alt={selectedClip.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-[#10121b] text-zinc-600">
                  <Film className="h-8 w-8" />
                </div>
              )}

              {selectedClip.videoUrl && (
                <button
                  type="button"
                  onClick={togglePlayback}
                  aria-label={
                    isPlaying ? "Vorschau pausieren" : "Vorschau abspielen"
                  }
                  className="absolute inset-0 flex items-center justify-center bg-black/20 transition hover:bg-black/30"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-violet-600 text-white shadow-[0_0_20px_rgba(124,58,237,0.65)] transition group-hover:scale-105">
                    {isPlaying ? (
                      <Pause className="h-4 w-4 fill-current" />
                    ) : (
                      <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                    )}
                  </span>
                </button>
              )}

              <div className="absolute inset-x-0 bottom-0 h-1 bg-white/15">
                <div
                  className="h-full bg-violet-500 transition-all duration-200"
                  style={{ width: `${progressRatio * 100}%` }}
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
                            ? "bg-violet-400"
                            : inTrim
                              ? "bg-violet-500/55"
                              : "bg-zinc-700/60"
                        }`}
                        style={{ height: `${Math.max(16, height)}%` }}
                      />
                    </button>
                  );
                })}
              </div>
            )}

            <div className="mt-2.5 flex items-center justify-between text-[11px]">
              <span className="font-mono text-zinc-400">
                Trimm: {formatShortTime(selectedClip.trimStartSec)} -{" "}
                {formatShortTime(selectedClip.trimEndSec)}
              </span>
              <button
                type="button"
                onClick={() => onOpenEditor(selectedClip)}
                className="font-medium text-violet-400 transition hover:text-violet-300"
              >
                Im Editor öffnen
              </button>
            </div>
          </>
        ) : (
          <div className="flex aspect-video w-full flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.08] bg-[#0e1017] p-4 text-center">
            <Film className="mb-2 h-6 w-6 text-zinc-600" />
            <p className="text-xs font-medium text-zinc-400">
              Kein Clip ausgewählt
            </p>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              Wähle einen Clip oder importiere ein Video.
            </p>
          </div>
        )}
      </section>
    </aside>
  );
}
