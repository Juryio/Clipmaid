import { renderTextLayerToContext } from "../components/editor/CanvasCompositor";
import { evaluateClipTransform, evaluateClipVolumeDb } from "./keyframes";
import { clampTransitionDuration, computeProjectDuration } from "./math";
import type {
  AudioClip,
  Clip,
  ClipAdjustments,
  ClipAudioSettings,
  ClipTransform,
  EasingMode,
  Keyframe,
  MediaAsset,
  ProjectState,
  StudioAspectRatio,
  StudioFilterPresetId,
  StudioTransitionType,
  TextAnimationPreset,
  TextClip,
  Track,
  VideoClip,
} from "./types";

export interface ExportMediaInput {
  id: string;
  file_path: string;
  kind: "video" | "audio" | "image";
  audio_streams: number;
  audio_track_roles: string[];
}

export interface ExportKeyframePoint {
  time_sec: number;
  value: number;
  easing: EasingMode;
}

export interface ExportKeyframeChannels {
  position_x?: ExportKeyframePoint[];
  position_y?: ExportKeyframePoint[];
  scale_x?: ExportKeyframePoint[];
  scale_y?: ExportKeyframePoint[];
  rotation?: ExportKeyframePoint[];
  opacity?: ExportKeyframePoint[];
  volume_db?: ExportKeyframePoint[];
}

export interface ExportTimelineClip {
  id: string;
  kind: "video" | "audio" | "image" | "freeze" | "text" | "adjustment";
  track_id: string;
  z_index: number;
  input_id?: string;
  raster_png_path?: string;
  start_sec: number;
  duration_sec: number;
  source_in_sec: number;
  source_out_sec: number;
  speed: number;
  keep_pitch: boolean;
  reversed: boolean;
  audio_detached: boolean;
  audio_stream_index?: number;
  transform?: {
    position_x: number;
    position_y: number;
    scale_x: number;
    scale_y: number;
    rotation: number;
    opacity: number;
    flip_h: boolean;
    flip_v: boolean;
    crop: { x: number; y: number; width: number; height: number };
  };
  adjustments?: {
    filter_preset: StudioFilterPresetId;
    filter_intensity: number;
    brightness: number;
    contrast: number;
    saturation: number;
    temperature: number;
    vignette: number;
  };
  audio?: {
    volume_db: number;
    muted: boolean;
    fade_in_sec: number;
    fade_out_sec: number;
    track_volumes_pct: Record<string, number>;
    track_mutes: Record<string, boolean>;
  };
  text_anim?: {
    in_animation: TextAnimationPreset;
    in_duration_sec: number;
    out_animation: TextAnimationPreset;
    out_duration_sec: number;
  };
  keyframes: ExportKeyframeChannels;
}

export interface ExportTimelineTransition {
  track_id: string;
  left_clip_id: string;
  right_clip_id: string;
  transition_type: StudioTransitionType;
  duration_sec: number;
}

export type StudioExportPreset =
  | "lossless"
  | "high_quality"
  | "discord_10mb"
  | "discord_25mb";

export type ExportVideoFormat = "mp4" | "mkv" | "webm" | "mov" | "none";
export type ExportAudioFormat =
  | "aac"
  | "mp3"
  | "opus"
  | "flac"
  | "wav"
  | "m4a"
  | "ogg";

export interface TimelineExportPayload {
  project_name: string;
  output_dir_hint?: string;
  preset: StudioExportPreset;
  video_format?: ExportVideoFormat;
  audio_format?: ExportAudioFormat;
  in_point_sec?: number;
  out_point_sec?: number;
  canvas: {
    width: number;
    height: number;
    fps: number;
    aspect_ratio: StudioAspectRatio;
    background_mode: "black" | "color" | "blur";
    background_color: string;
  };
  inputs: ExportMediaInput[];
  clips: ExportTimelineClip[];
  transitions: ExportTimelineTransition[];
  temp_files_to_cleanup: string[];
}

export type TextRasterizerCallback = (
  pngBytes: Uint8Array,
  clipId: string,
) => Promise<string>;

export interface BuildExportPayloadOptions {
  preset: StudioExportPreset;
  videoFormat?: ExportVideoFormat;
  audioFormat?: ExportAudioFormat;
  outputDirHint?: string;
  inPointSec?: number | null;
  outPointSec?: number | null;
  rasterizeTextClip?: TextRasterizerCallback;
  cleanupTempFiles?: (paths: string[]) => Promise<void> | void;
  renderTextPngBytes?: (
    clip: TextClip,
    canvasWidth: number,
    canvasHeight: number,
  ) => Promise<Uint8Array>;
}

