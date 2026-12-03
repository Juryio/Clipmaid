import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  FolderOpen,
  Maximize2,
  Mic,
  Monitor,
  MoreVertical,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  SkipBack,
  SkipForward,
  Smartphone,
  Star,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { fetchClipTrackWaveforms } from "../services/tauriBridge";
import { formatShortTime } from "../utils/format";
import type {
  AspectRatioMode,
  ClipItem,
  ExportResult,
  TrimExportRequest,
  UpdateClipMetadataRequest,
} from "../types/clipmaid";

interface EditorViewProps {
  clip: ClipItem | null;
  hasPrev: boolean;
  hasNext: boolean;
  onPrevClip: () => void;
  onNextClip: () => void;
  onBack: () => void;
  onTriggerImport: () => void;
  onSaveClipDetails: (
    clipId: string,
    patch: Omit<UpdateClipMetadataRequest, "file_path">,
  ) => void;
  onCaptureSnapshot: (clip: ClipItem, timestampSec: number) => Promise<void>;
  onRevealFile: (filePath: string) => void;
  onExport: (
    clip: ClipItem,
    preset: TrimExportRequest["preset"],
    params: {
      startSec: number;
      endSec: number;
      aspectRatio: AspectRatioMode;
      gameVolumePct: number;
      gameMuted: boolean;
      chatVolumePct: number;
      chatMuted: boolean;
      micVolumePct: number;
      micMuted: boolean;
    },
  ) => Promise<ExportResult | null>;
}

type DragTarget = "playhead" | "start" | "end" | null;

