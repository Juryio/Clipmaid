import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Scissors, Upload } from "lucide-react";
import {
  addAdjustmentClip,
  addClipFromAsset,
  addMarker,
  addMediaAsset,
  addTextClip,
  addTrack,
  deleteClips,
  deleteMarker,
  duplicateClips,
  extractAudio,
  groupClips,
  insertFreezeFrame,
  pasteClips,
  rippleTrimLeft,
  rippleTrimRight,
  setAssetReversedProxy,
  setTransition,
  splitAllAtTime,
  splitClip,
  toggleReverse,
  ungroupClips,
  updateCanvasSettings,
  updateClipProperties,
  updateTrackState,
} from "../editor/commands";
import {
  buildTimelineExportPayload,
  type ExportAudioFormat,
  type ExportVideoFormat,
  renderTextClipToPngBytes,
  type StudioExportPreset,
} from "../editor/exportBuilder";
import {
  beginTransaction,
  cancelTransaction,
  commitTransaction,
  createHistoryState,
  pushHistory,
  redoHistory,
  undoHistory,
} from "../editor/history";
import {
  computeMinZoomPps,
  computeProjectDuration,
  computeZoomScrollLeft,
  snapToFrame,
} from "../editor/math";
import { sharedMediaCache } from "../editor/mediaCache";
import { PlaybackEngine } from "../editor/playbackEngine";
import {
  clipItemToInitialProject,
  importedMediaToAsset,
  libraryClipToAsset,
  projectToMetadataPatch,
} from "../editor/projectAdapter";
import { resolveShortcutAction } from "../editor/shortcuts";
import {
  type Clip,
  type ClipTransform,
  createDefaultViewportState,
  type HistoryState,
  type KeyframeMap,
  type MediaAsset,
  type ProjectState,
  type Seconds,
  type StudioAspectRatio,
  type StudioFilterPresetId,
  type StudioTransitionType,
  type TextStyle,
  type TimelineViewportState,
  type TrackKind,
} from "../editor/types";
import {
  fetchClipAudioPreviewTracks,
  generateReversedProxy,
  loadEditorProject,
  onExportProgress,
  probeMediaAsset,
  saveEditorProject,
  toAssetUrl,
  writeTempOverlayPng,
} from "../services/tauriBridge";
import type {
  AspectRatioMode,
  ClipItem,
  ExportResult,
  TimelineExportPayload,
  TrimExportRequest,
  UpdateClipMetadataRequest,
} from "../types/clipmaid";
import {
  AssetToolPanel,
  type ClipmaidAssetDragPayload,
} from "./editor/AssetToolPanel";
import { DetailsInspector } from "./editor/DetailsInspector";
import { EditorWorkspace } from "./editor/EditorWorkspace";
import { PlayerMonitor } from "./editor/PlayerMonitor";
import {
  type TimelineDropContext,
  TimelinePanel,
} from "./editor/TimelinePanel";
import type { TimelineToolbarProps } from "./editor/TimelineToolbar";

export interface StudioExportParams {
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
  segments?: TrimExportRequest["segments"];
  textOverlays?: TrimExportRequest["text_overlays"];
  filterPreset?: TrimExportRequest["filter_preset"];
  brightness?: number;
  contrast?: number;
  saturation?: number;
  speed?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  zoomPct?: number;
  flipH?: boolean;
}

export interface EditorViewProps {
  clip: ClipItem | null;
  libraryClips?: ClipItem[];
  hasPrev: boolean;
  hasNext: boolean;
  onPrevClip: () => void;
  onNextClip: () => void;
  onBack: () => void;
  onTriggerImport: () => void;
  onImportDesktopFiles?: () => Promise<ClipItem[]>;
  onSaveClipDetails: (
    clipId: string,
    patch: Omit<UpdateClipMetadataRequest, "file_path">,
  ) => void;
  onCaptureSnapshot: (clip: ClipItem, timestampSec: number) => Promise<void>;
  onRevealFile: (filePath: string) => void;
  onExport: (
    clip: ClipItem,
    preset: TrimExportRequest["preset"],
    params: StudioExportParams,
    timelinePayload?: TimelineExportPayload,
    replaceOriginal?: boolean,
  ) => Promise<ExportResult | null>;
}

const MAX_ZOOM_PPS = 400;

function toLegacyAspectRatio(aspect: StudioAspectRatio): AspectRatioMode {
  if (
    aspect === "original" ||
    aspect === "9:16" ||
    aspect === "1:1" ||
    aspect === "4:5"
  ) {
    return aspect;
  }
  return "original";
}

function hydrateLoadedProject(
  loaded: ProjectState,
  sourceClip: ClipItem,
): ProjectState {
  const nextAssets: Record<string, MediaAsset> = {};
  for (const [id, asset] of Object.entries(loaded.assets)) {
    const refreshedUrl = asset.filePath
      ? (toAssetUrl(asset.filePath) ?? asset.assetUrl)
      : asset.id === `asset_lib_${sourceClip.id}` && sourceClip.videoUrl
        ? sourceClip.videoUrl
        : asset.assetUrl;
    const refreshedRevUrl = asset.reversedProxyPath
      ? (toAssetUrl(asset.reversedProxyPath) ?? asset.reversedProxyUrl)
      : asset.reversedProxyUrl;
    nextAssets[id] = {
      ...asset,
      assetUrl: refreshedUrl,
      reversedProxyUrl: refreshedRevUrl,
    };
  }
  return {
    ...loaded,
    assets: nextAssets,
  };
}

function muteProjectForPreview(project: ProjectState): ProjectState {
  const mutedTracks: typeof project.tracks = {};
  for (const [id, tr] of Object.entries(project.tracks)) {
    mutedTracks[id] = { ...tr, muted: true };
  }
  return { ...project, tracks: mutedTracks };
}

const PROBE_TIMEOUT_MS = 10_000;

async function probeBrowserFile(file: File): Promise<{
  kind: "video" | "audio" | "image";
  durationSec: number;
  width: number;
  height: number;
  assetUrl: string;
}> {
  const url = URL.createObjectURL(file);
  if (file.type.startsWith("image/")) {
    const dims = await new Promise<{ w: number; h: number }>((resolve) => {
      const img = new Image();
      let settled = false;
      const done = (res: { w: number; h: number }) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        resolve(res);
      };
      const timer = window.setTimeout(
        () => done({ w: 1920, h: 1080 }),
        PROBE_TIMEOUT_MS,
      );
      img.onload = () =>
        done({ w: img.naturalWidth || 1920, h: img.naturalHeight || 1080 });
      img.onerror = () => done({ w: 1920, h: 1080 });
      img.src = url;
    });
    return {
      kind: "image",
      durationSec: 5,
      width: dims.w,
      height: dims.h,
      assetUrl: url,
    };
  }
  if (file.type.startsWith("audio/")) {
    const dur = await new Promise<number>((resolve) => {
      const aud = document.createElement("audio");
      aud.preload = "metadata";
      let settled = false;
      const done = (val: number) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        aud.onloadedmetadata = null;
        aud.onerror = null;
        resolve(val);
      };
      const timer = window.setTimeout(() => done(5), PROBE_TIMEOUT_MS);
      aud.onloadedmetadata = () =>
        done(
          Number.isFinite(aud.duration) && aud.duration > 0
            ? Math.max(0.5, aud.duration)
            : 5,
        );
      aud.onerror = () => done(5);
      aud.src = url;
    });
    return {
      kind: "audio",
      durationSec: dur,
      width: 1920,
      height: 1080,
      assetUrl: url,
    };
  }
  const meta = await new Promise<{ dur: number; w: number; h: number }>(
    (resolve) => {
      const vid = document.createElement("video");
      vid.preload = "metadata";
      let settled = false;
      const done = (res: { dur: number; w: number; h: number }) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        vid.onloadedmetadata = null;
        vid.onerror = null;
        resolve(res);
      };
      const timer = window.setTimeout(
        () => done({ dur: 5, w: 1920, h: 1080 }),
        PROBE_TIMEOUT_MS,
      );
      vid.onloadedmetadata = () =>
        done({
          dur:
            Number.isFinite(vid.duration) && vid.duration > 0
              ? Math.max(0.5, vid.duration)
              : 5,
          w: vid.videoWidth || 1920,
          h: vid.videoHeight || 1080,
        });
      vid.onerror = () => done({ dur: 5, w: 1920, h: 1080 });
      vid.src = url;
    },
  );
  return {
    kind: "video",
    durationSec: meta.dur,
    width: meta.w,
    height: meta.h,
    assetUrl: url,
  };
}

