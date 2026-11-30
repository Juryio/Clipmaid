import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Film,
  FolderOpen,
  Mic,
  Pause,
  Play,
  Scissors,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { fetchClipWaveform } from "../services/tauriBridge";
import { formatDuration, formatShortTime } from "../utils/format";
import type {
  ClipItem,
  ExportResult,
  TrimExportRequest,
} from "../types/clipmaid";

interface EditorViewProps {
  clip: ClipItem | null;
  onBack: () => void;
  onTriggerImport: () => void;
  onUpdateTrim: (clipId: string, startSec: number, endSec: number) => void;
  onExport: (
    clip: ClipItem,
    preset: TrimExportRequest["preset"],
    audio: { gameVolumePct: number; micVolumePct: number; micMuted: boolean },
  ) => Promise<ExportResult | null>;
  onRevealExport: (filePath: string) => void;
}

export function EditorView({
  clip,
  onBack,
  onTriggerImport,
  onUpdateTrim,
  onExport,
  onRevealExport,
}: EditorViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [trimStart, setTrimStart] = useState(clip?.trimStartSec ?? 0);
  const [trimEnd, setTrimEnd] = useState(clip?.trimEndSec ?? 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(clip?.trimStartSec ?? 0);
  const [gameVolume, setGameVolume] = useState(100);
  const [micVolume, setMicVolume] = useState(100);
  const [micMuted, setMicMuted] = useState(false);
  const [exportPreset, setExportPreset] =
    useState<TrimExportRequest["preset"]>("discord_10mb");
  const [waveform, setWaveform] = useState<number[]>([]);
  const [isExporting, setIsExporting] = useState(false);
  const [lastExport, setLastExport] = useState<ExportResult | null>(null);

  useEffect(() => {
    setTrimStart(clip?.trimStartSec ?? 0);
    setTrimEnd(clip?.trimEndSec ?? 0);
    setPlayhead(clip?.trimStartSec ?? 0);
    setIsPlaying(false);
    setLastExport(null);

    let cancelled = false;
    setWaveform([]);
    if (clip?.filePath) {
      void fetchClipWaveform(clip.filePath, 48).then((peaks) => {
        if (!cancelled) {
          setWaveform(peaks);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [clip?.id, clip?.filePath, clip?.trimStartSec, clip?.trimEndSec]);

  if (!clip) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#13151e] text-zinc-500">
          <Scissors className="h-5 w-5" />
        </div>
        <h1 className="text-base font-semibold text-white">
          Kein Clip für den Editor ausgewählt
        </h1>
        <p className="max-w-sm text-xs text-zinc-400">
          Importiere eine lokale Videodatei oder wähle einen aufgenommenen Clip
          aus der Übersicht, um ihn zu trimmen und zu exportieren.
        </p>
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg border border-white/[0.08] bg-[#141720] px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:text-white"
          >
            Zur Startseite
          </button>
          <button
            type="button"
            onClick={onTriggerImport}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-500"
          >
            <Upload className="h-3.5 w-3.5" />
            Video importieren
          </button>
        </div>
      </div>
    );
  }

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video || !clip.videoUrl) return;
    if (video.paused) {
      if (video.currentTime < trimStart || video.currentTime >= trimEnd) {
        video.currentTime = trimStart;
      }
      void video.play();
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const handleExportClick = async () => {
    setIsExporting(true);
    try {
      const result = await onExport(clip, exportPreset, {
        gameVolumePct: gameVolume,
        micVolumePct: micVolume,
        micMuted,
      });
      if (result) {
        setLastExport(result);
      }
    } finally {
      setIsExporting(false);
    }
  };

  const trimmedLength = Math.max(0, trimEnd - trimStart);
  const safeDuration = Math.max(1, clip.durationSec);

  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141720] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.06] hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Zurück
          </button>
          <div>
            <p className="text-xs font-semibold" style={{ color: clip.gameColor }}>
              {clip.game}
            </p>
            <h1 className="text-lg font-bold leading-tight text-white">
              {clip.title}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={exportPreset}
            onChange={(e) =>
              setExportPreset(e.target.value as TrimExportRequest["preset"])
            }
            className="rounded-lg border border-white/[0.08] bg-[#141720] px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-violet-500/50"
          >
            <option value="discord_10mb">Discord (10 MB)</option>
            <option value="discord_25mb">Discord Nitro (25 MB)</option>
            <option value="lossless">Original Lossless (Stream Copy)</option>
          </select>

          <button
            type="button"
            disabled={isExporting || trimmedLength === 0}
            onClick={() => void handleExportClick()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_0_16px_rgba(124,58,237,0.4)] transition hover:bg-violet-500 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {isExporting ? "Exportiere..." : "Exportieren"}
          </button>
        </div>
      </div>

      {/* Export result banner */}
      {lastExport && (
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-100">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            <span>
              Export gespeichert: <strong>{lastExport.file_name}</strong> (
              {(lastExport.size_bytes / (1024 * 1024)).toFixed(2)} MB)
            </span>
          </div>
          <button
            type="button"
            onClick={() => onRevealExport(lastExport.output_path)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
          >
            <FolderOpen className="h-3 w-3" />
            Im Explorer zeigen
          </button>
        </div>
      )}

      {/* Main video stage */}
      <div className="relative mx-auto aspect-video w-full max-w-3xl overflow-hidden rounded-2xl border border-white/[0.08] bg-black shadow-2xl">
        {clip.videoUrl ? (
          <video
            ref={videoRef}
            src={clip.videoUrl}
            poster={clip.thumbnailUrl}
            playsInline
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime;
              setPlayhead(Math.floor(t));
              if (trimEnd > 0 && t >= trimEnd) {
                e.currentTarget.pause();
                setIsPlaying(false);
              }
            }}
            onEnded={() => setIsPlaying(false)}
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#10121b] text-zinc-500">
            <Film className="h-10 w-10" />
            <span className="text-xs">Keine Videovorschau geladen</span>
          </div>
        )}

        {clip.videoUrl && (
          <button
            type="button"
            onClick={togglePlay}
            className="absolute inset-0 flex items-center justify-center bg-black/15 transition hover:bg-black/25"
            aria-label={isPlaying ? "Pause" : "Abspielen"}
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-violet-600/95 text-white shadow-[0_0_28px_rgba(124,58,237,0.6)]">
              {isPlaying ? (
                <Pause className="h-6 w-6 fill-current" />
              ) : (
                <Play className="h-6 w-6 translate-x-[2px] fill-current" />
              )}
            </span>
          </button>
        )}

        <div className="absolute right-3 bottom-3 rounded-md bg-black/75 px-2.5 py-1 font-mono text-xs tabular-nums text-white backdrop-blur-sm">
          {formatDuration(playhead)} / {formatDuration(clip.durationSec)}
        </div>
      </div>

      {/* Timeline & Multi-Track Audio Panel */}
      <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-4 lg:grid-cols-3">
        <section className="rounded-2xl border border-white/[0.07] bg-[#13151e] p-4 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Scissors className="h-4 w-4 text-violet-400" />
              Timeline &amp; Trimming
            </div>
            <span className="rounded-md bg-violet-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-violet-300">
              Auswahl: {formatShortTime(trimStart)} – {formatShortTime(trimEnd)} (
              {trimmedLength}s)
            </span>
          </div>

          {waveform.length > 0 && (
            <div className="mb-4 flex h-12 items-end gap-1 rounded-xl border border-white/[0.06] bg-[#0e1017] p-2.5">
              {waveform.map((height, idx) => {
                const sec = (idx / waveform.length) * safeDuration;
                const inRange = sec >= trimStart && sec <= trimEnd;
                const isCurrent =
                  Math.abs(sec - playhead) < safeDuration / waveform.length;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      const target = Math.round(sec);
                      setPlayhead(target);
                      if (videoRef.current) {
                        videoRef.current.currentTime = target;
                      }
                    }}
                    aria-label={`Zu Sekunde ${Math.round(sec)} springen`}
                    className="flex h-full flex-1 items-end"
                  >
                    <span
                      className={`w-full rounded-full transition-colors ${
                        isCurrent
                          ? "bg-white"
                          : inRange
                            ? "bg-violet-500"
                            : "bg-zinc-700/50"
                      }`}
                      style={{ height: `${Math.max(16, height)}%` }}
                    />
                  </button>
                );
              })}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <label className="block text-xs text-zinc-400">
              Start ({formatShortTime(trimStart)})
              <input
                type="range"
                min={0}
                max={Math.max(0, trimEnd - 1)}
                value={trimStart}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setTrimStart(next);
                  setPlayhead(next);
                  if (videoRef.current) videoRef.current.currentTime = next;
                  onUpdateTrim(clip.id, next, trimEnd);
                }}
                className="mt-1.5 w-full accent-violet-500"
              />
            </label>

            <label className="block text-xs text-zinc-400">
              Ende ({formatShortTime(trimEnd)})
              <input
                type="range"
                min={Math.min(safeDuration, trimStart + 1)}
                max={safeDuration}
                value={trimEnd}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setTrimEnd(next);
                  onUpdateTrim(clip.id, trimStart, next);
                }}
                className="mt-1.5 w-full accent-violet-500"
              />
            </label>
          </div>
        </section>

        {/* Multi-Track Audio Mixer */}
        <section className="rounded-2xl border border-white/[0.07] bg-[#13151e] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-semibold text-white">
              Audio-Spuren (WASAPI)
            </h2>
            {typeof clip.audioTracks === "number" && (
              <span className="font-mono text-[10px] text-zinc-500">
                {clip.audioTracks} {clip.audioTracks === 1 ? "Spur" : "Spuren"}
              </span>
            )}
          </div>

          <div className="space-y-4">
            <div>
              <div className="mb-1 flex items-center justify-between text-xs text-zinc-300">
                <span className="inline-flex items-center gap-1.5">
                  <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                  Game Audio
                </span>
                <span className="font-mono text-[11px] text-zinc-400">
                  {gameVolume}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={200}
                value={gameVolume}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setGameVolume(val);
                  if (videoRef.current) {
                    videoRef.current.volume = Math.min(1, val / 100);
                  }
                }}
                className="w-full accent-emerald-500"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-xs text-zinc-300">
                <button
                  type="button"
                  onClick={() => setMicMuted((m) => !m)}
                  className="inline-flex items-center gap-1.5 hover:text-white"
                >
                  {micMuted ? (
                    <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                  ) : (
                    <Mic className="h-3.5 w-3.5 text-violet-400" />
                  )}
                  Mikrofon
                </button>
                <span className="font-mono text-[11px] text-zinc-400">
                  {micMuted ? "Stumm" : `${micVolume}%`}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={200}
                disabled={micMuted}
                value={micMuted ? 0 : micVolume}
                onChange={(e) => setMicVolume(Number(e.target.value))}
                className="w-full accent-violet-500 disabled:opacity-40"
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