const EPSILON = 1e-6;

// Minimal valid 1x1 transparent PNG fallback when running in headless Node tests without Canvas2D
const HEADLESS_FALLBACK_PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
  0, 0, 0, 11, 73, 68, 65, 84, 120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1, 13,
  10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

/**
 * Rasterizes a TextClip with neutral transform & animation using the shared
 * Canvas2D renderTextLayerToContext renderer so FFmpeg can animate/composite it
 * via overlay without double-applying transforms or animations.
 */
export async function renderTextClipToPngBytes(
  clip: TextClip,
  canvasWidth: number,
  canvasHeight: number,
): Promise<Uint8Array> {
  const neutralClip: TextClip = {
    ...clip,
    keyframes: {},
    transform: {
      positionX: 0,
      positionY: 0,
      scaleX: 100,
      scaleY: 100,
      uniformScale: true,
      rotation: 0,
      opacity: 100,
      flipH: false,
      flipV: false,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    },
    style: {
      ...clip.style,
      inAnimation: "none",
      inDurationSec: 0,
      outAnimation: "none",
      outDurationSec: 0,
    },
  };

  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error(`Failed to acquire 2D context for text clip "${clip.id}".`);
    }
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);
    renderTextLayerToContext(ctx, neutralClip, 0, canvasWidth, canvasHeight);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return new Uint8Array(await blob.arrayBuffer());
  }

  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error(`Failed to acquire 2D context for text clip "${clip.id}".`);
    }
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);
    renderTextLayerToContext(ctx, neutralClip, 0, canvasWidth, canvasHeight);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png"),
    );
    if (!blob) {
      throw new Error(`Failed to encode PNG blob for text clip "${clip.id}".`);
    }
    return new Uint8Array(await blob.arrayBuffer());
  }

  return HEADLESS_FALLBACK_PNG;
}

function mapTransform(t: ClipTransform): ExportTimelineClip["transform"] {
  return {
    position_x: t.positionX,
    position_y: t.positionY,
    scale_x: t.scaleX,
    scale_y: t.scaleY,
    rotation: t.rotation,
    opacity: t.opacity,
    flip_h: t.flipH,
    flip_v: t.flipV,
    crop: {
      x: t.crop.x,
      y: t.crop.y,
      width: t.crop.width,
      height: t.crop.height,
    },
  };
}

function mapAdjustments(a: ClipAdjustments): ExportTimelineClip["adjustments"] {
  return {
    filter_preset: a.filterPreset,
    filter_intensity: a.filterIntensity,
    brightness: a.brightness,
    contrast: a.contrast,
    saturation: a.saturation,
    temperature: a.temperature,
    vignette: a.vignette,
  };
}

function sanitizeTrackVolumesPct(
  trackVolumesPct: Record<string, number>,
): Record<string, number> {
  const sanitized: Record<string, number> = {};
  for (const [key, value] of Object.entries(trackVolumesPct)) {
    const rounded = Number.isFinite(value) ? Math.round(value) : 0;
    sanitized[key] = Math.max(0, Math.min(0xffffffff, rounded));
  }
  return sanitized;
}

function mapAudio(
  a: ClipAudioSettings,
  forceMuted: boolean,
  trimLeftDelta: number,
  trimRightDelta: number,
  outDuration: number,
): ExportTimelineClip["audio"] {
  const fadeIn = trimLeftDelta > EPSILON ? Math.max(0, a.fadeInSec - trimLeftDelta) : a.fadeInSec;
  const fadeOut = trimRightDelta > EPSILON ? Math.max(0, a.fadeOutSec - trimRightDelta) : a.fadeOutSec;
  return {
    volume_db: a.volumeDb,
    muted: forceMuted || a.muted,
    fade_in_sec: Math.min(outDuration, fadeIn),
    fade_out_sec: Math.min(outDuration, fadeOut),
    track_volumes_pct: sanitizeTrackVolumesPct(a.trackVolumesPct),
    track_mutes: { ...a.trackMutes },
  };
}

