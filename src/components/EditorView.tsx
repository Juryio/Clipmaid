import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Camera,
  ChevronLeft,
  ChevronRight,
  Film,
  FolderOpen,
  Keyboard,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  Star,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  fetchClipAudioPreviewTracks,
  fetchClipFilmstrip,
  fetchClipTrackWaveforms,
} from "../services/tauriBridge";
import { formatTimecode } from "../utils/format";
import type {
  AspectRatioMode,
  ClipItem,
  ExportResult,
  TrimExportRequest,
  UpdateClipMetadataRequest,
} from "../types/clipmaid";
import { EditorInspector } from "./EditorInspector";
import {
  type AudioTrackRole,
  EditorTimeline,
  type TimelineAudioTrack,
} from "./EditorTimeline";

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
      trackVolumes?: Record<string, number>;
      trackMutes?: Record<string, boolean>;
    },
  ) => Promise<ExportResult | null>;
}

const SPEED_OPTIONS = [0.5, 1, 1.5, 2] as const;
const MIN_TRIM_SEC = 0.2;

function roundTenth(sec: number): number {
  return Math.round(sec * 10) / 10;
}

function formatTrackLabel(role: string): string {
  if (role === "game") return "Spiel / System";
  if (role === "chat") return "Chatgerät";
  if (role === "mic") return "Mikrofon";
  return role;
}

function buildInitialTrackVolumes(clip: ClipItem | null): Record<string, number> {
  if (!clip) return {};
  return {
    game: clip.gameVolumePct ?? 100,
    chat: clip.chatVolumePct ?? 100,
    mic: clip.micVolumePct ?? 100,
    ...(clip.trackVolumes ?? {}),
  };
}

