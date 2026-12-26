import type {
  AspectRatioMode,
  ClipItem,
  UpdateClipMetadataRequest,
} from "../types/clipmaid";
import {
  addClipFromAsset,
  addMediaAsset,
  createInitialProject,
} from "./commands";
import { resolveAspectDimensions, snapToFrame } from "./math";
import type {
  AudioStreamInfo,
  ImportedMediaInfo,
  MediaAsset,
  ProjectState,
  StudioAspectRatio,
  VideoClip,
} from "./types";

export const resolveCanvasDimensions = resolveAspectDimensions;

export function parseResolutionString(
  resolution: string,
): { width: number; height: number } {
  const match = /^(\d{3,5})\s*[x×]\s*(\d{3,5})$/i.exec(resolution.trim());
  if (match) {
    return {
      width: Number(match[1]) || 1920,
      height: Number(match[2]) || 1080,
    };
  }
  const lower = resolution.toLowerCase();
  if (lower.includes("2160") || lower.includes("4k")) {
    return { width: 3840, height: 2160 };
  }
  if (lower.includes("1440")) {
    return { width: 2560, height: 1440 };
  }
  if (lower.includes("720")) {
    return { width: 1280, height: 720 };
  }
  return { width: 1920, height: 1080 };
}

function buildAudioStreams(
  count: number,
  roles?: readonly string[],
): AudioStreamInfo[] {
  const fallbackRoles = ["game", "chat", "mic"];
  const streamCount = Math.max(0, count);
  const streams: AudioStreamInfo[] = [];

  for (let i = 0; i < streamCount; i++) {
    const role = roles?.[i] || fallbackRoles[i] || `track_${i + 1}`;
    streams.push({
      index: i,
      role,
      channels: 2,
      sampleRate: 48000,
    });
  }
  return streams;
}

function sanitizePositiveFinite(
  value: number | undefined | null,
  fallback: number,
  min = 0,
): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.max(min, value);
}

export function libraryClipToAsset(
  clip: ClipItem,
  assetUrlOverride?: string,
): MediaAsset {
  const dims = parseResolutionString(clip.resolution || "1920x1080");
  const roles = clip.audioTrackRoles ?? [];
  const rawTrackCount =
    typeof clip.audioTracks === "number" && Number.isFinite(clip.audioTracks)
      ? Math.floor(clip.audioTracks)
      : 1;
  const trackCount = Math.max(rawTrackCount, roles.length);

  return {
    id: `asset_lib_${clip.id}`,
    kind: "video",
    name: clip.title || clip.id,
    filePath: clip.filePath,
    assetUrl: assetUrlOverride ?? clip.videoUrl ?? clip.filePath ?? "",
    durationSec: sanitizePositiveFinite(clip.durationSec, 0.1, 0.1),
    fps: sanitizePositiveFinite(clip.fps, 60),
    width: dims.width,
    height: dims.height,
    hasVideo: true,
    audioStreams: buildAudioStreams(trackCount, roles),
  };
}

