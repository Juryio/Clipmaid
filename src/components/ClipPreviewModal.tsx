import { useEffect, useRef, useState } from "react";
import { FolderOpen, Scissors, X } from "lucide-react";
import { fetchClipAudioPreviewTracks } from "../services/tauriBridge";
import type { ClipItem } from "../types/clipmaid";
import { formatBytesCompact, formatDuration } from "../utils/format";

interface ClipPreviewModalProps {
  clip: ClipItem;
  onClose: () => void;
  onOpenEditor: (clip: ClipItem) => void;
  onRevealFile?: (clip: ClipItem) => void;
}

export function ClipPreviewModal({
  clip,
  onClose,
  onOpenEditor,
  onRevealFile,
}: ClipPreviewModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRefs = useRef<(HTMLAudioElement | null)[]>([]);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const [audioTrackUrls, setAudioTrackUrls] = useState<string[]>([]);

  useEffect(() => {
    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      lastFocusedRef.current?.focus();
    };
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setAudioTrackUrls([]);
    const trackCount = clip.audioTracks ?? 0;
    // HTML <video> only plays track 0, which may be silent when game audio is isolated from apps/mic.
    if (!clip.filePath || trackCount <= 1) {
      return;
    }

    void fetchClipAudioPreviewTracks(clip.filePath, trackCount).then(
      (urls) => {
        if (cancelled) return;
        // Track 0 is already played natively by <video>, and fetchClipAudioPreviewTracks already returns asset URLs.
        setAudioTrackUrls(urls.slice(1).filter((u): u is string => Boolean(u)));
      },
    );

    return () => {
      cancelled = true;
    };
  }, [clip.audioTracks, clip.filePath]);

  const useSyncedAudio = audioTrackUrls.length > 0;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !useSyncedAudio) return;

    const getAudios = () =>
      audioRefs.current.filter((el): el is HTMLAudioElement => el !== null);

    const syncVolume = () => {
      for (const audio of getAudios()) {
        audio.volume = video.volume;
        audio.muted = video.muted;
        audio.playbackRate = video.playbackRate;
      }
    };

    const syncTimeAndPlay = () => {
      syncVolume();
      const targetTime = video.currentTime;
      for (const audio of getAudios()) {
        if (Math.abs(audio.currentTime - targetTime) > 0.12) {
          audio.currentTime = targetTime;
        }
        if (!video.paused) {
          void audio.play().catch(() => {
            // Autoplay or element transition errors are safe to ignore.
          });
        }
      }
    };

    const handlePause = () => {
      for (const audio of getAudios()) {
        audio.pause();
      }
    };

    const handleSeeked = () => {
      const targetTime = video.currentTime;
      for (const audio of getAudios()) {
        audio.currentTime = targetTime;
      }
    };

    const handleTimeUpdate = () => {
      if (video.paused) return;
      const targetTime = video.currentTime;
      for (const audio of getAudios()) {
        if (Math.abs(audio.currentTime - targetTime) > 0.25) {
          audio.currentTime = targetTime;
        }
      }
    };

    video.addEventListener("play", syncTimeAndPlay);
    video.addEventListener("playing", syncTimeAndPlay);
    video.addEventListener("pause", handlePause);
    video.addEventListener("waiting", handlePause);
    video.addEventListener("stalled", handlePause);
    video.addEventListener("ended", handlePause);
    video.addEventListener("seeked", handleSeeked);
    video.addEventListener("volumechange", syncVolume);
    video.addEventListener("ratechange", syncVolume);
    video.addEventListener("timeupdate", handleTimeUpdate);

    // Sync immediately in case autoPlay already started before preview tracks finished loading.
    syncTimeAndPlay();

    return () => {
      video.removeEventListener("play", syncTimeAndPlay);
      video.removeEventListener("playing", syncTimeAndPlay);
      video.removeEventListener("pause", handlePause);
      video.removeEventListener("waiting", handlePause);
      video.removeEventListener("stalled", handlePause);
      video.removeEventListener("ended", handlePause);
      video.removeEventListener("seeked", handleSeeked);
      video.removeEventListener("volumechange", syncVolume);
      video.removeEventListener("ratechange", syncVolume);
      video.removeEventListener("timeupdate", handleTimeUpdate);
      handlePause();
    };
  }, [audioTrackUrls, useSyncedAudio]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Vorschau: ${clip.title}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-rule-2 bg-paper-2 shadow-card">
        <div className="flex items-center justify-between gap-4 border-b border-rule px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-ink">
              {clip.title}
            </h2>
            <p className="mt-0.5 text-xs text-muted tabular-nums">
              {clip.resolution} · {clip.fps} FPS · {formatDuration(clip.durationSec)} ·{" "}
              {formatBytesCompact(clip.sizeMb * 1_048_576)}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Vorschau schließen"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-rule bg-paper-3 text-muted transition-colors hover:border-rule-2 hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center justify-center bg-black">
          {clip.videoUrl ? (
            <>
              <video
                ref={videoRef}
                key={clip.videoUrl}
                src={clip.videoUrl}
                controls
                autoPlay
                preload="auto"
                playsInline
                className="max-h-[70vh] w-full bg-black object-contain"
              />
              {audioTrackUrls.map((url, idx) => (
                <audio
                  key={url}
                  ref={(el) => {
                    audioRefs.current[idx] = el;
                  }}
                  src={url}
                  preload="auto"
                  onCanPlay={(e) => {
                    const video = videoRef.current;
                    const audio = e.currentTarget;
                    if (!video) return;
                    audio.volume = video.volume;
                    audio.muted = video.muted;
                    audio.playbackRate = video.playbackRate;
                    if (!video.paused && audio.paused) {
                      audio.currentTime = video.currentTime;
                      void audio.play().catch(() => {});
                    }
                  }}
                />
              ))}
            </>
          ) : (
            <div className="flex h-64 w-full items-center justify-center text-xs text-muted">
              Keine Videovorschau verfügbar.
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenEditor(clip)}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-xs font-semibold text-accent-ink transition-opacity hover:opacity-90"
            >
              <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Im Editor schneiden</span>
            </button>
            {clip.filePath && onRevealFile ? (
              <button
                type="button"
                onClick={() => onRevealFile(clip)}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper-3 px-3 text-xs font-medium text-ink transition-colors hover:bg-paper"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Im Ordner anzeigen</span>
              </button>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center rounded-xl border border-rule-2 bg-paper-3 px-3 text-xs font-medium text-ink transition-colors hover:bg-paper"
          >
            Schließen
          </button>
        </div>
      </div>
    </div>
  );
}