function sliceKeyframeChannel(
  points: Keyframe[] | undefined,
  trimLeftDelta: number,
  trimRightDelta: number,
  originalDuration: number,
  evaluateBoundary: (localTimeSec: number) => number,
): ExportKeyframePoint[] | undefined {
  if (!points || points.length === 0) return undefined;

  const sortedPoints = [...points].sort((a, b) => a.localTime - b.localTime);
  const sliceStart = trimLeftDelta;
  const sliceEnd = originalDuration - trimRightDelta;
  const outDuration = sliceEnd - sliceStart;
  if (outDuration <= EPSILON) return undefined;

  const interior: ExportKeyframePoint[] = [];
  for (const kf of sortedPoints) {
    if (kf.localTime >= sliceStart - EPSILON && kf.localTime <= sliceEnd + EPSILON) {
      interior.push({
        time_sec: Math.max(0, Math.min(outDuration, kf.localTime - sliceStart)),
        value: kf.value,
        easing: kf.easing,
      });
    }
  }

  // Ensure smooth boundary anchor points if the export range cuts across an animated curve
  if (trimLeftDelta > EPSILON) {
    const hasStart = interior.some((p) => p.time_sec <= 1e-4);
    if (!hasStart) {
      let leftEasing: EasingMode = "linear";
      let hasRightOfStart = false;
      for (const kf of sortedPoints) {
        if (kf.localTime < sliceStart - EPSILON) {
          leftEasing = kf.easing;
        } else if (kf.localTime > sliceStart + EPSILON) {
          hasRightOfStart = true;
          break;
        }
      }
      interior.unshift({
        time_sec: 0,
        value: evaluateBoundary(sliceStart),
        easing: hasRightOfStart ? leftEasing : "linear",
      });
    }
  }
  if (trimRightDelta > EPSILON) {
    const hasEnd = interior.some((p) => Math.abs(p.time_sec - outDuration) <= 1e-4);
    if (!hasEnd) {
      interior.push({
        time_sec: outDuration,
        value: evaluateBoundary(sliceEnd),
        easing: "linear",
      });
    }
  }

  interior.sort((a, b) => a.time_sec - b.time_sec);
  return interior.length > 0 ? interior : undefined;
}

function buildExportKeyframes(
  clip: Clip,
  trimLeftDelta: number,
  trimRightDelta: number,
): ExportKeyframeChannels {
  const kf = clip.keyframes;
  const channels: ExportKeyframeChannels = {};

  if (clip.kind !== "audio" && clip.kind !== "adjustment") {
    const posX = sliceKeyframeChannel(
      kf.positionX,
      trimLeftDelta,
      trimRightDelta,
      clip.duration,
      (t) => evaluateClipTransform(clip, t).positionX,
    );
    const posY = sliceKeyframeChannel(
      kf.positionY,
      trimLeftDelta,
      trimRightDelta,
      clip.duration,
      (t) => evaluateClipTransform(clip, t).positionY,
    );
    const scaleX = sliceKeyframeChannel(
      kf.scaleX,
      trimLeftDelta,
      trimRightDelta,
      clip.duration,
      (t) => evaluateClipTransform(clip, t).scaleX,
    );
    const scaleY = sliceKeyframeChannel(
      kf.scaleY,
      trimLeftDelta,
      trimRightDelta,
      clip.duration,
      (t) => evaluateClipTransform(clip, t).scaleY,
    );
    const rotation = sliceKeyframeChannel(
      kf.rotation,
      trimLeftDelta,
      trimRightDelta,
      clip.duration,
      (t) => evaluateClipTransform(clip, t).rotation,
    );
    const opacity = sliceKeyframeChannel(
      kf.opacity,
      trimLeftDelta,
      trimRightDelta,
      clip.duration,
      (t) => evaluateClipTransform(clip, t).opacity,
    );
    if (posX) channels.position_x = posX;
    if (posY) channels.position_y = posY;
    if (scaleX) channels.scale_x = scaleX;
    if (scaleY) channels.scale_y = scaleY;
    if (rotation) channels.rotation = rotation;
    if (opacity) channels.opacity = opacity;
  }

  if (clip.kind === "video" || clip.kind === "audio") {
    const volumeDb = sliceKeyframeChannel(
      kf.volumeDb,
      trimLeftDelta,
      trimRightDelta,
      clip.duration,
      (t) => evaluateClipVolumeDb(clip, t),
    );
    if (volumeDb) channels.volume_db = volumeDb;
  }

  return channels;
}