export function EditorView({
  clip,
  libraryClips = [],
  hasPrev,
  hasNext,
  onPrevClip,
  onNextClip,
  onBack,
  onTriggerImport,
  onImportDesktopFiles,
  onSaveClipDetails,
  onCaptureSnapshot,
  onRevealFile,
  onExport,
}: EditorViewProps) {
  const playbackEngine = useMemo(() => new PlaybackEngine(), []);

  const [project, setProject] = useState<ProjectState>(() =>
    clip ? clipItemToInitialProject(clip) : clipItemToInitialProject({
      id: "empty",
      game: "Clipmaid",
      gameColor: "gaming",
      title: "Untitled",
      category: "gaming",
      durationSec: 1,
      trimStartSec: 0,
      trimEndSec: 1,
      resolution: "1920x1080",
      fps: 60,
      sizeMb: 1,
      createdAtMs: 0,
      isFavorite: false,
      badges: [],
      audioTrackRoles: [],
      description: "",
      aspectRatio: "original",
      gameVolumePct: 100,
      chatVolumePct: 100,
      micVolumePct: 100,
      gameMuted: false,
      chatMuted: false,
      micMuted: false,
      trackVolumes: {},
      trackMutes: {},
    }),
  );

  const [history, setHistory] = useState<HistoryState>(() => createHistoryState());
  const [viewport, setViewport] = useState<TimelineViewportState>(() =>
    createDefaultViewportState({
      selectedClipIds: Object.keys(project.clips).slice(0, 1),
    }),
  );
  const [clipboard, setClipboard] = useState<Clip[]>([]);
  const [previewMuted, setPreviewMuted] = useState(false);
  const [cropMode, setCropMode] = useState(false);
  const [hiddenClipId, setHiddenClipId] = useState<string | null>(null);
  const [reversingClipIds, setReversingClipIds] = useState<Set<string>>(() => new Set());
  const [saveStatusText, setSaveStatusText] = useState("Auto-saved");

  const [isExporting, setIsExporting] = useState(false);
  const [exportProgressPct, setExportProgressPct] = useState<number | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastExportResult, setLastExportResult] = useState<ExportResult | null>(null);

  const projectRef = useRef(project);
  projectRef.current = project;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const historyRef = useRef(history);
  historyRef.current = history;
  const loadedAudioPreviewAssetsRef = useRef<Set<string>>(new Set());
  const clipRef = useRef(clip);
  clipRef.current = clip;
  const onSaveClipDetailsRef = useRef(onSaveClipDetails);
  onSaveClipDetailsRef.current = onSaveClipDetails;
  const skipFirstAutosaveRef = useRef(true);
  const hasLocalEditsRef = useRef(false);
  const loadGenerationRef = useRef(0);
  const autosaveTimerRef = useRef<number | null>(null);
  const pendingAutosaveRef = useRef<{
    clip: ClipItem;
    project: ProjectState;
  } | null>(null);
  const exportInFlightRef = useRef(false);
  const activeExportClipIdRef = useRef<string | null>(null);
  const createdObjectUrlsRef = useRef<Set<string>>(new Set());

  const revokeAllObjectUrls = useCallback(() => {
    for (const url of createdObjectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    createdObjectUrlsRef.current.clear();
  }, []);

  const flushPendingAutosave = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const pending = pendingAutosaveRef.current;
    if (!pending) return;
    pendingAutosaveRef.current = null;
    const patch = projectToMetadataPatch(pending.project, pending.clip);
    onSaveClipDetailsRef.current(pending.clip.id, patch);
    const savedClipId = pending.clip.id;
    void saveEditorProject(savedClipId, JSON.stringify(pending.project))
      .then(() => {
        if (clipRef.current?.id === savedClipId) {
          setSaveStatusText("Auto-saved");
        }
      })
      .catch((err) => {
        console.error("[EditorView] saveEditorProject failed:", err);
        if (clipRef.current?.id === savedClipId) {
          setSaveStatusText("Save failed");
        }
      });
  }, []);

  // Revoke any browser blob URLs created by probeBrowserFile on unmount
  useEffect(() => {
    return () => {
      revokeAllObjectUrls();
    };
  }, [revokeAllObjectUrls]);

  const displayProject = viewport.activeDragDraft ?? project;
  const projectDurationSec = useMemo(
    () => computeProjectDuration(displayProject),
    [displayProject],
  );
  const minPps = useMemo(
    () => computeMinZoomPps(Math.max(5, projectDurationSec), viewport.viewportWidthPx),
    [projectDurationSec, viewport.viewportWidthPx],
  );

  const displayProjectRef = useRef(displayProject);
  displayProjectRef.current = displayProject;
  const previewMutedRef = useRef(previewMuted);
  previewMutedRef.current = previewMuted;

  // Revive on mount & dispose on unmount (safe across React 19 StrictMode remounts)
  useEffect(() => {
    playbackEngine.revive();
    playbackEngine.setProject(
      previewMutedRef.current
        ? muteProjectForPreview(displayProjectRef.current)
        : displayProjectRef.current,
    );
    return () => {
      playbackEngine.dispose();
    };
  }, [playbackEngine]);

  // Wire PlaybackEngine callbacks
  useEffect(() => {
    playbackEngine.setCallbacks({
      onTimeUpdate: (timeSec) => {
        setViewport((prev) =>
          Math.abs(prev.playheadSec - timeSec) < 0.001
            ? prev
            : { ...prev, playheadSec: timeSec },
        );
      },
      onPlayStateChange: (isPlaying, shuttleRate) => {
        setViewport((prev) => ({ ...prev, isPlaying, shuttleRate }));
      },
      onEnded: () => {
        setViewport((prev) => ({ ...prev, isPlaying: false, shuttleRate: 0 }));
      },
    });
  }, [playbackEngine]);

  // Sync displayProject into PlaybackEngine
  useEffect(() => {
    playbackEngine.setProject(
      previewMuted ? muteProjectForPreview(displayProject) : displayProject,
    );
  }, [displayProject, playbackEngine, previewMuted]);

  // Reset / Load saved project whenever active library clip changes
  useEffect(() => {
    if (!clip) return;
    let cancelled = false;
    flushPendingAutosave();
    const requestGen = ++loadGenerationRef.current;
    const requestClipId = clip.id;
    skipFirstAutosaveRef.current = true;
    hasLocalEditsRef.current = false;
    loadedAudioPreviewAssetsRef.current.clear();

    const initial = clipItemToInitialProject(clip);
    const firstClipIds = Object.keys(initial.clips).slice(0, 1);
    const fitPps = computeMinZoomPps(
      Math.max(5, computeProjectDuration(initial)),
      viewportRef.current.viewportWidthPx,
    );

    setProject(initial);
    setHistory(createHistoryState());
    setViewport((prev) =>
      createDefaultViewportState({
        viewportWidthPx: prev.viewportWidthPx,
        viewportHeightPx: prev.viewportHeightPx,
        pixelsPerSecond: Math.max(fitPps, Math.min(80, fitPps * 1.4)),
        selectedClipIds: firstClipIds,
      }),
    );
    setCropMode(false);
    setHiddenClipId(null);
    playbackEngine.setHiddenClipId(null);
    setLastExportResult(null);
    setExportError(null);
    setExportProgressPct(null);
    setSaveStatusText("Auto-saved");
    playbackEngine.pause();
    playbackEngine.seek(0, false);

    void loadEditorProject(requestClipId)
      .then((rawJson) => {
        if (
          cancelled ||
          requestGen !== loadGenerationRef.current ||
          clipRef.current?.id !== requestClipId ||
          hasLocalEditsRef.current ||
          !rawJson
        ) {
          return;
        }
        try {
          const parsed = JSON.parse(rawJson) as ProjectState;
          if (parsed && parsed.version === 1 && parsed.tracks && parsed.clips) {
            const hydrated = hydrateLoadedProject(parsed, clip);
            skipFirstAutosaveRef.current = true;
            setProject(hydrated);
            setHistory(createHistoryState());
            setViewport((prev) => ({
              ...prev,
              selectedClipIds: Object.keys(hydrated.clips).slice(0, 1),
            }));
            setSaveStatusText("Restored");
          }
        } catch (err) {
          console.error("[EditorView] Failed to parse saved project JSON:", err);
          setSaveStatusText("Load failed");
        }
      })
      .catch((err) => {
        if (
          cancelled ||
          requestGen !== loadGenerationRef.current ||
          clipRef.current?.id !== requestClipId
        ) {
          return;
        }
        console.error("[EditorView] loadEditorProject failed:", err);
        setSaveStatusText("Load failed");
      });

    return () => {
      cancelled = true;
    };
  }, [clip?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load secondary .m4a audio preview tracks for any multi-track asset in project
  useEffect(() => {
    for (const asset of Object.values(project.assets)) {
      if (
        !asset.filePath ||
        asset.audioStreams.length <= 1 ||
        loadedAudioPreviewAssetsRef.current.has(asset.id)
      ) {
        continue;
      }
      loadedAudioPreviewAssetsRef.current.add(asset.id);
      const assetId = asset.id;
      void fetchClipAudioPreviewTracks(asset.filePath, asset.audioStreams.length)
        .then((urls) => {
          if (urls.length > 0) {
            playbackEngine.setAudioPreviewTracks(assetId, urls);
          }
        })
        .catch((err) => {
          console.error("[EditorView] fetchClipAudioPreviewTracks failed:", err);
        });
    }
  }, [playbackEngine, project.assets]);

  // Debounced autosave + metadata sync to RightPanel / ClipCard
  useEffect(() => {
    if (!clip) return;
    if (skipFirstAutosaveRef.current) {
      skipFirstAutosaveRef.current = false;
      return;
    }

    hasLocalEditsRef.current = true;
    pendingAutosaveRef.current = { clip, project };
    setSaveStatusText("Unsaved changes");
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      flushPendingAutosave();
    }, 1100);

    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [clip, project, flushPendingAutosave]);

  // Flush any pending dirty autosave on unmount
  useEffect(() => {
    return () => {
      flushPendingAutosave();
    };
  }, [flushPendingAutosave]);

  // Subscribe to export progress events while exporting
  useEffect(() => {
    if (!isExporting) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void onExportProgress((payload) => {
      if (active && clipRef.current?.id === activeExportClipIdRef.current) {
        setExportProgressPct(payload.progress_pct);
      }
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch((err) => {
        console.error("[EditorView] onExportProgress subscription failed:", err);
      });
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [isExporting]);

  const updateViewport = useCallback((patch: Partial<TimelineViewportState>) => {
    setViewport((prev) => ({ ...prev, ...patch }));
  }, []);

  const commitDiscrete = useCallback(
    (label: string, nextProject: ProjectState, coalesceKey?: string) => {
      const prev = projectRef.current;
      if (prev === nextProject) return;
      setHistory((h) => pushHistory(h, label, prev, nextProject, coalesceKey));
      setProject(nextProject);
    },
    [],
  );

  const handleBeginTransaction = useCallback((label: string) => {
    setHistory((h) => beginTransaction(h, label, projectRef.current));
  }, []);

  const handleCommitTransaction = useCallback((finalProject?: ProjectState) => {
    const resolved = finalProject ?? viewportRef.current.activeDragDraft ?? projectRef.current;
    setHistory((h) => commitTransaction(h, resolved));
    setProject(resolved);
    setViewport((prev) => ({ ...prev, activeDragDraft: null, snapGuides: [] }));
  }, []);

  const handleCancelTransaction = useCallback(() => {
    setHistory((h) => cancelTransaction(h));
    setViewport((prev) => ({ ...prev, activeDragDraft: null, snapGuides: [] }));
  }, []);

  const handleUndo = useCallback(() => {
    const res = undoHistory(historyRef.current, projectRef.current);
    setHistory(res.history);
    setProject(res.project);
    setViewport((prev) => ({
      ...prev,
      activeDragDraft: null,
      snapGuides: [],
      selectedClipIds: prev.selectedClipIds.filter((id) => Boolean(res.project.clips[id])),
      selectedTransitionId:
        prev.selectedTransitionId && res.project.transitions[prev.selectedTransitionId]
          ? prev.selectedTransitionId
          : null,
    }));
  }, []);

  const handleRedo = useCallback(() => {
    const res = redoHistory(historyRef.current, projectRef.current);
    setHistory(res.history);
    setProject(res.project);
    setViewport((prev) => ({
      ...prev,
      activeDragDraft: null,
      snapGuides: [],
      selectedClipIds: prev.selectedClipIds.filter((id) => Boolean(res.project.clips[id])),
      selectedTransitionId:
        prev.selectedTransitionId && res.project.transitions[prev.selectedTransitionId]
          ? prev.selectedTransitionId
          : null,
    }));
  }, []);

  const handleSeek = useCallback(
    (timeSec: Seconds) => {
      const dur = computeProjectDuration(projectRef.current);
      const clamped = Math.max(0, Math.min(dur, timeSec));
      playbackEngine.seek(clamped, false);
      setViewport((prev) => ({ ...prev, playheadSec: clamped }));
    },
    [playbackEngine],
  );

  const handleTogglePlay = useCallback(() => {
    playbackEngine.togglePlay();
  }, [playbackEngine]);

  const handleShuttle = useCallback(
    (direction: -1 | 0 | 1) => {
      if (direction === 0) {
        playbackEngine.pause();
        return;
      }
      const isPlaying = playbackEngine.getIsPlaying();
      const curRate = playbackEngine.getShuttleRate();
      if (!isPlaying) {
        playbackEngine.play(direction);
        return;
      }
      if (Math.sign(curRate) !== direction) {
        playbackEngine.play(direction);
        return;
      }
      const nextMag = Math.min(4, Math.abs(curRate) * 2);
      playbackEngine.play(direction * nextMag);
    },
    [playbackEngine],
  );

  const handleStepFrame = useCallback(
    (deltaFrames: number) => {
      playbackEngine.pause();
      const fps = projectRef.current.canvas.fps || 60;
      const dur = computeProjectDuration(projectRef.current);
      const next = snapToFrame(
        Math.max(0, Math.min(dur, viewportRef.current.playheadSec + deltaFrames / fps)),
        fps,
      );
      playbackEngine.seek(next, false);
      setViewport((prev) => ({ ...prev, playheadSec: next }));
    },
    [playbackEngine],
  );

  const handleJumpEditPoint = useCallback(
    (dir: -1 | 1) => {
      const boundaries = new Set<number>([0]);
      for (const c of Object.values(projectRef.current.clips)) {
        boundaries.add(c.startTime);
        boundaries.add(c.startTime + c.duration);
      }
      const sorted = Array.from(boundaries).sort((a, b) => a - b);
      const ph = viewportRef.current.playheadSec;
      const eps = 0.015;
      if (dir < 0) {
        const prevPt = [...sorted].reverse().find((t) => t < ph - eps);
        if (prevPt !== undefined) handleSeek(prevPt);
      } else {
        const nextPt = sorted.find((t) => t > ph + eps);
        if (nextPt !== undefined) handleSeek(nextPt);
      }
    },
    [handleSeek],
  );

  // Target clip helper at playhead or selection
  const resolveTargetClipAtPlayhead = useCallback(
    (proj: ProjectState, vp: TimelineViewportState): Clip | undefined => {
      for (const id of vp.selectedClipIds) {
        const c = proj.clips[id];
        if (
          c &&
          vp.playheadSec > c.startTime + 0.01 &&
          vp.playheadSec < c.startTime + c.duration - 0.01
        ) {
          return c;
        }
      }
      const mainTrack = proj.tracks["V1"];
      if (mainTrack) {
        for (const cid of mainTrack.clipIds) {
          const c = proj.clips[cid];
          if (
            c &&
            vp.playheadSec > c.startTime + 0.01 &&
            vp.playheadSec < c.startTime + c.duration - 0.01
          ) {
            return c;
          }
        }
      }
      return Object.values(proj.clips).find(
        (c) =>
          vp.playheadSec > c.startTime + 0.01 &&
          vp.playheadSec < c.startTime + c.duration - 0.01,
      );
    },
    [],
  );

  const handleSplitSelected = useCallback(() => {
    const proj = projectRef.current;
    const vp = viewportRef.current;
    const target = resolveTargetClipAtPlayhead(proj, vp);
    if (!target) return;
    const next = splitClip(proj, target.id, vp.playheadSec);
    commitDiscrete("Split Clip", next);
  }, [commitDiscrete, resolveTargetClipAtPlayhead]);

  const handleSplitAll = useCallback(() => {
    const next = splitAllAtTime(projectRef.current, viewportRef.current.playheadSec);
    commitDiscrete("Split All Tracks", next);
  }, [commitDiscrete]);

  const handleSplitClipAt = useCallback(
    (clipId: string, timeSec: Seconds) => {
      const next = splitClip(projectRef.current, clipId, timeSec);
      commitDiscrete("Blade Split", next);
    },
    [commitDiscrete],
  );

  const handleRippleTrimLeft = useCallback(() => {
    const proj = projectRef.current;
    const vp = viewportRef.current;
    const target = resolveTargetClipAtPlayhead(proj, vp);
    if (!target) return;
    const next = rippleTrimLeft(proj, target.id, vp.playheadSec, {
      linkage: vp.linkageEnabled,
    });
    commitDiscrete("Ripple Trim Left", next);
    handleSeek(target.startTime);
  }, [commitDiscrete, handleSeek, resolveTargetClipAtPlayhead]);

  const handleRippleTrimRight = useCallback(() => {
    const proj = projectRef.current;
    const vp = viewportRef.current;
    const target = resolveTargetClipAtPlayhead(proj, vp);
    if (!target) return;
    const next = rippleTrimRight(proj, target.id, vp.playheadSec, {
      linkage: vp.linkageEnabled,
    });
    commitDiscrete("Ripple Trim Right", next);
  }, [commitDiscrete, resolveTargetClipAtPlayhead]);

  const handleDeleteSelected = useCallback(
    (forceRipple = false) => {
      const proj = projectRef.current;
      const vp = viewportRef.current;
      if (vp.selectedMarkerId) {
        const next = deleteMarker(proj, vp.selectedMarkerId);
        commitDiscrete("Delete Marker", next);
        updateViewport({ selectedMarkerId: null });
        return;
      }
      if (vp.selectedClipIds.length === 0) return;
      const next = deleteClips(proj, vp.selectedClipIds, {
        ripple: forceRipple,
        magnet: vp.magnetEnabled,
        linkage: vp.linkageEnabled,
      });
      commitDiscrete(forceRipple ? "Ripple Delete" : "Delete Clips", next);
      updateViewport({ selectedClipIds: [] });
    },
    [commitDiscrete, updateViewport],
  );

  const handleAddMarkerAt = useCallback(
    (timeSec = viewportRef.current.playheadSec, withPrompt = false) => {
      let label = `Marker ${projectRef.current.markers.length + 1}`;
      let color: "purple" | "blue" | "magenta" | "cyan" | "white" = "purple";
      if (withPrompt) {
        const input = window.prompt("Marker label:", label);
        if (input === null) return;
        if (input.trim()) label = input.trim();
        color = "magenta";
      }
      const next = addMarker(projectRef.current, { timeSec, label, color });
      commitDiscrete("Add Marker", next);
    },
    [commitDiscrete],
  );

  const handleFreezeFrame = useCallback(() => {
    const proj = projectRef.current;
    const vp = viewportRef.current;
    const target =
      vp.selectedClipIds
        .map((id) => proj.clips[id])
        .find((c) => c?.kind === "video") ?? resolveTargetClipAtPlayhead(proj, vp);
    if (!target || target.kind !== "video") return;
    const next = insertFreezeFrame(proj, target.id, vp.playheadSec, 2.0);
    commitDiscrete("Insert Freeze Frame", next);
  }, [commitDiscrete, resolveTargetClipAtPlayhead]);

  const handleToggleReverse = useCallback(
    async (clipId?: string) => {
      const proj = projectRef.current;
      const vp = viewportRef.current;
      const id = clipId ?? vp.selectedClipIds[0];
      if (!id) return;
      const target = proj.clips[id];
      if (!target || (target.kind !== "video" && target.kind !== "audio")) return;
      if (target.duration > 120) return;

      const next = toggleReverse(proj, id);
      if (next === proj) return;
      commitDiscrete(target.reversed ? "Unreverse Clip" : "Reverse Clip", next);

      const turningOn = !target.reversed;
      const asset = proj.assets[target.assetId];
      if (
        turningOn &&
        asset?.filePath &&
        !asset.reversedProxyUrl &&
        asset.durationSec <= 120
      ) {
        setReversingClipIds((prev) => new Set(prev).add(id));
        try {
          const proxyPath = await generateReversedProxy(
            asset.filePath,
            0,
            asset.durationSec,
            asset.audioStreams.length > 0,
          );
          if (proxyPath) {
            const proxyUrl = toAssetUrl(proxyPath) ?? proxyPath;
            setProject((curr) =>
              setAssetReversedProxy(curr, asset.id, proxyPath, proxyUrl),
            );
          }
        } catch {
          // Export still applies native reverse/areverse filter
        } finally {
          setReversingClipIds((prev) => {
            const copy = new Set(prev);
            copy.delete(id);
            return copy;
          });
        }
      }
    },
    [commitDiscrete],
  );

  const handleToggleFlipH = useCallback(() => {
    const proj = projectRef.current;
    const vp = viewportRef.current;
    const id = vp.selectedClipIds[0];
    const target = id ? proj.clips[id] : undefined;
    if (
      !target ||
      (target.kind !== "video" &&
        target.kind !== "image" &&
        target.kind !== "freeze" &&
        target.kind !== "text")
    ) {
      return;
    }
    const next = updateClipProperties(proj, target.id, {
      transform: { flipH: !target.transform.flipH },
    });
    commitDiscrete("Mirror Clip", next);
  }, [commitDiscrete]);

  const handleRotate90 = useCallback(() => {
    const proj = projectRef.current;
    const vp = viewportRef.current;
    const id = vp.selectedClipIds[0];
    const target = id ? proj.clips[id] : undefined;
    if (
      !target ||
      (target.kind !== "video" &&
        target.kind !== "image" &&
        target.kind !== "freeze" &&
        target.kind !== "text")
    ) {
      return;
    }
    const nextAngle = ((target.transform.rotation + 90 + 180) % 360) - 180;
    const next = updateClipProperties(proj, target.id, {
      transform: { rotation: nextAngle },
    });
    commitDiscrete("Rotate 90°", next);
  }, [commitDiscrete]);

  const handleExtractAudio = useCallback(
    (clipId?: string) => {
      const proj = projectRef.current;
      const vp = viewportRef.current;
      const id = clipId ?? vp.selectedClipIds[0];
      if (!id) return;
      const next = extractAudio(proj, id);
      commitDiscrete("Extract Audio", next);
    },
    [commitDiscrete],
  );

  const handleGroup = useCallback(() => {
    const next = groupClips(projectRef.current, viewportRef.current.selectedClipIds);
    commitDiscrete("Group Clips", next);
  }, [commitDiscrete]);

  const handleUngroup = useCallback(() => {
    const next = ungroupClips(projectRef.current, viewportRef.current.selectedClipIds);
    commitDiscrete("Ungroup Clips", next);
  }, [commitDiscrete]);

  const handleCopy = useCallback(() => {
    const proj = projectRef.current;
    const copied = viewportRef.current.selectedClipIds
      .map((id) => proj.clips[id])
      .filter((c): c is Clip => Boolean(c));
    if (copied.length > 0) setClipboard(copied);
  }, []);

  const handleCut = useCallback(() => {
    handleCopy();
    handleDeleteSelected(false);
  }, [handleCopy, handleDeleteSelected]);

  const handlePaste = useCallback(
    (atTime = viewportRef.current.playheadSec) => {
      if (clipboard.length === 0) return;
      const next = pasteClips(projectRef.current, clipboard, atTime);
      commitDiscrete("Paste Clips", next);
    },
    [clipboard, commitDiscrete],
  );

  const handleDuplicate = useCallback(() => {
    if (viewportRef.current.selectedClipIds.length === 0) return;
    const next = duplicateClips(
      projectRef.current,
      viewportRef.current.selectedClipIds,
    );
    commitDiscrete("Duplicate Clips", next);
  }, [commitDiscrete]);

  const handleZoomToFit = useCallback(() => {
    const dur = Math.max(5, computeProjectDuration(projectRef.current));
    const fitPps = computeMinZoomPps(dur, viewportRef.current.viewportWidthPx);
    updateViewport({ pixelsPerSecond: fitPps, scrollLeftPx: 0 });
  }, [updateViewport]);

  const handleZoomStep = useCallback(
    (factor: number) => {
      const vp = viewportRef.current;
      const nextPps = Math.max(minPps, Math.min(MAX_ZOOM_PPS, vp.pixelsPerSecond * factor));
      const anchorViewportX = vp.viewportWidthPx * 0.5;
      const scrollLeftPx = computeZoomScrollLeft(
        vp.playheadSec,
        nextPps,
        anchorViewportX,
      );
      updateViewport({ pixelsPerSecond: nextPps, scrollLeftPx });
    },
    [minPps, updateViewport],
  );

  // Import media from AssetToolPanel
  const handleImportMedia = useCallback(async () => {
    if (onImportDesktopFiles) {
      try {
        const importedItems = await onImportDesktopFiles();
        if (importedItems.length > 0) {
          let next = projectRef.current;
          for (const item of importedItems) {
            const base = libraryClipToAsset(item);
            const path = (item.filePath ?? "").toLowerCase();
            let asset: MediaAsset = base;
            if (/\.(mp3|wav|ogg|flac|m4a|aac)$/.test(path)) {
              asset = {
                ...base,
                kind: "audio",
                hasVideo: false,
                audioStreams:
                  base.audioStreams.length > 0
                    ? base.audioStreams
                    : [{ index: 0, role: "game", channels: 2, sampleRate: 48000 }],
              };
            } else if (/\.(png|jpe?g|webp)$/.test(path)) {
              asset = {
                ...base,
                kind: "image",
                hasVideo: false,
                durationSec: 5,
                audioStreams: [],
              };
            }
            next = addMediaAsset(next, asset);
          }
          setProject(next);
        }
      } catch (err) {
        console.error("[EditorView] onImportDesktopFiles failed:", err);
        setSaveStatusText("Import failed");
      }
      return;
    }
    onTriggerImport();
  }, [onImportDesktopFiles, onTriggerImport]);

  const handleAddAssetToTimeline = useCallback(
    (
      asset: MediaAsset,
      options?: {
        audioOnly?: boolean;
        audioStreamIndex?: number;
        audioRole?: string;
        trackId?: string;
        startTime?: Seconds;
      },
    ) => {
      let next = addMediaAsset(projectRef.current, asset);
      let targetAssetId = asset.id;
      if (options?.audioOnly && asset.kind !== "audio") {
        const audioAssetId = `${asset.id}__audio`;
        if (!next.assets[audioAssetId]) {
          next = addMediaAsset(next, {
            ...asset,
            id: audioAssetId,
            kind: "audio",
            hasVideo: false,
          });
        }
        targetAssetId = audioAssetId;
      }
      next = addClipFromAsset(next, targetAssetId, {
        trackId: options?.trackId,
        startTime: options?.startTime,
        audioStreamIndex: options?.audioStreamIndex,
        audioRole: options?.audioRole,
        magnet: viewportRef.current.magnetEnabled,
      });
      commitDiscrete(`Add ${asset.name}`, next);
    },
    [commitDiscrete],
  );

  const handleAddLibraryClipToTimeline = useCallback(
    (libClip: ClipItem, dropCtx?: TimelineDropContext) => {
      const asset = libraryClipToAsset(libClip);
      let next = addMediaAsset(projectRef.current, asset);
      next = addClipFromAsset(next, asset.id, {
        trackId: dropCtx?.trackId,
        startTime: dropCtx?.timeSec,
        magnet: viewportRef.current.magnetEnabled,
      });
      commitDiscrete(`Add ${libClip.title}`, next);
    },
    [commitDiscrete],
  );

  const handleAddTextPreset = useCallback(
    (
      preset: { label: string; style: Partial<TextStyle> },
      dropCtx?: TimelineDropContext,
    ) => {
      const startTime = dropCtx?.timeSec ?? viewportRef.current.playheadSec;
      const beforeIds = new Set(Object.keys(projectRef.current.clips));
      const next = addTextClip(projectRef.current, startTime, {
        trackId: dropCtx?.trackId,
        style: preset.style,
      });
      const addedId = Object.keys(next.clips).find((id) => !beforeIds.has(id));
      commitDiscrete(`Add ${preset.label}`, next);
      if (addedId) {
        updateViewport({ selectedClipIds: [addedId], selectedTransitionId: null });
      }
    },
    [commitDiscrete, updateViewport],
  );

  const handleApplyTransition = useCallback(
    (
      type: StudioTransitionType,
      durationSec = 0.5,
      seamOverride?: { trackId: string; leftClipId: string; rightClipId: string },
    ) => {
      const proj = projectRef.current;
      let seam = seamOverride;
      if (!seam) {
        const ph = viewportRef.current.playheadSec;
        const candidateTracks = [
          proj.tracks["V1"],
          ...Object.values(proj.tracks),
        ].filter((t): t is NonNullable<typeof t> => Boolean(t));
        let bestDist = Infinity;
        for (const tr of candidateTracks) {
          for (let i = 0; i < tr.clipIds.length - 1; i++) {
            const left = proj.clips[tr.clipIds[i]];
            const right = proj.clips[tr.clipIds[i + 1]];
            if (!left || !right) continue;
            const seamSec = left.startTime + left.duration;
            if (Math.abs(seamSec - right.startTime) <= 0.05) {
              const d = Math.abs(seamSec - ph);
              if (d < bestDist) {
                bestDist = d;
                seam = { trackId: tr.id, leftClipId: left.id, rightClipId: right.id };
              }
            }
          }
          if (seam) break;
        }
      }
      if (!seam) return;

      const next = setTransition(
        proj,
        seam.trackId,
        seam.leftClipId,
        seam.rightClipId,
        type,
        durationSec,
      );
      commitDiscrete("Apply Transition", next);
      const created = Object.values(next.transitions).find(
        (t) =>
          t.leftClipId === seam!.leftClipId && t.rightClipId === seam!.rightClipId,
      );
      if (created) {
        updateViewport({ selectedTransitionId: created.id, selectedClipIds: [] });
      }
    },
    [commitDiscrete, updateViewport],
  );

  const handleApplyFilterPreset = useCallback(
    (filterPreset: StudioFilterPresetId) => {
      const proj = projectRef.current;
      const vp = viewportRef.current;
      const sel = vp.selectedClipIds[0] ? proj.clips[vp.selectedClipIds[0]] : undefined;
      if (
        sel &&
        (sel.kind === "video" ||
          sel.kind === "image" ||
          sel.kind === "freeze" ||
          sel.kind === "adjustment")
      ) {
        const next = updateClipProperties(proj, sel.id, {
          adjustments: { filterPreset },
        });
        commitDiscrete(`Filter ${filterPreset}`, next);
      } else {
        const next = addAdjustmentClip(proj, vp.playheadSec, {
          label: `Filter: ${filterPreset}`,
          adjustments: { filterPreset },
        });
        commitDiscrete(`Add ${filterPreset} Layer`, next);
      }
    },
    [commitDiscrete],
  );

  const handleAddAdjustmentLayer = useCallback(
    (
      preset?: { label: string; filterPreset: StudioFilterPresetId },
      dropCtx?: TimelineDropContext,
    ) => {
      const startTime = dropCtx?.timeSec ?? viewportRef.current.playheadSec;
      const next = addAdjustmentClip(projectRef.current, startTime, {
        trackId: dropCtx?.trackId,
        label: preset?.label ?? "Adjustment Layer",
        adjustments: preset ? { filterPreset: preset.filterPreset } : undefined,
      });
      commitDiscrete("Add Adjustment Layer", next);
    },
    [commitDiscrete],
  );

  const handleDropAssetPayload = useCallback(
    (rawJson: string, ctx: TimelineDropContext) => {
      try {
        const payload = JSON.parse(rawJson) as ClipmaidAssetDragPayload;
        switch (payload.kind) {
          case "media-asset": {
            const asset = projectRef.current.assets[payload.assetId];
            if (asset) {
              handleAddAssetToTimeline(asset, {
                audioOnly: payload.audioOnly,
                audioStreamIndex: payload.audioStreamIndex,
                audioRole: payload.audioRole,
                trackId: ctx.trackId,
                startTime: ctx.timeSec,
              });
            }
            break;
          }
          case "library-clip": {
            const found = libraryClips.find((c) => c.id === payload.clipId);
            if (found) handleAddLibraryClipToTimeline(found, ctx);
            break;
          }
          case "text-preset":
            handleAddTextPreset(payload, ctx);
            break;
          case "transition":
            handleApplyTransition(
              payload.transitionType,
              payload.durationSec,
              ctx.seam,
            );
            break;
          case "filter":
            handleApplyFilterPreset(payload.filterPreset);
            break;
          case "adjustment":
            handleAddAdjustmentLayer(payload, ctx);
            break;
        }
      } catch {
        // Ignore invalid drag payload
      }
    },
    [
      handleAddAdjustmentLayer,
      handleAddAssetToTimeline,
      handleAddLibraryClipToTimeline,
      handleAddTextPreset,
      handleApplyFilterPreset,
      handleApplyTransition,
      libraryClips,
    ],
  );

  const handleDropExternalFiles = useCallback(
    async (files: FileList, ctx: TimelineDropContext) => {
      const dropClipId = clipRef.current?.id;
      for (const file of Array.from(files)) {
        const nativePath = (file as File & { path?: string }).path;
        if (nativePath) {
          try {
            const info = await probeMediaAsset(nativePath);
            if (info) {
              if (clipRef.current?.id !== dropClipId) return;
              const asset = importedMediaToAsset(info, toAssetUrl(info.file_path));
              handleAddAssetToTimeline(asset, {
                trackId: ctx.trackId,
                startTime: ctx.timeSec,
              });
              continue;
            }
          } catch (err) {
            console.error("[EditorView] probeMediaAsset failed:", err);
            if (clipRef.current?.id === dropClipId) {
              setSaveStatusText("Probe failed");
            }
          }
        }
        const probed = await probeBrowserFile(file);
        if (clipRef.current?.id !== dropClipId) {
          URL.revokeObjectURL(probed.assetUrl);
          return;
        }
        createdObjectUrlsRef.current.add(probed.assetUrl);
        const asset: MediaAsset = {
          id: `asset_drop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          kind: probed.kind,
          name: file.name,
          assetUrl: probed.assetUrl,
          durationSec: probed.durationSec,
          fps: 60,
          width: probed.width,
          height: probed.height,
          hasVideo: probed.kind === "video",
          audioStreams:
            probed.kind === "image"
              ? []
              : [{ index: 0, role: "game", channels: 2, sampleRate: 48000 }],
        };
        handleAddAssetToTimeline(asset, {
          trackId: ctx.trackId,
          startTime: ctx.timeSec,
        });
      }
    },
    [handleAddAssetToTimeline],
  );

  // TransformOverlay drag callbacks
  const handlePreviewTransform = useCallback(
    (clipId: string, nextTransform: ClipTransform, nextKeyframes?: KeyframeMap) => {
      const base = projectRef.current;
      const next = updateClipProperties(base, clipId, {
        transform: nextTransform,
        ...(nextKeyframes ? { keyframes: nextKeyframes } : {}),
      });
      setViewport((prev) => ({ ...prev, activeDragDraft: next }));
    },
    [],
  );

  const handleCommitTransformDrag = useCallback(
    (clipId: string, finalTransform: ClipTransform, finalKeyframes?: KeyframeMap) => {
      const base = projectRef.current;
      const finalProject = updateClipProperties(base, clipId, {
        transform: finalTransform,
        ...(finalKeyframes ? { keyframes: finalKeyframes } : {}),
      });
      handleCommitTransaction(finalProject);
    },
    [handleCommitTransaction],
  );

  // Keyboard shortcuts inside Editor
  useEffect(() => {
    if (!clip) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const action = resolveShortcutAction(
        {
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          target: target
            ? {
                tagName: target.tagName,
                isContentEditable: target.isContentEditable,
              }
            : null,
        },
        {
          cursorMode: viewportRef.current.cursorMode,
          selectedClipIds: viewportRef.current.selectedClipIds,
          isEditingText: Boolean(hiddenClipId),
        },
      );
      if (!action) return;

      switch (action) {
        case "toggle-play":
          e.preventDefault();
          handleTogglePlay();
          break;
        case "shuttle-reverse":
          e.preventDefault();
          handleShuttle(-1);
          break;
        case "shuttle-pause":
          e.preventDefault();
          handleShuttle(0);
          break;
        case "shuttle-forward":
          e.preventDefault();
          handleShuttle(1);
          break;
        case "step-frame-back":
          e.preventDefault();
          handleStepFrame(-1);
          break;
        case "step-frame-forward":
          e.preventDefault();
          handleStepFrame(1);
          break;
        case "jump-back":
          e.preventDefault();
          handleSeek(viewportRef.current.playheadSec - 1);
          break;
        case "jump-forward":
          e.preventDefault();
          handleSeek(viewportRef.current.playheadSec + 1);
          break;
        case "jump-start":
          e.preventDefault();
          handleSeek(0);
          break;
        case "jump-end":
          e.preventDefault();
          handleSeek(computeProjectDuration(projectRef.current));
          break;
        case "prev-cut":
          e.preventDefault();
          handleJumpEditPoint(-1);
          break;
        case "next-cut":
          e.preventDefault();
          handleJumpEditPoint(1);
          break;
        case "set-in-point":
          e.preventDefault();
          updateViewport({ inPointSec: viewportRef.current.playheadSec });
          break;
        case "set-out-point":
          e.preventDefault();
          updateViewport({ outPointSec: viewportRef.current.playheadSec });
          break;
        case "clear-in-out":
          e.preventDefault();
          updateViewport({ inPointSec: null, outPointSec: null });
          break;
        case "mode-select":
          e.preventDefault();
          updateViewport({ cursorMode: "select" });
          break;
        case "mode-blade":
          e.preventDefault();
          updateViewport({ cursorMode: "blade" });
          break;
        case "select-left-clips":
          e.preventDefault();
          updateViewport({
            selectedClipIds: Object.values(projectRef.current.clips)
              .filter(
                (c) =>
                  c.startTime + c.duration <=
                  viewportRef.current.playheadSec + 0.01,
              )
              .map((c) => c.id),
          });
          break;
        case "select-right-clips":
          e.preventDefault();
          updateViewport({
            selectedClipIds: Object.values(projectRef.current.clips)
              .filter(
                (c) => c.startTime >= viewportRef.current.playheadSec - 0.01,
              )
              .map((c) => c.id),
          });
          break;
        case "toggle-magnet":
          e.preventDefault();
          updateViewport({ magnetEnabled: !viewportRef.current.magnetEnabled });
          break;
        case "toggle-snapping":
          e.preventDefault();
          updateViewport({ snappingEnabled: !viewportRef.current.snappingEnabled });
          break;
        case "toggle-linkage":
          e.preventDefault();
          updateViewport({ linkageEnabled: !viewportRef.current.linkageEnabled });
          break;
        case "toggle-preview-axis":
          e.preventDefault();
          updateViewport({
            previewAxisEnabled: !viewportRef.current.previewAxisEnabled,
            previewAxisSec: null,
          });
          break;
        case "split-selected":
          e.preventDefault();
          handleSplitSelected();
          break;
        case "split-all":
          e.preventDefault();
          handleSplitAll();
          break;
        case "ripple-trim-left":
          e.preventDefault();
          handleRippleTrimLeft();
          break;
        case "ripple-trim-right":
          e.preventDefault();
          handleRippleTrimRight();
          break;
        case "delete-selected":
          e.preventDefault();
          handleDeleteSelected(false);
          break;
        case "ripple-delete":
          e.preventDefault();
          handleDeleteSelected(true);
          break;
        case "extract-audio":
          e.preventDefault();
          handleExtractAudio();
          break;
        case "toggle-crop":
          e.preventDefault();
          setCropMode((v) => !v);
          break;
        case "toggle-mute-clip": {
          e.preventDefault();
          const selId = viewportRef.current.selectedClipIds[0];
          const sel = selId ? projectRef.current.clips[selId] : undefined;
          if (sel && (sel.kind === "video" || sel.kind === "audio")) {
            commitDiscrete(
              sel.audio.muted ? "Unmute Clip" : "Mute Clip",
              updateClipProperties(projectRef.current, sel.id, {
                audio: { muted: !sel.audio.muted },
              }),
            );
          }
          break;
        }
        case "add-marker":
          e.preventDefault();
          handleAddMarkerAt(viewportRef.current.playheadSec, false);
          break;
        case "add-marker-dialog":
          e.preventDefault();
          handleAddMarkerAt(viewportRef.current.playheadSec, true);
          break;
        case "next-marker": {
          e.preventDefault();
          const nextM = projectRef.current.markers.find(
            (m) => m.timeSec > viewportRef.current.playheadSec + 0.015,
          );
          if (nextM) {
            handleSeek(nextM.timeSec);
            updateViewport({ selectedMarkerId: nextM.id });
          }
          break;
        }
        case "undo":
          e.preventDefault();
          handleUndo();
          break;
        case "redo":
          e.preventDefault();
          handleRedo();
          break;
        case "copy":
          e.preventDefault();
          handleCopy();
          break;
        case "cut":
          e.preventDefault();
          handleCut();
          break;
        case "paste":
          e.preventDefault();
          handlePaste();
          break;
        case "duplicate":
          e.preventDefault();
          handleDuplicate();
          break;
        case "select-all":
          e.preventDefault();
          updateViewport({
            selectedClipIds: Object.values(projectRef.current.clips)
              .filter((c) => !projectRef.current.tracks[c.trackId]?.locked)
              .map((c) => c.id),
          });
          break;
        case "group":
          e.preventDefault();
          handleGroup();
          break;
        case "ungroup":
          e.preventDefault();
          handleUngroup();
          break;
        case "zoom-in":
          e.preventDefault();
          handleZoomStep(1.25);
          break;
        case "zoom-out":
          e.preventDefault();
          handleZoomStep(0.8);
          break;
        case "zoom-fit":
          e.preventDefault();
          handleZoomToFit();
          break;
        case "escape":
          if (cropMode) {
            setCropMode(false);
          } else if (
            viewportRef.current.selectedClipIds.length > 0 ||
            viewportRef.current.selectedTransitionId ||
            viewportRef.current.selectedMarkerId
          ) {
            updateViewport({
              selectedClipIds: [],
              selectedTransitionId: null,
              selectedMarkerId: null,
            });
          }
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    clip,
    commitDiscrete,
    cropMode,
    handleAddMarkerAt,
    handleCopy,
    handleCut,
    handleDeleteSelected,
    handleDuplicate,
    handleExtractAudio,
    handleGroup,
    handleJumpEditPoint,
    handlePaste,
    handleRedo,
    handleRippleTrimLeft,
    handleRippleTrimRight,
    handleSeek,
    handleShuttle,
    handleSplitAll,
    handleSplitSelected,
    handleStepFrame,
    handleTogglePlay,
    handleUndo,
    handleUngroup,
    handleZoomStep,
    handleZoomToFit,
    hiddenClipId,
    updateViewport,
  ]);

  // Export orchestration
  const handleStartExport = useCallback(
    async (
      preset: StudioExportPreset,
      useInOutRange: boolean,
      replaceOriginal: boolean,
      videoFormat: ExportVideoFormat,
      audioFormat: ExportAudioFormat,
    ) => {
      if (!clip || exportInFlightRef.current) return;
      const exportClipId = clip.id;
      exportInFlightRef.current = true;
      activeExportClipIdRef.current = exportClipId;
      setIsExporting(true);
      setExportProgressPct(0);
      setExportError(null);

      try {
        const currentProj = projectRef.current;
        const payload = await buildTimelineExportPayload(currentProj, {
          preset,
          videoFormat,
          audioFormat,
          inPointSec: useInOutRange ? viewportRef.current.inPointSec : null,
          outPointSec: useInOutRange ? viewportRef.current.outPointSec : null,
          renderTextPngBytes: renderTextClipToPngBytes,
          rasterizeTextClip: async (pngBytes, clipId) =>
            await writeTempOverlayPng(`txt_${clipId}`, pngBytes),
        });

        if (clipRef.current?.id !== exportClipId) return;

        const patch = projectToMetadataPatch(currentProj, clip);
        const totalDur = Math.max(0.2, computeProjectDuration(currentProj));
        const legacyParams: StudioExportParams = {
          startSec: patch.trim_start_sec ?? 0,
          endSec: patch.trim_end_sec ?? totalDur,
          aspectRatio: toLegacyAspectRatio(currentProj.canvas.aspectRatio),
          gameVolumePct: patch.game_volume_pct ?? 100,
          gameMuted: patch.game_muted ?? false,
          chatVolumePct: patch.chat_volume_pct ?? 100,
          chatMuted: patch.chat_muted ?? false,
          micVolumePct: patch.mic_volume_pct ?? 100,
          micMuted: patch.mic_muted ?? false,
          trackVolumes: patch.track_volumes,
          trackMutes: patch.track_mutes,
        };

        const result = await onExport(
          clip,
          preset,
          legacyParams,
          payload,
          replaceOriginal,
        );
        if (result && clipRef.current?.id === exportClipId) {
          setLastExportResult(result);
        }
      } catch (err) {
        if (clipRef.current?.id === exportClipId) {
          setExportError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        exportInFlightRef.current = false;
        activeExportClipIdRef.current = null;
        setIsExporting(false);
      }
    },
    [clip, onExport],
  );

  // Toolbar capability derivations
  const selectedClips = useMemo(
    () =>
      viewport.selectedClipIds
        .map((id) => displayProject.clips[id])
        .filter((c): c is Clip => Boolean(c)),
    [displayProject.clips, viewport.selectedClipIds],
  );
  const firstSelected = selectedClips[0];
  const splittableAtPlayhead = useMemo(
    () => Boolean(resolveTargetClipAtPlayhead(displayProject, viewport)),
    [displayProject, resolveTargetClipAtPlayhead, viewport],
  );

  const reverseDisabledReason = useMemo(() => {
    if (!firstSelected) return undefined;
    if (firstSelected.kind !== "video" && firstSelected.kind !== "audio") {
      return "Select a video or audio clip to reverse";
    }
    if (firstSelected.duration > 120) {
      return "Clips over 120s must be split before reversing";
    }
    return undefined;
  }, [firstSelected]);

  const handleChangeCursorMode = useCallback(
    (cursorMode: TimelineViewportState["cursorMode"]) =>
      updateViewport({ cursorMode }),
    [updateViewport],
  );
  const handleToolbarDelete = useCallback(
    () => handleDeleteSelected(false),
    [handleDeleteSelected],
  );
  const handleToolbarRippleDelete = useCallback(
    () => handleDeleteSelected(true),
    [handleDeleteSelected],
  );
  const handleToolbarAddMarker = useCallback(
    () => handleAddMarkerAt(viewportRef.current.playheadSec, false),
    [handleAddMarkerAt],
  );
  const handleToolbarToggleReverse = useCallback(
    () => void handleToggleReverse(),
    [handleToggleReverse],
  );
  const handleToolbarToggleCrop = useCallback(
    () => setCropMode((v) => !v),
    [],
  );
  const handleToolbarExtractAudio = useCallback(
    () => handleExtractAudio(),
    [handleExtractAudio],
  );
  const handleToolbarTogglePreviewAxis = useCallback(
    () =>
      updateViewport({
        previewAxisEnabled: !viewportRef.current.previewAxisEnabled,
        previewAxisSec: null,
      }),
    [updateViewport],
  );
  const handleToolbarToggleMagnet = useCallback(
    () => updateViewport({ magnetEnabled: !viewportRef.current.magnetEnabled }),
    [updateViewport],
  );
  const handleToolbarToggleSnapping = useCallback(
    () =>
      updateViewport({ snappingEnabled: !viewportRef.current.snappingEnabled }),
    [updateViewport],
  );
  const handleToolbarToggleLinkage = useCallback(
    () =>
      updateViewport({ linkageEnabled: !viewportRef.current.linkageEnabled }),
    [updateViewport],
  );
  const handleToolbarZoomOut = useCallback(
    () => handleZoomStep(0.8),
    [handleZoomStep],
  );
  const handleToolbarZoomIn = useCallback(
    () => handleZoomStep(1.25),
    [handleZoomStep],
  );
  const handleToolbarZoomChange = useCallback(
    (nextPps: number) => {
      const vp = viewportRef.current;
      const clamped = Math.max(minPps, Math.min(MAX_ZOOM_PPS, nextPps));
      const scrollLeftPx = computeZoomScrollLeft(
        vp.playheadSec,
        clamped,
        vp.viewportWidthPx * 0.5,
      );
      updateViewport({ pixelsPerSecond: clamped, scrollLeftPx });
    },
    [minPps, updateViewport],
  );

  const canFreeze = Boolean(
    (firstSelected?.kind === "video" &&
      viewport.playheadSec >= firstSelected.startTime &&
      viewport.playheadSec <= firstSelected.startTime + firstSelected.duration) ||
      (splittableAtPlayhead &&
        resolveTargetClipAtPlayhead(displayProject, viewport)?.kind === "video"),
  );
  const canReverse =
    Boolean(firstSelected) &&
    (firstSelected!.kind === "video" || firstSelected!.kind === "audio") &&
    firstSelected!.duration <= 120 &&
    !displayProject.tracks[firstSelected!.trackId]?.locked;
  const isReversedActive = Boolean(
    firstSelected &&
      (firstSelected.kind === "video" || firstSelected.kind === "audio") &&
      firstSelected.reversed,
  );
  const isReversingBusy = Boolean(
    firstSelected && reversingClipIds.has(firstSelected.id),
  );
  const canFlipH = Boolean(
    firstSelected &&
      (firstSelected.kind === "video" ||
        firstSelected.kind === "image" ||
        firstSelected.kind === "freeze" ||
        firstSelected.kind === "text"),
  );
  const isFlipHActive = Boolean(
    firstSelected &&
      (firstSelected.kind === "video" ||
        firstSelected.kind === "image" ||
        firstSelected.kind === "freeze" ||
        firstSelected.kind === "text") &&
      firstSelected.transform.flipH,
  );
  const canRotate90 = canFlipH;
  const canCrop = Boolean(
    firstSelected &&
      (firstSelected.kind === "video" ||
        firstSelected.kind === "image" ||
        firstSelected.kind === "freeze"),
  );
  const canExtractAudio = Boolean(
    firstSelected &&
      firstSelected.kind === "video" &&
      !firstSelected.audioDetached,
  );
  const canGroup = selectedClips.length >= 2;
  const canUngroup = selectedClips.some((c) => Boolean(c.groupId));
  const undoLabel = history.past[history.past.length - 1]?.label;
  const redoLabel = history.future[history.future.length - 1]?.label;
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;
  const canDelete =
    selectedClips.length > 0 || Boolean(viewport.selectedMarkerId);
  const canRippleDelete = selectedClips.length > 0;

  const toolbarProps: TimelineToolbarProps = useMemo(
    () => ({
      cursorMode: viewport.cursorMode,
      onChangeCursorMode: handleChangeCursorMode,
      canUndo,
      canRedo,
      undoLabel,
      redoLabel,
      onUndo: handleUndo,
      onRedo: handleRedo,

      canSplit: splittableAtPlayhead,
      canDeleteLeft: splittableAtPlayhead,
      canDeleteRight: splittableAtPlayhead,
      canDelete,
      canRippleDelete,
      canFreeze,
      canReverse,
      isReversedActive,
      isReversingBusy,
      reverseDisabledReason,
      canFlipH,
      isFlipHActive,
      canRotate90,
      canCrop,
      isCropActive: cropMode,
      canExtractAudio,
      canGroup,
      canUngroup,

      onSplit: handleSplitSelected,
      onDeleteLeft: handleRippleTrimLeft,
      onDeleteRight: handleRippleTrimRight,
      onDelete: handleToolbarDelete,
      onRippleDelete: handleToolbarRippleDelete,
      onAddMarker: handleToolbarAddMarker,
      onFreezeFrame: handleFreezeFrame,
      onToggleReverse: handleToolbarToggleReverse,
      onToggleFlipH: handleToggleFlipH,
      onRotate90: handleRotate90,
      onToggleCrop: handleToolbarToggleCrop,
      onExtractAudio: handleToolbarExtractAudio,
      onGroup: handleGroup,
      onUngroup: handleUngroup,

      previewAxisEnabled: viewport.previewAxisEnabled,
      magnetEnabled: viewport.magnetEnabled,
      snappingEnabled: viewport.snappingEnabled,
      linkageEnabled: viewport.linkageEnabled,
      onTogglePreviewAxis: handleToolbarTogglePreviewAxis,
      onToggleMagnet: handleToolbarToggleMagnet,
      onToggleSnapping: handleToolbarToggleSnapping,
      onToggleLinkage: handleToolbarToggleLinkage,

      pixelsPerSecond: viewport.pixelsPerSecond,
      minPps,
      maxPps: MAX_ZOOM_PPS,
      onZoomToFit: handleZoomToFit,
      onZoomOut: handleToolbarZoomOut,
      onZoomIn: handleToolbarZoomIn,
      onZoomChange: handleToolbarZoomChange,
    }),
    [
      canCrop,
      canDelete,
      canExtractAudio,
      canFlipH,
      canFreeze,
      canGroup,
      canRedo,
      canReverse,
      canRippleDelete,
      canRotate90,
      canUndo,
      canUngroup,
      cropMode,
      handleChangeCursorMode,
      handleFreezeFrame,
      handleGroup,
      handleRedo,
      handleRippleTrimLeft,
      handleRippleTrimRight,
      handleRotate90,
      handleSplitSelected,
      handleToggleFlipH,
      handleToolbarAddMarker,
      handleToolbarDelete,
      handleToolbarExtractAudio,
      handleToolbarRippleDelete,
      handleToolbarToggleCrop,
      handleToolbarToggleLinkage,
      handleToolbarToggleMagnet,
      handleToolbarTogglePreviewAxis,
      handleToolbarToggleReverse,
      handleToolbarToggleSnapping,
      handleToolbarZoomChange,
      handleToolbarZoomIn,
      handleToolbarZoomOut,
      handleUndo,
      handleUngroup,
      handleZoomToFit,
      isFlipHActive,
      isReversedActive,
      isReversingBusy,
      minPps,
      redoLabel,
      reverseDisabledReason,
      splittableAtPlayhead,
      undoLabel,
      viewport.cursorMode,
      viewport.linkageEnabled,
      viewport.magnetEnabled,
      viewport.pixelsPerSecond,
      viewport.previewAxisEnabled,
      viewport.snappingEnabled,
    ],
  );

  if (!clip) {
    return (
      <div className="editor-studio flex flex-1 flex-col items-center justify-center gap-3 bg-editor-bg p-8 text-center text-ink">
        <div className="flex h-12 w-12 items-center justify-center border border-rule bg-editor-panel-2 text-editor-accent">
          <Scissors className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="display-head text-lg text-ink">
          No Clip Selected in Studio
        </h1>
        <p className="max-w-sm text-xs text-muted">
          Select a clip from the library or import local video, audio, or image
          files to begin multi-track editing.
        </p>
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-8 items-center border border-rule-2 bg-editor-panel px-3 text-xs text-ink transition-colors hover:bg-editor-panel-3"
          >
            Back to Library
          </button>
          <button
            type="button"
            onClick={() => void handleImportMedia()}
            className="inline-flex h-8 items-center gap-1.5 bg-editor-accent px-3 text-xs font-semibold text-accent-ink transition-opacity hover:opacity-90"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Import Media</span>
          </button>
        </div>
      </div>
    );
  }

  const activeFilterPreset: StudioFilterPresetId | null =
    firstSelected &&
    (firstSelected.kind === "video" ||
      firstSelected.kind === "image" ||
      firstSelected.kind === "freeze" ||
      firstSelected.kind === "adjustment")
      ? firstSelected.adjustments.filterPreset
      : null;

  return (
    <EditorWorkspace
      projectName={displayProject.name}
      onRenameProject={(name) =>
        commitDiscrete("Rename Project", { ...projectRef.current, name })
      }
      saveStatusText={saveStatusText}
      onSaveProject={() => {
        if (autosaveTimerRef.current !== null) {
          window.clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        pendingAutosaveRef.current = null;
        const savedClipId = clip.id;
        const patch = projectToMetadataPatch(projectRef.current, clip);
        onSaveClipDetails(savedClipId, patch);
        void saveEditorProject(savedClipId, JSON.stringify(projectRef.current))
          .then(() => {
            if (clipRef.current?.id === savedClipId) {
              setSaveStatusText("Saved");
            }
          })
          .catch((err) => {
            console.error("[EditorView] saveEditorProject failed:", err);
            if (clipRef.current?.id === savedClipId) {
              setSaveStatusText("Save failed");
            }
          });
      }}
      hasPrevClip={hasPrev}
      hasNextClip={hasNext}
      onPrevClip={onPrevClip}
      onNextClip={onNextClip}
      onBack={onBack}
      canUndo={history.past.length > 0}
      canRedo={history.future.length > 0}
      onUndo={handleUndo}
      onRedo={handleRedo}
      isExporting={isExporting}
      exportProgressPct={exportProgressPct}
      exportError={exportError}
      lastExportFileName={lastExportResult?.file_name ?? null}
      hasInOutRange={
        viewport.inPointSec !== null &&
        viewport.outPointSec !== null &&
        viewport.outPointSec > viewport.inPointSec
      }
      projectDurationSec={projectDurationSec}
      onStartExport={(
        preset,
        useInOut,
        replaceOriginal,
        videoFormat,
        audioFormat,
      ) =>
        void handleStartExport(
          preset,
          useInOut,
          replaceOriginal,
          videoFormat,
          audioFormat,
        )
      }
      onRevealLastExport={
        lastExportResult
          ? () => onRevealFile(lastExportResult.output_path)
          : undefined
      }
      assetPanel={
        <AssetToolPanel
          assets={displayProject.assets}
          libraryClips={libraryClips}
          activeFilterPreset={activeFilterPreset}
          onImportMedia={() => void handleImportMedia()}
          onAddAssetToTimeline={handleAddAssetToTimeline}
          onAddLibraryClipToTimeline={(lc) => handleAddLibraryClipToTimeline(lc)}
          onAddTextPreset={(preset) => handleAddTextPreset(preset)}
          onApplyTransition={(type, dur) => handleApplyTransition(type, dur)}
          onApplyFilterPreset={handleApplyFilterPreset}
          onAddAdjustmentLayer={(preset) => handleAddAdjustmentLayer(preset)}
        />
      }
      playerPanel={
        <PlayerMonitor
          project={displayProject}
          playbackEngine={playbackEngine}
          playheadSec={viewport.playheadSec}
          isPlaying={viewport.isPlaying}
          shuttleRate={viewport.shuttleRate}
          magnification={viewport.previewMagnification}
          onChangeMagnification={(previewMagnification) =>
            updateViewport({ previewMagnification })
          }
          previewMuted={previewMuted}
          onTogglePreviewMute={() => setPreviewMuted((v) => !v)}
          selectedClipIds={viewport.selectedClipIds}
          cropMode={cropMode}
          snappingEnabled={viewport.snappingEnabled}
          hiddenClipId={hiddenClipId}
          onSeek={handleSeek}
          onStepFrame={handleStepFrame}
          onTogglePlay={handleTogglePlay}
          onChangeAspectRatio={(aspectRatio) =>
            commitDiscrete(
              `Format ${aspectRatio}`,
              updateCanvasSettings(projectRef.current, { aspectRatio }),
            )
          }
          onCaptureSnapshot={() => {
            const ph = viewportRef.current.playheadSec;
            const mainTrack = projectRef.current.tracks["V1"];
            const activeV1 = (mainTrack?.clipIds ?? [])
              .map((id) => projectRef.current.clips[id])
              .find(
                (c) =>
                  c &&
                  c.kind === "video" &&
                  ph >= c.startTime &&
                  ph <= c.startTime + c.duration,
              );
            const sourceSec =
              activeV1 && activeV1.kind === "video"
                ? activeV1.reversed
                  ? activeV1.sourceOut - (ph - activeV1.startTime) * activeV1.speed
                  : activeV1.sourceIn + (ph - activeV1.startTime) * activeV1.speed
                : ph;
            return onCaptureSnapshot(clip, Math.max(0, sourceSec));
          }}
          onExitCropMode={() => setCropMode(false)}
          onBeginTransformDrag={handleBeginTransaction}
          onPreviewTransform={handlePreviewTransform}
          onCommitTransformDrag={handleCommitTransformDrag}
          onCancelTransformDrag={handleCancelTransaction}
          onStartInlineTextEdit={(clipId) => {
            setHiddenClipId(clipId);
            playbackEngine.setHiddenClipId(clipId);
          }}
          onCommitInlineTextEdit={(clipId, newText) => {
            setHiddenClipId(null);
            playbackEngine.setHiddenClipId(null);
            commitDiscrete(
              "Edit Text",
              updateClipProperties(projectRef.current, clipId, {
                style: { content: newText },
              }),
            );
          }}
          onCancelInlineTextEdit={() => {
            setHiddenClipId(null);
            playbackEngine.setHiddenClipId(null);
          }}
        />
      }
      inspectorPanel={
        <DetailsInspector
          project={displayProject}
          viewport={viewport}
          sourceClip={clip}
          reversingClipIds={reversingClipIds}
          isInteractiveCrop={cropMode}
          onToggleInteractiveCrop={() => setCropMode((v) => !v)}
          onBeginTransaction={handleBeginTransaction}
          onPreviewProject={(nextProject) =>
            updateViewport({ activeDragDraft: nextProject })
          }
          onCommitTransaction={handleCommitTransaction}
          onCancelTransaction={handleCancelTransaction}
          onCommitDiscrete={commitDiscrete}
          onSelectClip={(clipId) =>
            updateViewport({
              selectedClipIds: [clipId],
              selectedTransitionId: null,
              selectedMarkerId: null,
            })
          }
          onClearSelection={() =>
            updateViewport({
              selectedClipIds: [],
              selectedTransitionId: null,
              selectedMarkerId: null,
            })
          }
          onSeekToTime={handleSeek}
          onExtractAudio={(clipId) => handleExtractAudio(clipId)}
          onToggleReverse={(clipId) => void handleToggleReverse(clipId)}
          onSaveClipDetails={(patch) => {
            if (patch.title) {
              setProject((curr) => ({ ...curr, name: patch.title! }));
            }
            onSaveClipDetails(clip.id, patch);
          }}
        />
      }
      timelinePanel={
        <TimelinePanel
          project={project}
          displayProject={displayProject}
          viewport={viewport}
          toolbarProps={toolbarProps}
          reversingClipIds={reversingClipIds}
          canPaste={clipboard.length > 0}
          mediaCache={sharedMediaCache}
          onUpdateViewport={updateViewport}
          onBeginScrub={() => playbackEngine.beginScrub()}
          onScrubTo={(timeSec) => {
            playbackEngine.seek(timeSec, true);
            setViewport((prev) => ({ ...prev, playheadSec: timeSec }));
          }}
          onEndScrub={(timeSec) => {
            playbackEngine.endScrub(timeSec);
            setViewport((prev) => ({ ...prev, playheadSec: timeSec }));
          }}
          onBeginTransaction={handleBeginTransaction}
          onCommitTransaction={handleCommitTransaction}
          onCancelTransaction={handleCancelTransaction}
          onSelectClips={(selectedClipIds) =>
            updateViewport({
              selectedClipIds,
              selectedTransitionId: null,
              selectedMarkerId: null,
            })
          }
          onSelectTransition={(selectedTransitionId) =>
            updateViewport({
              selectedTransitionId,
              selectedClipIds: [],
              selectedMarkerId: null,
            })
          }
          onSelectMarker={(selectedMarkerId) =>
            updateViewport({
              selectedMarkerId,
              selectedClipIds: [],
              selectedTransitionId: null,
            })
          }
          onSplitClipAt={handleSplitClipAt}
          onAddTrack={(kind: TrackKind) =>
            commitDiscrete(`Add ${kind} track`, addTrack(projectRef.current, kind))
          }
          onToggleTrackProp={(trackId, prop) => {
            const tr = projectRef.current.tracks[trackId];
            if (!tr) return;
            commitDiscrete(
              `Toggle track ${prop}`,
              updateTrackState(projectRef.current, trackId, { [prop]: !tr[prop] }),
            );
          }}
          onContextAction={(action, contextTimeSec, targetClipId, targetMarkerId) => {
            switch (action) {
              case "split":
                if (targetClipId) {
                  handleSplitClipAt(targetClipId, contextTimeSec);
                }
                break;
              case "copy":
                handleCopy();
                break;
              case "cut":
                handleCut();
                break;
              case "paste":
                handlePaste(contextTimeSec);
                break;
              case "duplicate":
                handleDuplicate();
                break;
              case "delete":
                handleDeleteSelected(false);
                break;
              case "ripple-delete":
                handleDeleteSelected(true);
                break;
              case "extract-audio":
                handleExtractAudio(targetClipId);
                break;
              case "freeze":
                if (targetClipId) {
                  const next = insertFreezeFrame(
                    projectRef.current,
                    targetClipId,
                    contextTimeSec,
                    2.0,
                  );
                  commitDiscrete("Insert Freeze Frame", next);
                }
                break;
              case "reverse":
                void handleToggleReverse(targetClipId);
                break;
              case "group":
                handleGroup();
                break;
              case "ungroup":
                handleUngroup();
                break;
              case "add-marker":
                handleAddMarkerAt(contextTimeSec, false);
                break;
              case "delete-marker":
                if (targetMarkerId) {
                  commitDiscrete(
                    "Delete Marker",
                    deleteMarker(projectRef.current, targetMarkerId),
                  );
                  updateViewport({ selectedMarkerId: null });
                }
                break;
            }
          }}
          onDropAssetPayload={handleDropAssetPayload}
          onDropExternalFiles={(files, ctx) => void handleDropExternalFiles(files, ctx)}
        />
      }
    />
  );
}
