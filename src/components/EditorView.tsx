import { useEffect, useRef, useState } from "react";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  FolderOpen,
  Maximize2,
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
import { EditorInspector } from "./EditorInspector";
import { EditorTimeline } from "./EditorTimeline";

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

  // Reset editor local state only when switching to a different clip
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip?.id]);

  // Load multi-track waveforms only when clip identity or audio streams change
  useEffect(() => {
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
  }, [clip?.id, clip?.filePath, clip?.audioTracks]);

  // Keep video element volume/mute in sync
  useEffect(() => {
    if (!videoRef.current) return;
    videoRef.current.muted = masterMuted || gameMuted;
    videoRef.current.volume = Math.min(1, Math.max(0, gameVolume / 100));
  }, [masterMuted, gameMuted, gameVolume]);

  const safeDuration = Math.max(1, clip?.durationSec ?? 1);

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

  const createdFormatted = new Date(clip.createdAtMs).toLocaleString("de-DE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const roles = clip.audioTrackRoles;
  let track1Wave: number[] = [];
  let track2Wave: number[] = [];
  let track3Wave: number[] = [];

  if (roles.length > 0) {
    const gameIdx = roles.indexOf("game");
    const chatIdx = roles.indexOf("chat");
    const micIdx = roles.indexOf("mic");
    if (gameIdx >= 0) track1Wave = trackWaveforms[gameIdx] ?? [];
    if (chatIdx >= 0) track2Wave = trackWaveforms[chatIdx] ?? [];
    if (micIdx >= 0) track3Wave = trackWaveforms[micIdx] ?? [];
  } else {
    const audioTrackCount = clip.audioTracks ?? trackWaveforms.length;
    track1Wave = trackWaveforms[0] ?? [];
    track2Wave = audioTrackCount >= 3 ? (trackWaveforms[1] ?? []) : [];
    track3Wave =
      audioTrackCount >= 3
        ? (trackWaveforms[2] ?? [])
        : audioTrackCount === 2
          ? (trackWaveforms[1] ?? [])
          : [];
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-[#0b0c10]">
      {/* Top Clip Metadata Bar */}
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

        {inspectorOpen && (
          <EditorInspector
            clip={clip}
            aspectRatio={aspectRatio}
            title={title}
            description={description}
            exportPreset={exportPreset}
            lastExport={lastExport}
            onChangeAspectRatio={(mode) => {
              setAspectRatio(mode);
              onSaveClipDetails(clip.id, { aspect_ratio: mode });
            }}
            onChangeTitle={setTitle}
            onChangeDescription={setDescription}
            onCommitDetails={handleSaveEdits}
            onToggleFavorite={() =>
              onSaveClipDetails(clip.id, { is_favorite: !clip.isFavorite })
            }
            onChangeExportPreset={setExportPreset}
            onRevealFile={onRevealFile}
          />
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

      <EditorTimeline
        durationSec={clip.durationSec}
        safeDuration={safeDuration}
        playhead={playhead}
        trimStart={trimStart}
        trimEnd={trimEnd}
        gameVolume={gameVolume}
        gameMuted={gameMuted}
        chatVolume={chatVolume}
        chatMuted={chatMuted}
        micVolume={micVolume}
        micMuted={micMuted}
        track1Wave={track1Wave}
        track2Wave={track2Wave}
        track3Wave={track3Wave}
        onSeek={seekTo}
        onChangeTrimStart={setTrimStart}
        onChangeTrimEnd={setTrimEnd}
        onCommitTrim={(startSec, endSec) =>
          onSaveClipDetails(clip.id, {
            trim_start_sec: Math.round(startSec),
            trim_end_sec: Math.round(endSec),
          })
        }
        onChangeGameVolume={setGameVolume}
        onCommitGameVolume={(vol) =>
          onSaveClipDetails(clip.id, { game_volume_pct: vol })
        }
        onToggleGameMute={() => {
          const next = !gameMuted;
          setGameMuted(next);
          onSaveClipDetails(clip.id, { game_muted: next });
        }}
        onChangeChatVolume={setChatVolume}
        onCommitChatVolume={(vol) =>
          onSaveClipDetails(clip.id, { chat_volume_pct: vol })
        }
        onToggleChatMute={() => {
          const next = !chatMuted;
          setChatMuted(next);
          onSaveClipDetails(clip.id, { chat_muted: next });
        }}
        onChangeMicVolume={setMicVolume}
        onCommitMicVolume={(vol) =>
          onSaveClipDetails(clip.id, { mic_volume_pct: vol })
        }
        onToggleMicMute={() => {
          const next = !micMuted;
          setMicMuted(next);
          onSaveClipDetails(clip.id, { mic_muted: next });
        }}
      />
    </div>
  );
}