function isTrackAudible(project: ProjectState, track: Track): boolean {
  if (track.muted) return false;
  const anySolo = Object.values(project.tracks).some((t) => t.solo);
  return !anySolo || track.solo;
}

function requireExportableAsset(
  project: ProjectState,
  assetId: string,
  usedInputs: Map<string, ExportMediaInput>,
): MediaAsset {
  const asset = project.assets[assetId];
  if (!asset) {
    throw new Error(`Missing media asset "${assetId}" referenced by timeline clip.`);
  }
  if (!asset.filePath) {
    throw new Error(
      `Media asset "${asset.name}" has no local file path and cannot be exported via FFmpeg.`,
    );
  }
  if (!usedInputs.has(asset.id)) {
    usedInputs.set(asset.id, {
      id: asset.id,
      file_path: asset.filePath,
      kind: asset.kind,
      audio_streams: asset.audioStreams.length,
      audio_track_roles: asset.audioStreams.map((s) => s.role),
    });
  }
  return asset;
}

function computeSourceRange(
  clip: VideoClip | AudioClip,
  trimLeftDelta: number,
  trimRightDelta: number,
): { sourceIn: number; sourceOut: number } {
  if (clip.reversed) {
    const sourceIn = clip.sourceIn + trimRightDelta * clip.speed;
    const sourceOut = clip.sourceOut - trimLeftDelta * clip.speed;
    return {
      sourceIn: Math.max(0, sourceIn),
      sourceOut: Math.max(sourceIn, sourceOut),
    };
  }
  const sourceIn = clip.sourceIn + trimLeftDelta * clip.speed;
  const sourceOut = clip.sourceOut - trimRightDelta * clip.speed;
  return {
    sourceIn: Math.max(0, sourceIn),
    sourceOut: Math.max(sourceIn, sourceOut),
  };
}