export function EditorView({
  clip,
  hasPrev,
  hasNext,
  onPrevClip,
  onNextClip,
  onBack,
  onTriggerImport,
  onSaveClipDetails,
  onCaptureSnapshot,
  onRevealFile,
  onExport,
}: EditorViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const dragTargetRef = useRef<DragTarget>(null);

  const [trimStart, setTrimStart] = useState(clip?.trimStartSec ?? 0);
  const [trimEnd, setTrimEnd] = useState(clip?.trimEndSec ?? 0);
  const [playhead, setPlayhead] = useState(clip?.trimStartSec ?? 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [masterMuted, setMasterMuted] = useState(false);

  const [aspectRatio, setAspectRatio] = useState<AspectRatioMode>(
    clip?.aspectRatio ?? "original",
  );
  const [title, setTitle] = useState(clip?.title ?? "");
  const [description, setDescription] = useState(clip?.description ?? "");

  const [gameVolume, setGameVolume] = useState(clip?.gameVolumePct ?? 100);
  const [gameMuted, setGameMuted] = useState(clip?.gameMuted ?? false);
  const [chatVolume, setChatVolume] = useState(clip?.chatVolumePct ?? 100);
  const [chatMuted, setChatMuted] = useState(clip?.chatMuted ?? false);
  const [micVolume, setMicVolume] = useState(clip?.micVolumePct ?? 100);
  const [micMuted, setMicMuted] = useState(clip?.micMuted ?? false);

  const [exportPreset, setExportPreset] =
    useState<TrimExportRequest["preset"]>("discord_10mb");
  const [trackWaveforms, setTrackWaveforms] = useState<number[][]>([]);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [lastExport, setLastExport] = useState<ExportResult | null>(null);

  useEffect(() => {
    setTrimStart(clip?.trimStartSec ?? 0);
    setTrimEnd(clip?.trimEndSec ?? 0);
    setPlayhead(clip?.trimStartSec ?? 0);
    setIsPlaying(false);
    setAspectRatio(clip?.aspectRatio ?? "original");
    setTitle(clip?.title ?? "");
    setDescription(clip?.description ?? "");
    setGameVolume(clip?.gameVolumePct ?? 100);
    setGameMuted(clip?.gameMuted ?? false);
    setChatVolume(clip?.chatVolumePct ?? 100);
    setChatMuted(clip?.chatMuted ?? false);
    setMicVolume(clip?.micVolumePct ?? 100);
    setMicMuted(clip?.micMuted ?? false);
    setLastExport(null);

    let cancelled = false;
    setTrackWaveforms([]);
    if (clip?.filePath) {
      void fetchClipTrackWaveforms(
        clip.filePath,
        clip.audioTracks ?? 0,
        72,
      ).then((waves) => {
        if (!cancelled) {
          setTrackWaveforms(waves);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [
    clip?.id,
    clip?.filePath,
    clip?.audioTracks,
    clip?.trimStartSec,
    clip?.trimEndSec,
    clip?.aspectRatio,
    clip?.title,
    clip?.description,
    clip?.gameVolumePct,
    clip?.gameMuted,
    clip?.chatVolumePct,
    clip?.chatMuted,
    clip?.micVolumePct,
    clip?.micMuted,
  ]);

  // Keep video element volume/mute in sync
  useEffect(() => {
    if (!videoRef.current) return;
    videoRef.current.muted = masterMuted || gameMuted;
    videoRef.current.volume = Math.min(1, Math.max(0, gameVolume / 100));
  }, [masterMuted, gameMuted, gameVolume]);

  const safeDuration = Math.max(1, clip?.durationSec ?? 1);

  const rulerTicks = useMemo(() => {
    const step = safeDuration <= 30 ? 5 : safeDuration <= 90 ? 10 : 15;
    const ticks: number[] = [];
    for (let s = 0; s <= safeDuration; s += step) {
      ticks.push(s);
    }
    if (ticks[ticks.length - 1] !== safeDuration) {
      ticks.push(safeDuration);
    }
    return ticks;
  }, [safeDuration]);

  if (!clip) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#13151e] text-zinc-500">
          <Scissors className="h-5 w-5" />
        </div>
        <h1 className="text-base font-semibold text-white">
          Kein Clip für den Trimmer ausgewählt
        </h1>
        <p className="max-w-sm text-xs text-zinc-400">
          Importiere eine lokale Videodatei oder wähle einen aufgenommenen Clip
          aus der Übersicht, um Audio-Spuren zu mischen und zu schneiden.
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

  const seekTo = (sec: number) => {
    const clamped = Math.max(0, Math.min(safeDuration, sec));
    setPlayhead(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video || !clip.videoUrl) return;
    if (video.paused) {
      if (video.currentTime < trimStart || video.currentTime >= trimEnd) {
        video.currentTime = trimStart;
        setPlayhead(trimStart);
      }
      void video.play();
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const handleSaveEdits = () => {
    onSaveClipDetails(clip.id, {
      title,
      description,
      aspect_ratio: aspectRatio,
      trim_start_sec: Math.round(trimStart),
      trim_end_sec: Math.round(trimEnd),
      game_volume_pct: gameVolume,
      game_muted: gameMuted,
      chat_volume_pct: chatVolume,
      chat_muted: chatMuted,
      mic_volume_pct: micVolume,
      mic_muted: micMuted,
    });
  };

  const handleExportClick = async (
    presetOverride?: TrimExportRequest["preset"],
  ) => {
    setIsExporting(true);
    handleSaveEdits();
    try {
      const result = await onExport(clip, presetOverride ?? exportPreset, {
        startSec: trimStart,
        endSec: Math.max(trimStart + 1, trimEnd),
        aspectRatio,
        gameVolumePct: gameVolume,
        gameMuted,
        chatVolumePct: chatVolume,
        chatMuted,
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

  const secFromPointer = (clientX: number): number => {
    const el = timelineRef.current;
    if (!el) return playhead;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * safeDuration);
  };

  const handleTimelinePointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    target: DragTarget,
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragTargetRef.current = target;
    const sec = secFromPointer(e.clientX);
    if (target === "start") {
      const next = Math.min(sec, Math.max(0, trimEnd - 1));
      setTrimStart(next);
      seekTo(next);
    } else if (target === "end") {
      const next = Math.max(sec, Math.min(safeDuration, trimStart + 1));
      setTrimEnd(next);
    } else if (target === "playhead") {
      seekTo(sec);
    }
  };

  const handleTimelinePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = dragTargetRef.current;
    if (!target) return;
    const sec = secFromPointer(e.clientX);
    if (target === "start") {
      const next = Math.min(sec, Math.max(0, trimEnd - 1));
      setTrimStart(next);
      seekTo(next);
    } else if (target === "end") {
      const next = Math.max(sec, Math.min(safeDuration, trimStart + 1));
      setTrimEnd(next);
    } else if (target === "playhead") {
      seekTo(sec);
    }
  };

  const handleTimelinePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragTargetRef.current) return;
    dragTargetRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured
    }
    onSaveClipDetails(clip.id, {
      trim_start_sec: Math.round(trimStart),
      trim_end_sec: Math.round(trimEnd),
    });
  };

  const startPct = (trimStart / safeDuration) * 100;
  const endPct = (trimEnd / safeDuration) * 100;
  const playheadPct = (playhead / safeDuration) * 100;
  const createdFormatted = new Date(clip.createdAtMs).toLocaleString("de-DE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const audioTrackCount = clip.audioTracks ?? trackWaveforms.length;
  const track1Wave = trackWaveforms[0] ?? [];
  const track2Wave =
    audioTrackCount >= 3 ? (trackWaveforms[1] ?? []) : [];
  const track3Wave =
    audioTrackCount >= 3
      ? (trackWaveforms[2] ?? [])
      : audioTrackCount === 2
        ? (trackWaveforms[1] ?? [])
        : [];

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-[#0b0c10]">
      {/* Top Clip Metadata Bar (SteelSeries Moments style) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#10121a] px-4 py-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!hasPrev}
              onClick={onPrevClip}
              title="Vorheriger Clip"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.07] bg-[#151822] text-zinc-300 transition hover:bg-white/[0.08] disabled:opacity-35"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={!hasNext}
              onClick={onNextClip}
              title="Nächster Clip"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.07] bg-[#151822] text-zinc-300 transition hover:bg-white/[0.08] disabled:opacity-35"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <span className="text-zinc-400">
            Erstellt:{" "}
            <strong className="font-medium text-zinc-200">
              {createdFormatted}
            </strong>
          </span>

          <span className="text-zinc-400">
            Qualität:{" "}
            <strong className="font-medium text-zinc-200">
              {clip.resolution}, {clip.fps} FPS
            </strong>
          </span>

          <span className="text-zinc-400">
            Größe:{" "}
            <strong className="font-medium text-zinc-200">
              {clip.sizeMb} MB
            </strong>
          </span>

          {clip.filePath && (
            <button
              type="button"
              onClick={() => onRevealFile(clip.filePath!)}
              title={clip.filePath}
              className="max-w-[260px] truncate text-left text-sky-400 underline-offset-2 hover:underline"
            >
              Standort: {clip.filePath}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onBack}
          title="Editor schließen"
          className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.07] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Main Middle Area: Video Stage + Right Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Video Stage */}
        <div
          ref={stageRef}
          className="relative flex min-w-0 flex-1 items-center justify-center bg-[#08090d] p-4"
        >
          <div className="relative flex h-full max-h-full w-full items-center justify-center overflow-hidden rounded-xl border border-white/[0.06] bg-black">
            {clip.videoUrl ? (
              <video
                ref={videoRef}
                src={clip.videoUrl}
                poster={clip.thumbnailUrl}
                playsInline
                onTimeUpdate={(e) => {
                  const t = e.currentTarget.currentTime;
                  setPlayhead(t);
                  if (trimEnd > 0 && t >= trimEnd) {
                    e.currentTarget.pause();
                    setIsPlaying(false);
                  }
                }}
                onEnded={() => setIsPlaying(false)}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-zinc-500">
                <Film className="h-10 w-10" />
                <span className="text-xs">Keine Videovorschau geladen</span>
              </div>
            )}

            {/* 9:16 Live Vertical Crop Guide Overlay */}
            {aspectRatio === "9:16" && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-full flex-1 bg-black/65" />
                <div className="aspect-[9/16] h-full border-x-2 border-emerald-400/90 shadow-[0_0_24px_rgba(16,185,129,0.25)]" />
                <div className="h-full flex-1 bg-black/65" />
              </div>
            )}

            {clip.videoUrl && !isPlaying && (
              <button
                type="button"
                onClick={togglePlay}
                aria-label="Abspielen"
                className="absolute inset-0 flex items-center justify-center bg-black/10 transition hover:bg-black/20"
              >
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-violet-600/95 text-white shadow-[0_0_28px_rgba(124,58,237,0.6)]">
                  <Play className="h-6 w-6 translate-x-[2px] fill-current" />
                </span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setInspectorOpen((o) => !o)}
            title={inspectorOpen ? "Details ausblenden" : "Details einblenden"}
            className="absolute top-6 right-6 flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-[#13151e]/90 text-zinc-300 backdrop-blur-sm transition hover:text-white"
          >
            {inspectorOpen ? (
              <PanelRightClose className="h-4 w-4" />
            ) : (
              <PanelRightOpen className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Right Inspector Panel (Canvas Size, Clip Details, Export) */}
        {inspectorOpen && (
          <aside className="flex w-[270px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-white/[0.06] bg-[#11131b] p-4">
            {/* LEINWANDGRÖSSE */}
            <div>
              <h2 className="mb-2 text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                Leinwandgröße
              </h2>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAspectRatio("original");
                    onSaveClipDetails(clip.id, { aspect_ratio: "original" });
                  }}
                  className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition ${
                    aspectRatio === "original"
                      ? "border-emerald-400/70 bg-emerald-500/10 text-white"
                      : "border-white/[0.07] bg-[#161923] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Monitor className="h-5 w-5" />
                  Original
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAspectRatio("9:16");
                    onSaveClipDetails(clip.id, { aspect_ratio: "9:16" });
                  }}
                  className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition ${
                    aspectRatio === "9:16"
                      ? "border-emerald-400/70 bg-emerald-500/10 text-white"
                      : "border-white/[0.07] bg-[#161923] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Smartphone className="h-5 w-5" />
                  9:16
                </button>
              </div>
            </div>

            {/* CLIP-DETAILS */}
            <div className="space-y-3 border-t border-white/[0.06] pt-3">
              <h2 className="text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                Clip-Details
              </h2>

              <label className="block text-[11px] text-zinc-400">
                Titel
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onBlur={handleSaveEdits}
                  className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-violet-500/60"
                />
              </label>

              <div className="flex items-center justify-between">
                <span className="text-[11px] text-zinc-400">Favorit / Tag</span>
                <button
                  type="button"
                  onClick={() =>
                    onSaveClipDetails(clip.id, { is_favorite: !clip.isFavorite })
                  }
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition ${
                    clip.isFavorite
                      ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                      : "border-white/[0.08] bg-[#0e1017] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Star
                    className={`h-3.5 w-3.5 ${clip.isFavorite ? "fill-amber-400" : ""}`}
                  />
                  {clip.isFavorite ? "Favorit" : "Markieren"}
                </button>
              </div>

              <label className="block text-[11px] text-zinc-400">
                Beschreibung
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  onBlur={handleSaveEdits}
                  placeholder="Beschreibung hier eingeben"
                  className="mt-1 w-full resize-none rounded-lg border border-white/[0.08] bg-[#0e1017] px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-violet-500/60"
                />
              </label>
            </div>

            {/* EXPORT PRESET */}
            <div className="space-y-2.5 border-t border-white/[0.06] pt-3">
              <h2 className="text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                Export-Ziel
              </h2>
              <select
                value={exportPreset}
                onChange={(e) =>
                  setExportPreset(
                    e.target.value as TrimExportRequest["preset"],
                  )
                }
                className="w-full rounded-lg border border-white/[0.08] bg-[#0e1017] px-2.5 py-1.5 text-xs text-zinc-200 outline-none focus:border-violet-500/60"
              >
                <option value="discord_10mb">Discord (10 MB)</option>
                <option value="discord_25mb">Discord Nitro (25 MB)</option>
                <option value="lossless">Original Lossless (Stream Copy)</option>
              </select>

              {lastExport && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-100">
                  <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Export fertig (
                    {(lastExport.size_bytes / (1024 * 1024)).toFixed(2)} MB)
                  </div>
                  <p className="mt-1 truncate text-zinc-300">
                    {lastExport.file_name}
                  </p>
                  <button
                    type="button"
                    onClick={() => onRevealFile(lastExport.output_path)}
                    className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300 hover:underline"
                  >
                    <FolderOpen className="h-3 w-3" />
                    Im Explorer öffnen
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Transport Controls & Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] bg-[#11131b] px-4 py-2">
        <div className="text-[11px] font-mono text-zinc-400">
          Trimm:{" "}
          <span className="text-emerald-400">
            {formatShortTime(trimStart)} – {formatShortTime(trimEnd)}
          </span>{" "}
          ({Math.max(1, Math.round(trimEnd - trimStart))}s)
        </div>

        {/* Center transport cluster */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!clip.filePath}
            onClick={() => void onCaptureSnapshot(clip, playhead)}
            title="Frame-Snapshot als PNG speichern"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.07] hover:text-white disabled:opacity-40"
          >
            <Camera className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setMasterMuted((m) => !m)}
            title={masterMuted ? "Ton aktivieren" : "Ton stummschalten"}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.07] hover:text-white"
          >
            {masterMuted ? (
              <VolumeX className="h-4 w-4 text-rose-400" />
            ) : (
              <Volume2 className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => seekTo(trimStart)}
            title="Zum Schnitt-Anfang springen"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.07] hover:text-white"
          >
            <SkipBack className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => seekTo(playhead - 5)}
            title="5 Sekunden zurück"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.07] hover:text-white"
          >
            <RotateCcw className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            title={isPlaying ? "Pause" : "Abspielen"}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-zinc-950 shadow transition hover:scale-105"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4 fill-current" />
            ) : (
              <Play className="h-4 w-4 translate-x-[1px] fill-current" />
            )}
          </button>

          <button
            type="button"
            onClick={() => seekTo(playhead + 5)}
            title="5 Sekunden vor"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.07] hover:text-white"
          >
            <RotateCw className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => seekTo(trimEnd)}
            title="Zum Schnitt-Ende springen"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.07] hover:text-white"
          >
            <SkipForward className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => void stageRef.current?.requestFullscreen().catch(() => {})}
            title="Vollbild"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.07] hover:text-white"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>

        {/* Right Save + Export buttons */}
        <div className="relative flex items-center gap-2">
          <button
            type="button"
            onClick={handleSaveEdits}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-[#181b25] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08]"
          >
            <Save className="h-3.5 w-3.5 text-emerald-400" />
            Schnitt speichern
          </button>

          <button
            type="button"
            disabled={isExporting || trimEnd <= trimStart}
            onClick={() => void handleExportClick()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_0_16px_rgba(124,58,237,0.4)] transition hover:bg-violet-500 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {isExporting ? "Exportiert..." : "Clip exportieren"}
          </button>

          <button
            type="button"
            onClick={() => setMenuOpen((m) => !m)}
            aria-label="Weitere Export-Optionen"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-[#181b25] text-zinc-300 hover:text-white"
          >
            <MoreVertical className="h-4 w-4" />
          </button>

          {menuOpen && (
            <div className="absolute right-0 bottom-10 z-30 w-52 rounded-xl border border-white/[0.1] bg-[#181b26] p-1.5 shadow-2xl">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void handleExportClick("lossless");
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/[0.06]"
              >
                <Scissors className="h-3.5 w-3.5 text-violet-400" />
                Als Lossless exportieren
              </button>
              {clip.filePath && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onRevealFile(clip.filePath!);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/[0.06]"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                  Quelldatei im Explorer
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom 4-Lane Synchronized Multi-Track Timeline */}
      <div className="flex shrink-0 border-t border-white/[0.06] bg-[#0e1017] select-none">
        {/* Left Track Headers & Sliders */}
        <div className="flex w-[210px] shrink-0 flex-col border-r border-white/[0.06] bg-[#10121a]">
          <div className="flex h-7 items-center justify-between border-b border-white/[0.06] px-3 font-mono text-[11px] text-zinc-300">
            <span>
              {formatShortTime(playhead)} / {formatShortTime(clip.durationSec)}
            </span>
          </div>

          <div className="flex h-10 items-center px-3 text-xs font-medium text-zinc-200 border-b border-white/[0.05]">
            Clip-Spur
          </div>

          {/* Track 1: Audiogerät (Emerald) */}
          <div className="flex h-11 flex-col justify-center border-b border-white/[0.05] px-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-emerald-400">Audiogerät</span>
              <span className="font-mono text-[10px] text-zinc-400">
                {gameMuted ? "Stumm" : `${gameVolume}%`}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = !gameMuted;
                  setGameMuted(next);
                  onSaveClipDetails(clip.id, { game_muted: next });
                }}
                className="text-zinc-400 hover:text-white"
              >
                {gameMuted ? (
                  <VolumeX className="h-3 w-3 text-rose-400" />
                ) : (
                  <Volume2 className="h-3 w-3 text-emerald-400" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={200}
                disabled={gameMuted}
                value={gameMuted ? 0 : gameVolume}
                onChange={(e) => setGameVolume(Number(e.target.value))}
                onMouseUp={() =>
                  onSaveClipDetails(clip.id, { game_volume_pct: gameVolume })
                }
                className="h-1 flex-1 accent-emerald-400 disabled:opacity-40"
              />
            </div>
          </div>

          {/* Track 2: Chatgerät (Sky Blue) */}
          <div className="flex h-11 flex-col justify-center border-b border-white/[0.05] px-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-sky-400">Chatgerät</span>
              <span className="font-mono text-[10px] text-zinc-400">
                {chatMuted ? "Stumm" : `${chatVolume}%`}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = !chatMuted;
                  setChatMuted(next);
                  onSaveClipDetails(clip.id, { chat_muted: next });
                }}
                className="text-zinc-400 hover:text-white"
              >
                {chatMuted ? (
                  <VolumeX className="h-3 w-3 text-rose-400" />
                ) : (
                  <Volume2 className="h-3 w-3 text-sky-400" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={200}
                disabled={chatMuted}
                value={chatMuted ? 0 : chatVolume}
                onChange={(e) => setChatVolume(Number(e.target.value))}
                onMouseUp={() =>
                  onSaveClipDetails(clip.id, { chat_volume_pct: chatVolume })
                }
                className="h-1 flex-1 accent-sky-400 disabled:opacity-40"
              />
            </div>
          </div>

          {/* Track 3: Mikrofon (Amber) */}
          <div className="flex h-11 flex-col justify-center px-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-amber-400">Mikrofon</span>
              <span className="font-mono text-[10px] text-zinc-400">
                {micMuted ? "Stumm" : `${micVolume}%`}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = !micMuted;
                  setMicMuted(next);
                  onSaveClipDetails(clip.id, { mic_muted: next });
                }}
                className="text-zinc-400 hover:text-white"
              >
                {micMuted ? (
                  <VolumeX className="h-3 w-3 text-rose-400" />
                ) : (
                  <Mic className="h-3 w-3 text-amber-400" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={200}
                disabled={micMuted}
                value={micMuted ? 0 : micVolume}
                onChange={(e) => setMicVolume(Number(e.target.value))}
                onMouseUp={() =>
                  onSaveClipDetails(clip.id, { mic_volume_pct: micVolume })
                }
                className="h-1 flex-1 accent-amber-400 disabled:opacity-40"
              />
            </div>
          </div>
        </div>

        {/* Right Interactive Timeline Canvas */}
        <div
          ref={timelineRef}
          onPointerDown={(e) => handleTimelinePointerDown(e, "playhead")}
          onPointerMove={handleTimelinePointerMove}
          onPointerUp={handleTimelinePointerUp}
          className="relative flex-1 cursor-pointer overflow-hidden bg-[#0b0d13]"
        >
          {/* Ruler */}
          <div className="relative h-7 border-b border-white/[0.06] bg-[#10121a]">
            {rulerTicks.map((tick) => {
              const leftPct = (tick / safeDuration) * 100;
              return (
                <div
                  key={tick}
                  style={{ left: `${leftPct}%` }}
                  className="absolute top-0 flex h-full -translate-x-1/2 flex-col items-center justify-end pb-1"
                >
                  <span className="font-mono text-[10px] text-zinc-500">
                    {formatShortTime(tick)}
                  </span>
                  <span className="mt-0.5 h-1.5 w-[1px] bg-zinc-600" />
                </div>
              );
            })}
          </div>

          {/* Lane 0: Video Trim Track */}
          <div className="relative h-10 border-b border-white/[0.05] bg-[#131621]/60">
            <div
              style={{
                left: `${startPct}%`,
                width: `${Math.max(1, endPct - startPct)}%`,
              }}
              className="absolute inset-y-1 rounded border-y-2 border-emerald-400/80 bg-emerald-500/10"
            />
          </div>

          {/* Lane 1: Audiogerät (Emerald) */}
          <div
            className={`relative flex h-11 items-center gap-[2px] border-b border-white/[0.05] px-1 transition ${
              gameMuted ? "opacity-30" : "bg-emerald-950/25"
            }`}
          >
            {track1Wave.length > 0 ? (
              track1Wave.map((peak, idx) => (
                <span
                  key={idx}
                  className="flex-1 rounded-full bg-emerald-400/80"
                  style={{ height: `${Math.max(10, peak * 0.78)}%` }}
                />
              ))
            ) : (
              <div className="h-[2px] w-full rounded bg-emerald-500/40" />
            )}
          </div>

          {/* Lane 2: Chatgerät (Sky Blue) */}
          <div
            className={`relative flex h-11 items-center gap-[2px] border-b border-white/[0.05] px-1 transition ${
              chatMuted || track2Wave.length === 0
                ? "opacity-45 bg-sky-950/15"
                : "bg-sky-950/25"
            }`}
          >
            {track2Wave.length > 0 ? (
              track2Wave.map((peak, idx) => (
                <span
                  key={idx}
                  className="flex-1 rounded-full bg-sky-400/85"
                  style={{ height: `${Math.max(10, peak * 0.78)}%` }}
                />
              ))
            ) : (
              <div className="flex w-full items-center justify-center">
                <span className="h-[2px] w-full rounded bg-sky-500/35" />
              </div>
            )}
          </div>

          {/* Lane 3: Mikrofon (Amber) */}
          <div
            className={`relative flex h-11 items-center gap-[2px] px-1 transition ${
              micMuted || track3Wave.length === 0
                ? "opacity-45 bg-amber-950/15"
                : "bg-amber-950/25"
            }`}
          >
            {track3Wave.length > 0 ? (
              track3Wave.map((peak, idx) => (
                <span
                  key={idx}
                  className="flex-1 rounded-full bg-amber-400/85"
                  style={{ height: `${Math.max(10, peak * 0.78)}%` }}
                />
              ))
            ) : (
              <div className="h-[2px] w-full rounded bg-amber-500/35" />
            )}
          </div>

          {/* Dimmed Excluded Left & Right Trim Zones */}
          <div
            style={{ width: `${startPct}%` }}
            className="pointer-events-none absolute top-7 bottom-0 left-0 bg-black/55"
          />
          <div
            style={{ left: `${endPct}%`, right: 0 }}
            className="pointer-events-none absolute top-7 bottom-0 bg-black/55"
          />

          {/* Draggable Trim Start Bracket */}
          <div
            onPointerDown={(e) => handleTimelinePointerDown(e, "start")}
            style={{ left: `${startPct}%` }}
            title="Start-Schnittpunkt verschieben"
            className="absolute top-7 bottom-0 z-10 w-2.5 -translate-x-1/2 cursor-ew-resize bg-emerald-400/90 hover:bg-emerald-300"
          >
            <div className="mx-auto mt-2 h-6 w-0.5 rounded bg-zinc-950/70" />
          </div>

          {/* Draggable Trim End Bracket */}
          <div
            onPointerDown={(e) => handleTimelinePointerDown(e, "end")}
            style={{ left: `${endPct}%` }}
            title="End-Schnittpunkt verschieben"
            className="absolute top-7 bottom-0 z-10 w-2.5 -translate-x-1/2 cursor-ew-resize bg-emerald-400/90 hover:bg-emerald-300"
          >
            <div className="mx-auto mt-2 h-6 w-0.5 rounded bg-zinc-950/70" />
          </div>

          {/* Synchronized White Playhead Needle across all 4 lanes */}
          <div
            style={{ left: `${playheadPct}%` }}
            className="pointer-events-none absolute top-5 bottom-0 z-20 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_8px_rgba(255,255,255,0.65)]"
          >
            <div className="mx-auto -mt-0.5 h-2.5 w-2.5 rotate-45 bg-white" />
          </div>
        </div>
      </div>
    </div>
  );
}