function buildInitialTrackMutes(clip: ClipItem | null): Record<string, boolean> {
  if (!clip) return {};
  return {
    game: clip.gameMuted ?? false,
    chat: clip.chatMuted ?? false,
    mic: clip.micMuted ?? false,
    ...(clip.trackMutes ?? {}),
  };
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
  const secondaryAudioRefs = useRef<Record<number, HTMLAudioElement | null>>({});
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [trimStart, setTrimStart] = useState(clip?.trimStartSec ?? 0);
  const [trimEnd, setTrimEnd] = useState(clip?.trimEndSec ?? 0);
  const [playhead, setPlayhead] = useState(clip?.trimStartSec ?? 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopSelection, setLoopSelection] = useState(true);
  const [playbackSpeedIdx, setPlaybackSpeedIdx] = useState(1);
  const [masterMuted, setMasterMuted] = useState(false);
  const [soloTrack, setSoloTrack] = useState<AudioTrackRole | null>(null);

  const [aspectRatio, setAspectRatio] = useState<AspectRatioMode>(
    clip?.aspectRatio ?? "original",
  );
  const [title, setTitle] = useState(clip?.title ?? "");
  const [description, setDescription] = useState(clip?.description ?? "");

  const [trackVolumes, setTrackVolumes] = useState<Record<string, number>>(() =>
    buildInitialTrackVolumes(clip),
  );
  const [trackMutes, setTrackMutes] = useState<Record<string, boolean>>(() =>
    buildInitialTrackMutes(clip),
  );

  const [exportPreset, setExportPreset] =
    useState<TrimExportRequest["preset"]>("discord_10mb");
  const [trackWaveforms, setTrackWaveforms] = useState<number[][]>([]);
  const [filmstripUrl, setFilmstripUrl] = useState<string | undefined>(
    undefined,
  );
  const [audioPreviewUrls, setAudioPreviewUrls] = useState<
    (string | undefined)[]
  >([]);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [lastExport, setLastExport] = useState<ExportResult | null>(null);

  const safeDuration = Math.max(1, clip?.durationSec ?? 1);
  const playbackRate = SPEED_OPTIONS[playbackSpeedIdx] ?? 1;

  // Determine the semantic role / app name of each audio stream index (0..N)
  const streamRoles = useMemo<AudioTrackRole[]>(() => {
    if (!clip) return [];
    const roles = clip.audioTrackRoles;
    if (roles.length > 0) {
      return roles;
    }
    const count = clip.audioTracks ?? trackWaveforms.length;
    if (count >= 3) {
      const list = ["game", "chat", "mic"];
      for (let i = 3; i < count; i += 1) {
        list.push(`Spur ${i + 1}`);
      }
      return list;
    }
    if (count === 2) return ["game", "mic"];
    if (count === 1) return ["game"];
    return [];
  }, [clip, trackWaveforms.length]);

  const effectiveRoleAudio = useCallback(
    (role: AudioTrackRole) => {
      const soloMuted = soloTrack !== null && soloTrack !== role;
      const muted = trackMutes[role] ?? false;
      const vol = trackVolumes[role] ?? 100;
      return {
        muted: masterMuted || muted || soloMuted,
        volume: Math.min(1, Math.max(0, vol / 100)),
      };
    },
    [masterMuted, soloTrack, trackMutes, trackVolumes],
  );

  // Reset editor local state when switching to a different clip
  useEffect(() => {
    secondaryAudioRefs.current = {};
    const start = clip?.trimStartSec ?? 0;
    const end =
      clip && clip.trimEndSec > start
        ? clip.trimEndSec
        : (clip?.durationSec ?? 0);
    setTrimStart(start);
    setTrimEnd(end);
    setPlayhead(start);
    setIsPlaying(false);
    setSoloTrack(null);
    setPlaybackSpeedIdx(1);
    setAspectRatio(clip?.aspectRatio ?? "original");
    setTitle(clip?.title ?? "");
    setDescription(clip?.description ?? "");
    setTrackVolumes(buildInitialTrackVolumes(clip));
    setTrackMutes(buildInitialTrackMutes(clip));
    setLastExport(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip?.id]);

  // Load multi-track waveforms, filmstrip, and secondary audio preview tracks
  useEffect(() => {
    let cancelled = false;
    setTrackWaveforms([]);
    setFilmstripUrl(undefined);
    setAudioPreviewUrls([]);

    if (clip?.filePath) {
      const path = clip.filePath;
      const trackCount = clip.audioTracks ?? 0;

      void fetchClipTrackWaveforms(path, trackCount, 72).then((waves) => {
        if (!cancelled) setTrackWaveforms(waves);
      });
      void fetchClipFilmstrip(path, 10).then((url) => {
        if (!cancelled) setFilmstripUrl(url);
      });
      if (trackCount > 1) {
        void fetchClipAudioPreviewTracks(path, trackCount).then((urls) => {
          if (!cancelled) setAudioPreviewUrls(urls);
        });
      }
    }

    return () => {
      cancelled = true;
    };
  }, [clip?.id, clip?.filePath, clip?.audioTracks]);

  // Sync primary video + secondary audio volumes, mute states, and playback rate
  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      const primaryRole = streamRoles[0] ?? "game";
      const primaryAudio = effectiveRoleAudio(primaryRole);
      video.muted = primaryAudio.muted;
      video.volume = primaryAudio.volume;
      video.playbackRate = playbackRate;
    }

    audioPreviewUrls.forEach((url, idx) => {
      if (idx === 0 || !url) return;
      const audio = secondaryAudioRefs.current[idx];
      if (!audio) return;
      const role = streamRoles[idx] ?? `Spur ${idx + 1}`;
      const cfg = effectiveRoleAudio(role);
      audio.muted = cfg.muted;
      audio.volume = cfg.volume;
      audio.playbackRate = playbackRate;
      if (video && !video.paused && audio.paused && audio.readyState >= 2) {
        if (Math.abs(audio.currentTime - video.currentTime) > 0.12) {
          audio.currentTime = video.currentTime;
        }
        void audio.play().catch(() => {});
      }
    });
  }, [audioPreviewUrls, effectiveRoleAudio, playbackRate, streamRoles]);

  const syncSecondaryAudioTime = useCallback((targetSec: number) => {
    Object.values(secondaryAudioRefs.current).forEach((audio) => {
      if (!audio) return;
      if (Math.abs(audio.currentTime - targetSec) > 0.08) {
        audio.currentTime = targetSec;
      }
    });
  }, []);

  const syncSecondaryAudioPlayback = useCallback((shouldPlay: boolean) => {
    Object.values(secondaryAudioRefs.current).forEach((audio) => {
      if (!audio) return;
      if (shouldPlay) {
        void audio.play().catch(() => {});
      } else {
        audio.pause();
      }
    });
  }, []);

  const seekTo = useCallback(
    (sec: number) => {
      const clamped = roundTenth(Math.max(0, Math.min(safeDuration, sec)));
      setPlayhead(clamped);
      if (videoRef.current) {
        videoRef.current.currentTime = clamped;
      }
      syncSecondaryAudioTime(clamped);
    },
    [safeDuration, syncSecondaryAudioTime],
  );

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !clip?.videoUrl) return;
    if (video.paused) {
      if (video.currentTime < trimStart || video.currentTime >= trimEnd - 0.05) {
        video.currentTime = trimStart;
        setPlayhead(trimStart);
        syncSecondaryAudioTime(trimStart);
      } else {
        syncSecondaryAudioTime(video.currentTime);
      }
      void video.play();
      syncSecondaryAudioPlayback(true);
      setIsPlaying(true);
    } else {
      video.pause();
      syncSecondaryAudioPlayback(false);
      setIsPlaying(false);
    }
  }, [
    clip?.videoUrl,
    syncSecondaryAudioPlayback,
    syncSecondaryAudioTime,
    trimEnd,
    trimStart,
  ]);

  // Smooth 60fps playhead loop + secondary audio drift sync + trim-end loop/stop
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;

    const tick = () => {
      const video = videoRef.current;
      if (!video) return;
      const t = video.currentTime;
      setPlayhead(t);

      Object.values(secondaryAudioRefs.current).forEach((audio) => {
        if (!audio) return;
        if (Math.abs(audio.currentTime - t) > 0.12) {
          audio.currentTime = t;
        }
      });

      if (trimEnd > 0 && t >= trimEnd) {
        if (loopSelection) {
          video.currentTime = trimStart;
          syncSecondaryAudioTime(trimStart);
          setPlayhead(trimStart);
        } else {
          video.pause();
          syncSecondaryAudioPlayback(false);
          setIsPlaying(false);
          return;
        }
      }

      if (!video.paused) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    isPlaying,
    loopSelection,
    syncSecondaryAudioPlayback,
    syncSecondaryAudioTime,
    trimEnd,
    trimStart,
  ]);

  const commitTrim = useCallback(
    (startSec: number, endSec: number) => {
      if (!clip) return;
      onSaveClipDetails(clip.id, {
        trim_start_sec: roundTenth(startSec),
        trim_end_sec: roundTenth(endSec),
      });
    },
    [clip, onSaveClipDetails],
  );

  const setInPoint = useCallback(
    (sec: number) => {
      const next = roundTenth(
        Math.max(0, Math.min(sec, Math.max(0, trimEnd - MIN_TRIM_SEC))),
      );
      setTrimStart(next);
      commitTrim(next, trimEnd);
    },
    [commitTrim, trimEnd],
  );

  const setOutPoint = useCallback(
    (sec: number) => {
      const next = roundTenth(
        Math.min(
          safeDuration,
          Math.max(sec, Math.min(safeDuration, trimStart + MIN_TRIM_SEC)),
        ),
      );
      setTrimEnd(next);
      commitTrim(trimStart, next);
    },
    [commitTrim, safeDuration, trimStart],
  );

  const resetTrim = useCallback(() => {
    setTrimStart(0);
    setTrimEnd(safeDuration);
    commitTrim(0, safeDuration);
    seekTo(0);
  }, [commitTrim, safeDuration, seekTo]);

  // Editor keyboard shortcuts
  useEffect(() => {
    if (!clip) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (e.code === "Space" || key === "k") {
        e.preventDefault();
        togglePlay();
      } else if (key === "i") {
        e.preventDefault();
        setInPoint(playhead);
      } else if (key === "o") {
        e.preventDefault();
        setOutPoint(playhead);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const frameStep = 1 / Math.max(24, clip.fps || 60);
        seekTo(playhead - (e.shiftKey ? 1.0 : frameStep));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const frameStep = 1 / Math.max(24, clip.fps || 60);
        seekTo(playhead + (e.shiftKey ? 1.0 : frameStep));
      } else if (key === "j") {
        e.preventDefault();
        seekTo(playhead - 5);
      } else if (key === "l") {
        e.preventDefault();
        seekTo(playhead + 5);
      } else if (e.key === "Home") {
        e.preventDefault();
        seekTo(trimStart);
      } else if (e.key === "End") {
        e.preventDefault();
        seekTo(trimEnd);
      } else if (key === "m") {
        e.preventDefault();
        setMasterMuted((m) => !m);
      } else if (key === "r") {
        e.preventDefault();
        resetTrim();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    clip,
    playhead,
    resetTrim,
    seekTo,
    setInPoint,
    setOutPoint,
    togglePlay,
    trimEnd,
    trimStart,
  ]);

  if (!clip) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-paper p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-rule bg-paper-2 text-muted">
          <Scissors className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="display-head text-lg text-ink">
          Kein Clip für den Trimmer ausgewählt
        </h1>
        <p className="max-w-sm text-xs text-muted">
          Importiere eine lokale Videodatei oder wähle einen aufgenommenen Clip
          aus der Übersicht, um Audio-Spuren zu mischen und zu schneiden.
        </p>
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-8 items-center rounded-xl border border-rule-2 bg-paper px-3.5 text-xs font-medium text-ink transition-colors hover:bg-paper-3"
          >
            Zur Startseite
          </button>
          <button
            type="button"
            onClick={onTriggerImport}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-2"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Video importieren
          </button>
        </div>
      </div>
    );
  }

  const handleSaveDetails = () => {
    onSaveClipDetails(clip.id, {
      title,
      description,
      aspect_ratio: aspectRatio,
      trim_start_sec: roundTenth(trimStart),
      trim_end_sec: roundTenth(trimEnd),
      game_volume_pct: trackVolumes.game ?? 100,
      game_muted: trackMutes.game ?? false,
      chat_volume_pct: trackVolumes.chat ?? 100,
      chat_muted: trackMutes.chat ?? false,
      mic_volume_pct: trackVolumes.mic ?? 100,
      mic_muted: trackMutes.mic ?? false,
      track_volumes: trackVolumes,
      track_mutes: trackMutes,
    });
  };

  const handleExportClick = async () => {
    setIsExporting(true);
    handleSaveDetails();
    try {
      const exportTrackMutes: Record<string, boolean> = { ...trackMutes };
      for (const role of streamRoles) {
        const baseMuted = trackMutes[role] ?? false;
        exportTrackMutes[role] =
          baseMuted || (soloTrack !== null && soloTrack !== role);
      }

      const exportGameMuted =
        exportTrackMutes.game ?? (soloTrack !== null && soloTrack !== "game");
      const exportChatMuted =
        exportTrackMutes.chat ?? (soloTrack !== null && soloTrack !== "chat");
      const exportMicMuted =
        exportTrackMutes.mic ?? (soloTrack !== null && soloTrack !== "mic");

      const result = await onExport(clip, exportPreset, {
        startSec: trimStart,
        endSec: Math.max(trimStart + MIN_TRIM_SEC, trimEnd),
        aspectRatio,
        gameVolumePct: trackVolumes.game ?? 100,
        gameMuted: exportGameMuted,
        chatVolumePct: trackVolumes.chat ?? 100,
        chatMuted: exportChatMuted,
        micVolumePct: trackVolumes.mic ?? 100,
        micMuted: exportMicMuted,
        trackVolumes,
        trackMutes: exportTrackMutes,
      });
      if (result) {
        setLastExport(result);
      }
    } finally {
      setIsExporting(false);
    }
  };

  const timelineTracks: TimelineAudioTrack[] = streamRoles.map((role, idx) => ({
    role,
    label: formatTrackLabel(role),
    volume: trackVolumes[role] ?? 100,
    muted: trackMutes[role] ?? false,
    wave: trackWaveforms[idx] ?? [],
  }));

  const handleChangeTrackVolume = (role: AudioTrackRole, vol: number) => {
    setTrackVolumes((prev) => ({ ...prev, [role]: vol }));
  };

  const handleCommitTrackVolume = (role: AudioTrackRole, vol: number) => {
    const nextVolumes = { ...trackVolumes, [role]: vol };
    setTrackVolumes(nextVolumes);
    onSaveClipDetails(clip.id, {
      track_volumes: nextVolumes,
      ...(role === "game" ? { game_volume_pct: vol } : {}),
      ...(role === "chat" ? { chat_volume_pct: vol } : {}),
      ...(role === "mic" ? { mic_volume_pct: vol } : {}),
    });
  };

  const handleToggleTrackMute = (role: AudioTrackRole) => {
    const nextMuted = !(trackMutes[role] ?? false);
    const nextMutes = { ...trackMutes, [role]: nextMuted };
    setTrackMutes(nextMutes);
    onSaveClipDetails(clip.id, {
      track_mutes: nextMutes,
      ...(role === "game" ? { game_muted: nextMuted } : {}),
      ...(role === "chat" ? { chat_muted: nextMuted } : {}),
      ...(role === "mic" ? { mic_muted: nextMuted } : {}),
    });
  };

  const audioTrackCount = clip.audioTracks ?? 0;
  const isTrimModified = trimStart > 0.05 || trimEnd < safeDuration - 0.05;
  const frameStep = 1 / Math.max(24, clip.fps || 60);

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-paper">
      {/* Hidden synchronized secondary audio track preview elements */}
      {audioPreviewUrls.map((url, idx) =>
        idx > 0 && url ? (
          <audio
            key={`${clip.id}-audio-${idx}`}
            ref={(el) => {
              secondaryAudioRefs.current[idx] = el;
            }}
            src={url}
            preload="auto"
            onCanPlay={(e) => {
              const audio = e.currentTarget;
              const role = streamRoles[idx] ?? `Spur ${idx + 1}`;
              const cfg = effectiveRoleAudio(role);
              audio.muted = cfg.muted;
              audio.volume = cfg.volume;
              audio.playbackRate = playbackRate;
              const video = videoRef.current;
              if (video && !video.paused && audio.paused) {
                audio.currentTime = video.currentTime;
                void audio.play().catch(() => {});
              }
            }}
          />
        ) : null,
      )}

      {/* Streamlined Top Editor Bar (44px) */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-rule bg-paper-2 px-3 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-7 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-2.5 text-xs font-medium text-ink transition-colors hover:bg-paper-3"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Zurück
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!hasPrev}
              onClick={onPrevClip}
              title="Vorheriger Clip"
              aria-label="Vorheriger Clip"
              className="flex h-7 w-7 items-center justify-center rounded-xl border border-rule-2 bg-paper text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={!hasNext}
              onClick={onNextClip}
              title="Nächster Clip"
              aria-label="Nächster Clip"
              className="flex h-7 w-7 items-center justify-center rounded-xl border border-rule-2 bg-paper text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="flex min-w-0 items-center gap-2 border-l border-rule pl-2.5">
            <span className="truncate font-medium text-ink">
              {title || clip.title}
            </span>
            <span className="hidden shrink-0 border-l border-rule pl-2 text-muted sm:inline">
              {clip.game}
            </span>
          </div>

          <button
            type="button"
            onClick={() =>
              onSaveClipDetails(clip.id, { is_favorite: !clip.isFavorite })
            }
            title={clip.isFavorite ? "Favorit entfernen" : "Als Favorit markieren"}
            aria-label={
              clip.isFavorite ? "Favorit entfernen" : "Als Favorit markieren"
            }
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border transition-colors ${
              clip.isFavorite
                ? "border-warning bg-warning-soft text-warning"
                : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
            }`}
          >
            <Star
              className={`h-3.5 w-3.5 ${clip.isFavorite ? "fill-current" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <span className="hidden text-muted tabular-nums md:inline">
            {clip.resolution}
          </span>
          <span className="hidden border-l border-rule pl-2.5 text-muted tabular-nums md:inline">
            {clip.fps} FPS
          </span>
          <span className="hidden border-l border-rule pl-2.5 text-muted tabular-nums lg:inline">
            {clip.sizeMb} MB
          </span>
          <span
            className={`hidden border-l border-rule pl-2.5 tabular-nums sm:inline ${
              audioTrackCount > 0 ? "text-success" : "text-warning"
            }`}
          >
            {audioTrackCount === 1
              ? "1 Tonspur"
              : audioTrackCount > 1
                ? `${audioTrackCount} Tonspuren`
                : "Kein Ton"}
          </span>

          {clip.filePath && (
            <button
              type="button"
              onClick={() => onRevealFile(clip.filePath!)}
              title="Quelldatei im Explorer öffnen"
              aria-label="Quelldatei im Explorer öffnen"
              className="flex h-7 w-7 items-center justify-center rounded-xl border border-rule-2 bg-paper text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
            >
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setInspectorOpen((o) => !o)}
            title={
              inspectorOpen ? "Export-Leiste ausblenden" : "Export-Leiste einblenden"
            }
            aria-label={
              inspectorOpen ? "Export-Leiste ausblenden" : "Export-Leiste einblenden"
            }
            className="flex h-7 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-2.5 text-xs text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
          >
            {inspectorOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden xl:inline">Export</span>
          </button>
        </div>
      </div>

      {/* Main Middle Area: Clean Video Stage + Right Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Unobstructed Video Stage */}
        <div
          ref={stageRef}
          className="relative flex min-w-0 flex-1 items-center justify-center bg-paper p-3"
        >
          <div className="relative flex h-full max-h-full w-full items-center justify-center overflow-hidden rounded-xl border border-rule bg-frame">
            {clip.videoUrl ? (
              <video
                ref={videoRef}
                src={clip.videoUrl}
                poster={clip.thumbnailUrl}
                playsInline
                onClick={togglePlay}
                onPlay={() => {
                  syncSecondaryAudioTime(videoRef.current?.currentTime ?? 0);
                  syncSecondaryAudioPlayback(true);
                  setIsPlaying(true);
                }}
                onPause={() => {
                  syncSecondaryAudioPlayback(false);
                  setIsPlaying(false);
                }}
                onEnded={() => {
                  syncSecondaryAudioPlayback(false);
                  setIsPlaying(false);
                }}
                className="max-h-full max-w-full cursor-pointer object-contain"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-muted">
                <Film className="h-10 w-10" aria-hidden="true" />
                <span className="text-xs">Keine Videovorschau geladen</span>
              </div>
            )}

            {/* 9:16 Live Vertical Crop Guide Overlay */}
            {aspectRatio === "9:16" && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-full flex-1 bg-scrim" />
                <div className="aspect-[9/16] h-full border-x-2 border-accent" />
                <div className="h-full flex-1 bg-scrim" />
              </div>
            )}

            {clip.videoUrl && !isPlaying && (
              <button
                type="button"
                onClick={togglePlay}
                aria-label="Abspielen"
                className="absolute inset-0 flex items-center justify-center bg-transparent transition-colors hover:bg-scrim-soft"
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent text-accent-ink transition-colors hover:bg-accent-2">
                  <Play
                    className="h-5 w-5 translate-x-[1px] fill-current"
                    aria-hidden="true"
                  />
                </span>
              </button>
            )}
          </div>
        </div>

        {inspectorOpen && (
          <EditorInspector
            clip={clip}
            aspectRatio={aspectRatio}
            title={title}
            description={description}
            exportPreset={exportPreset}
            trimDurationSec={Math.max(0, trimEnd - trimStart)}
            isExporting={isExporting}
            canExport={Boolean(clip.filePath) && trimEnd > trimStart}
            lastExport={lastExport}
            onChangeAspectRatio={(mode) => {
              setAspectRatio(mode);
              onSaveClipDetails(clip.id, { aspect_ratio: mode });
            }}
            onChangeTitle={setTitle}
            onChangeDescription={setDescription}
            onCommitDetails={handleSaveDetails}
            onChangeExportPreset={setExportPreset}
            onExport={() => void handleExportClick()}
            onRevealFile={onRevealFile}
          />
        )}
      </div>

      {/* Studio Transport & Cut Toolbar (3 Zones) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rule bg-paper-2 px-3 py-2">
        {/* Left Zone: Precision In / Out Controls */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <div className="flex items-center overflow-hidden rounded-xl border border-rule-2 bg-paper">
            <button
              type="button"
              onClick={() => setInPoint(playhead)}
              title="Startpunkt auf Abspielposition setzen (I)"
              className="h-7 bg-paper-3 px-2 font-medium text-accent transition-colors hover:bg-accent hover:text-accent-ink"
            >
              In
            </button>
            <button
              type="button"
              onClick={() => setInPoint(trimStart - 0.1)}
              title="In 0.1s zurück"
              aria-label="Startpunkt 0.1 Sekunden zurück"
              className="flex h-7 w-5 items-center justify-center border-l border-rule text-muted transition-colors hover:bg-paper-3 hover:text-ink"
            >
              <ChevronLeft className="h-3 w-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => seekTo(trimStart)}
              title="Zum Startpunkt springen"
              className="h-7 px-2 text-ink tabular-nums transition-colors hover:bg-paper-3"
            >
              {formatTimecode(trimStart)}
            </button>
            <button
              type="button"
              onClick={() => setInPoint(trimStart + 0.1)}
              title="In 0.1s vor"
              aria-label="Startpunkt 0.1 Sekunden vor"
              className="flex h-7 w-5 items-center justify-center border-l border-rule text-muted transition-colors hover:bg-paper-3 hover:text-ink"
            >
              <ChevronRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center overflow-hidden rounded-xl border border-rule-2 bg-paper">
            <button
              type="button"
              onClick={() => setOutPoint(playhead)}
              title="Endpunkt auf Abspielposition setzen (O)"
              className="h-7 bg-paper-3 px-2 font-medium text-accent transition-colors hover:bg-accent hover:text-accent-ink"
            >
              Out
            </button>
            <button
              type="button"
              onClick={() => setOutPoint(trimEnd - 0.1)}
              title="Out 0.1s zurück"
              aria-label="Endpunkt 0.1 Sekunden zurück"
              className="flex h-7 w-5 items-center justify-center border-l border-rule text-muted transition-colors hover:bg-paper-3 hover:text-ink"
            >
              <ChevronLeft className="h-3 w-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => seekTo(trimEnd)}
              title="Zum Endpunkt springen"
              className="h-7 px-2 text-ink tabular-nums transition-colors hover:bg-paper-3"
            >
              {formatTimecode(trimEnd)}
            </button>
            <button
              type="button"
              onClick={() => setOutPoint(trimEnd + 0.1)}
              title="Out 0.1s vor"
              aria-label="Endpunkt 0.1 Sekunden vor"
              className="flex h-7 w-5 items-center justify-center border-l border-rule text-muted transition-colors hover:bg-paper-3 hover:text-ink"
            >
              <ChevronRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>

          <span className="rounded-xl border border-rule bg-paper px-2.5 py-1 text-ink-2 tabular-nums">
            {formatTimecode(Math.max(0, trimEnd - trimStart))}
          </span>

          <button
            type="button"
            disabled={!isTrimModified}
            onClick={resetTrim}
            title="Schnitt auf gesamten Clip zurücksetzen (R)"
            className="inline-flex h-7 items-center gap-1 rounded-xl border border-rule-2 bg-paper px-2 text-xs text-muted transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Reset
          </button>
        </div>

        {/* Center Zone: Playback Transport */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => seekTo(trimStart)}
            title="Zum Startpunkt springen (Pos1)"
            aria-label="Zum Startpunkt springen"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
          >
            <SkipBack className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => seekTo(playhead - frameStep)}
            title="1 Frame zurück (Pfeil links)"
            aria-label="1 Frame zurück"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            title={isPlaying ? "Pause (Leertaste)" : "Abspielen (Leertaste)"}
            aria-label={isPlaying ? "Pause" : "Abspielen"}
            className="flex h-8 w-9 items-center justify-center rounded-xl bg-ink text-paper transition-colors hover:bg-ink-2"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
            ) : (
              <Play
                className="h-4 w-4 translate-x-[1px] fill-current"
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => seekTo(playhead + frameStep)}
            title="1 Frame vor (Pfeil rechts)"
            aria-label="1 Frame vor"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => seekTo(trimEnd)}
            title="Zum Endpunkt springen (Ende)"
            aria-label="Zum Endpunkt springen"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
          >
            <SkipForward className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => setLoopSelection((l) => !l)}
            title={
              loopSelection
                ? "Auswahl wiederholen: AN"
                : "Auswahl wiederholen: AUS"
            }
            aria-label="Auswahl wiederholen"
            aria-pressed={loopSelection}
            className={`ml-1 flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
              loopSelection
                ? "border-accent bg-accent-soft text-accent"
                : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
            }`}
          >
            <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() =>
              setPlaybackSpeedIdx((idx) => (idx + 1) % SPEED_OPTIONS.length)
            }
            title="Wiedergabegeschwindigkeit umschalten"
            className="flex h-8 items-center justify-center rounded-xl border border-rule bg-paper px-2 text-xs font-medium text-ink-2 tabular-nums transition-colors hover:bg-paper-3 hover:text-ink"
          >
            {playbackRate}×
          </button>
        </div>

        {/* Right Zone: Quick Tools */}
        <div className="relative flex items-center gap-1.5">
          <span className="hidden pr-1 text-xs text-muted xl:inline">
            Gespeichert
          </span>

          <button
            type="button"
            disabled={!clip.filePath}
            onClick={() => void onCaptureSnapshot(clip, playhead)}
            title="Frame-Snapshot als PNG speichern"
            aria-label="Frame-Snapshot als PNG speichern"
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => setMasterMuted((m) => !m)}
            title={masterMuted ? "Ton aktivieren (M)" : "Ton stummschalten (M)"}
            aria-label={masterMuted ? "Ton aktivieren" : "Ton stummschalten"}
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
          >
            {masterMuted ? (
              <VolumeX className="h-3.5 w-3.5 text-error" aria-hidden="true" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() =>
              void stageRef.current?.requestFullscreen().catch(() => {})
            }
            title="Vollbild"
            aria-label="Vollbild"
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => setShortcutsOpen((open) => !open)}
            title="Tastenkürzel anzeigen"
            aria-label="Tastenkürzel anzeigen"
            aria-expanded={shortcutsOpen}
            className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
              shortcutsOpen
                ? "border-accent bg-accent-soft text-accent"
                : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
            }`}
          >
            <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {shortcutsOpen && (
            <div className="absolute right-0 bottom-10 z-40 w-64 rounded-2xl border border-rule-2 bg-paper-3 p-3.5 text-xs shadow-card">
              <div className="mb-2 font-medium text-ink">
                Editor Tastenkürzel
              </div>
              <div className="space-y-1 text-ink-2">
                <div className="flex justify-between">
                  <span>Start / Pause</span>
                  <span className="text-ink tabular-nums">Leertaste / K</span>
                </div>
                <div className="flex justify-between">
                  <span>In / Out setzen</span>
                  <span className="text-ink tabular-nums">I / O</span>
                </div>
                <div className="flex justify-between">
                  <span>1 Frame vor / zurück</span>
                  <span className="text-ink tabular-nums">Pfeile</span>
                </div>
                <div className="flex justify-between">
                  <span>1s vor / zurück</span>
                  <span className="text-ink tabular-nums">Shift + Pfeile</span>
                </div>
                <div className="flex justify-between">
                  <span>5s vor / zurück</span>
                  <span className="text-ink tabular-nums">J / L</span>
                </div>
                <div className="flex justify-between">
                  <span>Stumm umschalten</span>
                  <span className="text-ink tabular-nums">M</span>
                </div>
                <div className="flex justify-between">
                  <span>Schnitt zurücksetzen</span>
                  <span className="text-ink tabular-nums">R</span>
                </div>
                <div className="flex justify-between">
                  <span>Timeline Zoom</span>
                  <span className="text-ink tabular-nums">Strg + Rad</span>
                </div>
              </div>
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
        filmstripUrl={filmstripUrl}
        soloTrack={soloTrack}
        tracks={timelineTracks}
        onSeek={seekTo}
        onChangeTrimStart={setTrimStart}
        onChangeTrimEnd={setTrimEnd}
        onCommitTrim={commitTrim}
        onToggleSoloTrack={(role) =>
          setSoloTrack((prev) => (prev === role ? null : role))
        }
        onChangeTrackVolume={handleChangeTrackVolume}
        onCommitTrackVolume={handleCommitTrackVolume}
        onToggleTrackMute={handleToggleTrackMute}
      />
    </div>
  );
}