export async function buildTimelineExportPayload(
  project: ProjectState,
  options: BuildExportPayloadOptions,
): Promise<TimelineExportPayload> {
  const totalDuration = computeProjectDuration(project);
  const rangeStart = Math.max(0, options.inPointSec ?? 0);
  const rangeEnd =
    options.outPointSec !== undefined && options.outPointSec !== null
      ? Math.min(totalDuration, options.outPointSec)
      : totalDuration;

  if (
    options.inPointSec !== undefined &&
    options.inPointSec !== null &&
    options.outPointSec !== undefined &&
    options.outPointSec !== null &&
    rangeEnd <= rangeStart + EPSILON
  ) {
    throw new Error("Invalid export range: outPointSec must be greater than inPointSec.");
  }

  const usedInputs = new Map<string, ExportMediaInput>();
  const exportedClips: ExportTimelineClip[] = [];
  const exportedClipMap = new Map<string, ExportTimelineClip>();
  const tempFilesToCleanup: string[] = [];

  const tracks = Object.values(project.tracks).sort((a, b) => a.zIndex - b.zIndex);

  try {
    for (const track of tracks) {
      const trackAudible = isTrackAudible(project, track);
      if (track.kind === "audio" && !trackAudible) continue;
      if (track.kind === "video" && !track.visible && !trackAudible) continue;
      if (track.kind !== "audio" && track.kind !== "video" && !track.visible) continue;

      for (const clipId of track.clipIds) {
        const clip = project.clips[clipId];
        if (!clip) continue;

        const clipStart = clip.startTime;
        const clipEnd = clip.startTime + clip.duration;
        const overlapStart = Math.max(clipStart, rangeStart);
        const overlapEnd = Math.min(clipEnd, rangeEnd);
        const outDuration = overlapEnd - overlapStart;
        if (outDuration <= EPSILON) continue;

        const outStart = overlapStart - rangeStart;
        const trimLeftDelta = overlapStart - clipStart;
        const trimRightDelta = clipEnd - overlapEnd;
        const keyframes = buildExportKeyframes(clip, trimLeftDelta, trimRightDelta);

        let exported: ExportTimelineClip;

        switch (clip.kind) {
          case "video": {
            const isVideoVisible = track.visible && options.videoFormat !== "none";
            const hasAudibleAudio = trackAudible && !clip.audioDetached && !clip.audio.muted;
            if (!isVideoVisible && !hasAudibleAudio) {
              continue;
            }
            requireExportableAsset(project, clip.assetId, usedInputs);
            const { sourceIn, sourceOut } = computeSourceRange(
              clip,
              trimLeftDelta,
              trimRightDelta,
            );
            if (!isVideoVisible) {
              exported = {
                id: clip.id,
                kind: "audio",
                track_id: track.id,
                z_index: track.zIndex,
                input_id: clip.assetId,
                start_sec: outStart,
                duration_sec: outDuration,
                source_in_sec: sourceIn,
                source_out_sec: sourceOut,
                speed: clip.speed,
                keep_pitch: clip.keepPitch,
                reversed: clip.reversed,
                audio_detached: false,
                audio: mapAudio(
                  clip.audio,
                  false,
                  trimLeftDelta,
                  trimRightDelta,
                  outDuration,
                ),
                keyframes: keyframes.volume_db ? { volume_db: keyframes.volume_db } : {},
              };
            } else {
              exported = {
                id: clip.id,
                kind: "video",
                track_id: track.id,
                z_index: track.zIndex,
                input_id: clip.assetId,
                start_sec: outStart,
                duration_sec: outDuration,
                source_in_sec: sourceIn,
                source_out_sec: sourceOut,
                speed: clip.speed,
                keep_pitch: clip.keepPitch,
                reversed: clip.reversed,
                audio_detached: clip.audioDetached || !trackAudible,
                transform: mapTransform(clip.transform),
                adjustments: mapAdjustments(clip.adjustments),
                audio: mapAudio(
                  clip.audio,
                  !trackAudible,
                  trimLeftDelta,
                  trimRightDelta,
                  outDuration,
                ),
                keyframes,
              };
            }
            break;
          }

          case "audio": {
            requireExportableAsset(project, clip.assetId, usedInputs);
            const { sourceIn, sourceOut } = computeSourceRange(
              clip,
              trimLeftDelta,
              trimRightDelta,
            );
            exported = {
              id: clip.id,
              kind: "audio",
              track_id: track.id,
              z_index: track.zIndex,
              input_id: clip.assetId,
              start_sec: outStart,
              duration_sec: outDuration,
              source_in_sec: sourceIn,
              source_out_sec: sourceOut,
              speed: clip.speed,
              keep_pitch: clip.keepPitch,
              reversed: clip.reversed,
              audio_detached: false,
              audio_stream_index: clip.audioStreamIndex,
              audio: mapAudio(
                clip.audio,
                !trackAudible,
                trimLeftDelta,
                trimRightDelta,
                outDuration,
              ),
              keyframes,
            };
            break;
          }

          case "image": {
            if (!track.visible || options.videoFormat === "none") {
              continue;
            }
            requireExportableAsset(project, clip.assetId, usedInputs);
            exported = {
              id: clip.id,
              kind: "image",
              track_id: track.id,
              z_index: track.zIndex,
              input_id: clip.assetId,
              start_sec: outStart,
              duration_sec: outDuration,
              source_in_sec: 0,
              source_out_sec: outDuration,
              speed: 1,
              keep_pitch: true,
              reversed: false,
              audio_detached: true,
              transform: mapTransform(clip.transform),
              adjustments: mapAdjustments(clip.adjustments),
              keyframes,
            };
            break;
          }

          case "freeze": {
            if (!track.visible || options.videoFormat === "none") {
              continue;
            }
            requireExportableAsset(project, clip.assetId, usedInputs);
            exported = {
              id: clip.id,
              kind: "freeze",
              track_id: track.id,
              z_index: track.zIndex,
              input_id: clip.assetId,
              start_sec: outStart,
              duration_sec: outDuration,
              source_in_sec: clip.freezeSourceTime,
              source_out_sec: clip.freezeSourceTime,
              speed: 1,
              keep_pitch: true,
              reversed: false,
              audio_detached: true,
              transform: mapTransform(clip.transform),
              adjustments: mapAdjustments(clip.adjustments),
              keyframes,
            };
            break;
          }

          case "text": {
            if (options.videoFormat === "none") {
              continue;
            }
            if (!options.rasterizeTextClip) {
              throw new Error(
                `Text clip "${clip.id}" requires a rasterizeTextClip callback for export.`,
              );
            }
            const renderFn = options.renderTextPngBytes ?? renderTextClipToPngBytes;
            const pngBytes = await renderFn(
              clip,
              project.canvas.width,
              project.canvas.height,
            );
            const rasterPath = await options.rasterizeTextClip(pngBytes, clip.id);
            tempFilesToCleanup.push(rasterPath);

            const rawInDur =
              trimLeftDelta > EPSILON
                ? Math.max(0, clip.style.inDurationSec - trimLeftDelta)
                : clip.style.inDurationSec;
            const rawOutDur =
              trimRightDelta > EPSILON
                ? Math.max(0, clip.style.outDurationSec - trimRightDelta)
                : clip.style.outDurationSec;
            const inDurationSec = Math.min(outDuration, Math.max(0, rawInDur));
            const outDurationSec = Math.min(outDuration, Math.max(0, rawOutDur));
            const inAnimation: TextAnimationPreset =
              trimLeftDelta > EPSILON && inDurationSec <= EPSILON
                ? "none"
                : clip.style.inAnimation;
            const outAnimation: TextAnimationPreset =
              trimRightDelta > EPSILON && outDurationSec <= EPSILON
                ? "none"
                : clip.style.outAnimation;

            exported = {
              id: clip.id,
              kind: "text",
              track_id: track.id,
              z_index: track.zIndex,
              raster_png_path: rasterPath,
              start_sec: outStart,
              duration_sec: outDuration,
              source_in_sec: 0,
              source_out_sec: outDuration,
              speed: 1,
              keep_pitch: true,
              reversed: false,
              audio_detached: true,
              transform: mapTransform(clip.transform),
              text_anim: {
                in_animation: inAnimation,
                in_duration_sec: inDurationSec,
                out_animation: outAnimation,
                out_duration_sec: outDurationSec,
              },
              keyframes,
            };
            break;
          }

          case "adjustment": {
            if (options.videoFormat === "none") {
              continue;
            }
            exported = {
              id: clip.id,
              kind: "adjustment",
              track_id: track.id,
              z_index: track.zIndex,
              start_sec: outStart,
              duration_sec: outDuration,
              source_in_sec: 0,
              source_out_sec: outDuration,
              speed: 1,
              keep_pitch: true,
              reversed: false,
              audio_detached: true,
              adjustments: mapAdjustments(clip.adjustments),
              keyframes,
            };
            break;
          }
        }

        exportedClips.push(exported);
        exportedClipMap.set(exported.id, exported);
      }
    }
  } catch (err) {
    if (tempFilesToCleanup.length > 0 && options.cleanupTempFiles) {
      try {
        await options.cleanupTempFiles([...tempFilesToCleanup]);
      } catch {
        // Ignore cleanup failure so the original export build error propagates.
      }
    }
    throw err;
  }

  exportedClips.sort((a, b) => a.z_index - b.z_index || a.start_sec - b.start_sec);

  const exportedTransitions: ExportTimelineTransition[] = [];
  for (const t of Object.values(project.transitions)) {
    const left = exportedClipMap.get(t.leftClipId);
    const right = exportedClipMap.get(t.rightClipId);
    const rawLeft = project.clips[t.leftClipId];
    const rawRight = project.clips[t.rightClipId];
    if (!left || !right || !rawLeft || !rawRight) continue;
    const clampedDur = clampTransitionDuration(
      t.durationSec,
      { ...rawLeft, duration: left.duration_sec },
      { ...rawRight, duration: right.duration_sec },
    );
    if (clampedDur <= 0.001) continue;

    exportedTransitions.push({
      track_id: t.trackId,
      left_clip_id: t.leftClipId,
      right_clip_id: t.rightClipId,
      transition_type: t.type,
      duration_sec: clampedDur,
    });
  }

  return {
    project_name: project.name,
    output_dir_hint: options.outputDirHint,
    preset: options.preset,
    video_format: options.videoFormat,
    audio_format: options.audioFormat,
    // Clips are already trimmed and rebased to [0, rangeEnd - rangeStart], so omit
    // in_point_sec / out_point_sec to prevent studio_export.rs from trimming a second time.
    in_point_sec: undefined,
    out_point_sec: undefined,
    canvas: {
      width: project.canvas.width,
      height: project.canvas.height,
      fps: project.canvas.fps,
      aspect_ratio: project.canvas.aspectRatio,
      background_mode: project.canvas.backgroundMode,
      background_color: project.canvas.backgroundColor,
    },
    inputs: Array.from(usedInputs.values()),
    clips: exportedClips,
    transitions: exportedTransitions,
    temp_files_to_cleanup: tempFilesToCleanup,
  };
}
