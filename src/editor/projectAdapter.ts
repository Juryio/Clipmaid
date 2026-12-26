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

export function libraryClipToAsset(
  clip: ClipItem,
  assetUrlOverride?: string,
): MediaAsset {
  const dims = parseResolutionString(clip.resolution || "1920x1080");
  const roles = clip.audioTrackRoles ?? [];
  const trackCount = Math.max(clip.audioTracks ?? 1, roles.length);

  return {
    id: `asset_lib_${clip.id}`,
    kind: "video",
    name: clip.title || clip.id,
    filePath: clip.filePath,
    assetUrl: assetUrlOverride ?? clip.videoUrl ?? clip.filePath ?? "",
    durationSec: Math.max(0.1, clip.durationSec),
    fps: clip.fps > 0 ? clip.fps : 60,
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
      ? info.duration_sec > 0
        ? info.duration_sec
        : 5.0
      : Math.max(0.1, info.duration_sec);

  const audioCount =
    info.kind === "image"
      ? 0
      : Math.max(
          info.audio_tracks,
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
    fps: info.fps > 0 ? info.fps : 60,
    width: info.width > 0 ? info.width : 1920,
    height: info.height > 0 ? info.height : 1080,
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
  const fps = options.fps && options.fps > 0 ? options.fps : asset.fps;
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

  const trimStart = Math.max(0, clip.trimStartSec ?? 0);
  const rawTrimEnd =
    clip.trimEndSec > trimStart ? clip.trimEndSec : asset.durationSec;
  const trimEnd = Math.min(asset.durationSec, Math.max(trimStart + 1 / fps, rawTrimEnd));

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

export function projectToMetadataPatch(
  project: ProjectState,
  originalClip: ClipItem,
): Omit<UpdateClipMetadataRequest, "file_path"> {
  const mainTrack = project.tracks["V1"];
  const sourceAssetId = `asset_lib_${originalClip.id}`;

  const primaryVideo = (mainTrack?.clipIds ?? [])
    .map((id) => project.clips[id])
    .find(
      (c): c is VideoClip =>
        Boolean(c) &&
        c.kind === "video" &&
        (c.assetId === sourceAssetId ||
          project.assets[c.assetId]?.filePath === originalClip.filePath),
    );

  const patch: Omit<UpdateClipMetadataRequest, "file_path"> = {
    title: project.name,
    aspect_ratio: toSupportedAspectRatioMode(project.canvas.aspectRatio),
  };

  if (primaryVideo) {
    patch.trim_start_sec = primaryVideo.sourceIn;
    patch.trim_end_sec = primaryVideo.sourceOut;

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

  if (project.markers && project.markers.length > 0) {
    const offset = primaryVideo?.sourceIn ?? 0;
    patch.bookmarks = project.markers
      .map((m) => Number((m.timeSec + offset).toFixed(3)))
      .filter((sec) => Number.isFinite(sec) && sec >= 0);
  } else {
    patch.bookmarks = [];
  }

  return patch;
}