export function importedMediaToAsset(
  info: ImportedMediaInfo,
  assetUrl?: string,
): MediaAsset {
  const safeDuration =
    info.kind === "image"
      ? sanitizePositiveFinite(info.duration_sec, 5.0)
      : sanitizePositiveFinite(info.duration_sec, 0.1, 0.1);

  const safeAudioTracks =
    typeof info.audio_tracks === "number" && Number.isFinite(info.audio_tracks)
      ? Math.max(0, Math.floor(info.audio_tracks))
      : 0;
  const audioCount =
    info.kind === "image"
      ? 0
      : Math.max(
          safeAudioTracks,
          info.audio_track_roles?.length ?? 0,
          info.kind === "audio" ? 1 : 0,
        );

  return {
    id: `asset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: info.kind,
    name: info.file_name,
    filePath: info.file_path,
    assetUrl: assetUrl ?? info.file_path,
    durationSec: safeDuration,
    fps: sanitizePositiveFinite(info.fps, 60),
    width:
      typeof info.width === "number" && Number.isFinite(info.width) && info.width > 0
        ? Math.round(info.width)
        : 1920,
    height:
      typeof info.height === "number" && Number.isFinite(info.height) && info.height > 0
        ? Math.round(info.height)
        : 1080,
    hasVideo: info.kind === "video",
    audioStreams: buildAudioStreams(audioCount, info.audio_track_roles),
  };
}

export interface ClipItemToProjectOptions {
  assetUrl?: string;
  fps?: number;
}

export function clipItemToInitialProject(
  clip: ClipItem,
  options: ClipItemToProjectOptions = {},
): ProjectState {
  const asset = libraryClipToAsset(clip, options.assetUrl);
  const fps = sanitizePositiveFinite(options.fps, asset.fps);
  const aspectRatio: StudioAspectRatio = clip.aspectRatio || "original";
  const canvasDims = resolveCanvasDimensions(aspectRatio, asset.width, asset.height);

  let project = createInitialProject({
    name: clip.title || "Untitled Clip",
    sourceClipId: clip.id,
    sourceFilePath: clip.filePath,
    canvas: {
      aspectRatio,
      width: canvasDims.width,
      height: canvasDims.height,
      fps,
    },
  });

  project = addMediaAsset(project, asset);

  const minFrame = 1 / fps;
  const maxTrimStart = Math.max(0, asset.durationSec - minFrame);
  const rawTrimStart =
    typeof clip.trimStartSec === "number" && Number.isFinite(clip.trimStartSec)
      ? clip.trimStartSec
      : 0;
  const trimStart = Math.min(maxTrimStart, Math.max(0, rawTrimStart));

  const rawTrimEndInput =
    typeof clip.trimEndSec === "number" && Number.isFinite(clip.trimEndSec)
      ? clip.trimEndSec
      : asset.durationSec;
  const rawTrimEnd =
    rawTrimEndInput > trimStart ? rawTrimEndInput : asset.durationSec;
  const trimEnd = Math.min(
    asset.durationSec,
    Math.max(trimStart + minFrame, rawTrimEnd),
  );

  const trackVolumesPct: Record<string, number> = {
    ...(clip.trackVolumes ?? {}),
  };
  const trackMutes: Record<string, boolean> = {
    ...(clip.trackMutes ?? {}),
  };

  if (trackVolumesPct["game"] === undefined) {
    trackVolumesPct["game"] = clip.gameVolumePct ?? 100;
  }
  if (trackVolumesPct["chat"] === undefined) {
    trackVolumesPct["chat"] = clip.chatVolumePct ?? 100;
  }
  if (trackVolumesPct["mic"] === undefined) {
    trackVolumesPct["mic"] = clip.micVolumePct ?? 100;
  }

  if (trackMutes["game"] === undefined) {
    trackMutes["game"] = clip.gameMuted ?? false;
  }
  if (trackMutes["chat"] === undefined) {
    trackMutes["chat"] = clip.chatMuted ?? false;
  }
  if (trackMutes["mic"] === undefined) {
    trackMutes["mic"] = clip.micMuted ?? false;
  }

  project = addClipFromAsset(project, asset.id, {
    trackId: "V1",
    startTime: 0,
    sourceIn: snapToFrame(trimStart, fps),
    sourceOut: snapToFrame(trimEnd, fps),
    audioSettings: {
      trackVolumesPct,
      trackMutes,
    },
  });

  const bookmarks = (clip.bookmarks ?? []).filter(
    (sec) => Number.isFinite(sec) && sec >= trimStart && sec <= trimEnd,
  );
  if (bookmarks.length > 0) {
    project = {
      ...project,
      markers: bookmarks.map((sec, idx) => ({
        id: `bm_${idx}`,
        timeSec: snapToFrame(sec - trimStart, fps),
        label: "Highlight",
        color: "cyan" as const,
      })),
    };
  }

  return project;
}

function toSupportedAspectRatioMode(aspect: StudioAspectRatio): AspectRatioMode {
  // Backend accepts Option<String> for aspect_ratio; preserve all StudioAspectRatio
  // values until AspectRatioMode in src/types/clipmaid.ts is widened.
  switch (aspect) {
    case "original":
    case "16:9":
    case "4:3":
    case "9:16":
    case "1:1":
    case "4:5":
      return aspect as AspectRatioMode;
    default:
      return "original";
  }
}

function mapTimelineTimeToSourceTime(
  timeSec: number,
  sourceClips: readonly VideoClip[],
): number {
  const eps = 1e-4;
  const containingClip = sourceClips.find(
    (c) =>
      timeSec >= c.startTime - eps &&
      timeSec <= c.startTime + c.duration + eps,
  );
  if (containingClip) {
    const speed = sanitizePositiveFinite(containingClip.speed, 1);
    const localTime = Math.max(
      0,
      Math.min(containingClip.duration, timeSec - containingClip.startTime),
    );
    const rawSource = containingClip.reversed
      ? containingClip.sourceOut - localTime * speed
      : containingClip.sourceIn + localTime * speed;
    const minSource = Math.min(containingClip.sourceIn, containingClip.sourceOut);
    const maxSource = Math.max(containingClip.sourceIn, containingClip.sourceOut);
    return Math.min(maxSource, Math.max(minSource, rawSource));
  }

  const firstClip = sourceClips[0];
  if (!firstClip) {
    return timeSec;
  }
  const speed = sanitizePositiveFinite(firstClip.speed, 1);
  const localTime = timeSec - firstClip.startTime;
  return firstClip.reversed
    ? firstClip.sourceOut - localTime * speed
    : firstClip.sourceIn + localTime * speed;
}

export function projectToMetadataPatch(
  project: ProjectState,
  originalClip: ClipItem,
): Omit<UpdateClipMetadataRequest, "file_path"> {
  const mainTrack = project.tracks["V1"];
  const sourceAssetId = `asset_lib_${originalClip.id}`;

  const sourceVideos = (mainTrack?.clipIds ?? [])
    .map((id) => project.clips[id])
    .filter(
      (c): c is VideoClip =>
        Boolean(c) &&
        c.kind === "video" &&
        (c.assetId === sourceAssetId ||
          project.assets[c.assetId]?.filePath === originalClip.filePath),
    )
    .sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));

  const primaryVideo = sourceVideos[0];

  const patch: Omit<UpdateClipMetadataRequest, "file_path"> = {
    title: project.name,
    aspect_ratio: toSupportedAspectRatioMode(project.canvas.aspectRatio),
  };

  if (primaryVideo) {
    patch.trim_start_sec = Math.min(...sourceVideos.map((c) => c.sourceIn));
    patch.trim_end_sec = Math.max(...sourceVideos.map((c) => c.sourceOut));

    const vols = primaryVideo.audio.trackVolumesPct;
    const mutes = primaryVideo.audio.trackMutes;

    patch.track_volumes = { ...vols };
    patch.track_mutes = { ...mutes };

    if (vols["game"] !== undefined) patch.game_volume_pct = vols["game"];
    if (vols["chat"] !== undefined) patch.chat_volume_pct = vols["chat"];
    if (vols["mic"] !== undefined) patch.mic_volume_pct = vols["mic"];

    if (mutes["game"] !== undefined) patch.game_muted = mutes["game"];
    if (mutes["chat"] !== undefined) patch.chat_muted = mutes["chat"];
    if (mutes["mic"] !== undefined) patch.mic_muted = mutes["mic"];
  }

  const origTrimStart =
    typeof originalClip.trimStartSec === "number" &&
    Number.isFinite(originalClip.trimStartSec)
      ? Math.max(0, originalClip.trimStartSec)
      : 0;
  const origDuration = sanitizePositiveFinite(originalClip.durationSec, 0.1, 0.1);
  const origTrimEnd =
    typeof originalClip.trimEndSec === "number" &&
    Number.isFinite(originalClip.trimEndSec) &&
    originalClip.trimEndSec > origTrimStart
      ? Math.min(origDuration, originalClip.trimEndSec)
      : origDuration;

  const preservedOutOfRange = (originalClip.bookmarks ?? [])
    .filter(
      (sec) =>
        Number.isFinite(sec) &&
        sec >= 0 &&
        (sec < origTrimStart || sec > origTrimEnd),
    )
    .map((sec) => Number(sec.toFixed(3)));

  const mappedMarkers = (project.markers ?? [])
    .filter((m) => Number.isFinite(m.timeSec))
    .map((m) =>
      Number(mapTimelineTimeToSourceTime(m.timeSec, sourceVideos).toFixed(3)),
    )
    .filter((sec) => Number.isFinite(sec) && sec >= 0);

  const combined = Array.from(
    new Set([...preservedOutOfRange, ...mappedMarkers]),
  ).sort((a, b) => a - b);

  patch.bookmarks = combined;

  return patch;
}
