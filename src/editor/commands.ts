import {
  clampTransitionDuration,
  computeEdgeTrim,
  computeSlipEdit,
  computeSplitClip,
  resolveAspectDimensions,
  snapToFrame,
} from "./math";
import {
  DEFAULT_CLIP_ADJUSTMENTS,
  DEFAULT_CLIP_AUDIO_SETTINGS,
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_TEXT_STYLE,
  type AdjustmentClip,
  type AnimatableProperty,
  type AudioClip,
  type CanvasSettings,
  type Clip,
  type ClipAdjustments,
  type ClipAudioSettings,
  type ClipTransform,
  type FreezeClip,
  type ImageClip,
  type KeyframeMap,
  type Marker,
  type MediaAsset,
  type ProjectState,
  type Seconds,
  type StudioTransitionType,
  type TextClip,
  type TextStyle,
  type Track,
  type TrackKind,
  type Transition,
  type VideoClip,
} from "./types";

let nextUidCounter = 1;
function makeId(prefix: string): string {
  nextUidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${nextUidCounter}`;
}

function cloneTransform(t: ClipTransform = DEFAULT_CLIP_TRANSFORM): ClipTransform {
  return {
    ...t,
    crop: { ...t.crop },
  };
}

function cloneAdjustments(a: ClipAdjustments = DEFAULT_CLIP_ADJUSTMENTS): ClipAdjustments {
  return { ...a };
}

function cloneAudio(a: ClipAudioSettings = DEFAULT_CLIP_AUDIO_SETTINGS): ClipAudioSettings {
  return {
    ...a,
    trackVolumesPct: { ...a.trackVolumesPct },
    trackMutes: { ...a.trackMutes },
  };
}

function cloneTextStyle(s: TextStyle = DEFAULT_TEXT_STYLE): TextStyle {
  return { ...s };
}

function cloneKeyframes(kf: KeyframeMap): KeyframeMap {
  const out: KeyframeMap = {};
  for (const prop of Object.keys(kf) as AnimatableProperty[]) {
    const arr = kf[prop];
    if (arr && arr.length > 0) {
      out[prop] = arr.map((item) => ({ ...item }));
    }
  }
  return out;
}

function sortTrackClipIds(
  clipIds: readonly string[],
  clips: Record<string, Clip>,
): string[] {
  return [...clipIds].sort((a, b) => {
    const ca = clips[a];
    const cb = clips[b];
    if (!ca || !cb) return 0;
    if (Math.abs(ca.startTime - cb.startTime) > 1e-6) {
      return ca.startTime - cb.startTime;
    }
    return ca.id.localeCompare(cb.id);
  });
}

function sortTrackOrder(tracks: Record<string, Track>): string[] {
  return Object.values(tracks)
    .sort((a, b) => {
      if (b.zIndex !== a.zIndex) return b.zIndex - a.zIndex;
      return a.id.localeCompare(b.id);
    })
    .map((t) => t.id);
}

function getMainTrackFromTracks(tracks: Record<string, Track>): Track | undefined {
  return (
    tracks["V1"] ??
    Object.values(tracks).find((t) => t.role === "main")
  );
}

function getMainTrack(project: ProjectState): Track | undefined {
  return getMainTrackFromTracks(project.tracks);
}

function isTrackCompatibleWithClip(track: Track, kind: Clip["kind"]): boolean {
  switch (kind) {
    case "video":
    case "image":
    case "freeze":
      return track.kind === "video";
    case "audio":
      return track.kind === "audio";
    case "text":
      return track.kind === "text";
    case "adjustment":
      return track.kind === "adjustment";
  }
}

function hasOverlapOnTrack(
  track: Track,
  clips: Record<string, Clip>,
  start: Seconds,
  duration: Seconds,
  excludeIds: ReadonlySet<string> = new Set(),
): boolean {
  const end = start + duration;
  const eps = 1e-5;
  for (const cid of track.clipIds) {
    if (excludeIds.has(cid)) continue;
    const other = clips[cid];
    if (!other) continue;
    const otherEnd = other.startTime + other.duration;
    if (start < otherEnd - eps && end > other.startTime + eps) {
      return true;
    }
  }
  return false;
}

function getTrackEnd(track: Track, clips: Record<string, Clip>): Seconds {
  let maxEnd = 0;
  for (const cid of track.clipIds) {
    const c = clips[cid];
    if (c) {
      const end = c.startTime + c.duration;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return maxEnd;
}

function nextTrackDescriptor(
  tracks: Record<string, Track>,
  kind: TrackKind,
  forceRole?: Track["role"],
): Track {
  const existing = Object.values(tracks).filter((t) => t.kind === kind);
  if (kind === "video") {
    const hasMain = existing.some((t) => t.role === "main");
    if (!hasMain && forceRole === "main") {
      return {
        id: "V1",
        kind: "video",
        role: "main",
        name: "V1 Main",
        zIndex: 0,
        visible: true,
        muted: false,
        solo: false,
        locked: false,
        clipIds: [],
      };
    }
    let idx = 2;
    while (tracks[`V${idx}`]) idx += 1;
    const maxVideoZ = existing.reduce((m, t) => Math.max(m, t.zIndex), 0);
    return {
      id: `V${idx}`,
      kind: "video",
      role: "overlay",
      name: `V${idx}`,
      zIndex: maxVideoZ + 1,
      visible: true,
      muted: false,
      solo: false,
      locked: false,
      clipIds: [],
    };
  }
  if (kind === "audio") {
    let idx = 1;
    while (tracks[`A${idx}`]) idx += 1;
    const minAudioZ = existing.reduce((m, t) => Math.min(m, t.zIndex), 0);
    return {
      id: `A${idx}`,
      kind: "audio",
      role: "audio",
      name: `A${idx}`,
      zIndex: minAudioZ - 1,
      visible: true,
      muted: false,
      solo: false,
      locked: false,
      clipIds: [],
    };
  }
  if (kind === "text") {
    let idx = 1;
    while (tracks[`T${idx}`]) idx += 1;
    const maxTextZ = existing.reduce((m, t) => Math.max(m, t.zIndex), 19);
    return {
      id: `T${idx}`,
      kind: "text",
      role: "text",
      name: `Text ${idx}`,
      zIndex: maxTextZ + 1,
      visible: true,
      muted: false,
      solo: false,
      locked: false,
      clipIds: [],
    };
  }
  let idx = 1;
  while (tracks[`ADJ${idx}`]) idx += 1;
  const maxAdjZ = existing.reduce((m, t) => Math.max(m, t.zIndex), 29);
  return {
    id: `ADJ${idx}`,
    kind: "adjustment",
    role: "adjustment",
    name: `Adjustment ${idx}`,
    zIndex: maxAdjZ + 1,
    visible: true,
    muted: false,
    solo: false,
    locked: false,
    clipIds: [],
  };
}

function pruneAndClampTransitions(project: ProjectState): ProjectState {
  const nextTransitions: Record<string, Transition> = {};
  let changed = false;

  for (const [tid, tr] of Object.entries(project.transitions)) {
    const left = project.clips[tr.leftClipId];
    const right = project.clips[tr.rightClipId];
    const track = project.tracks[tr.trackId];

    if (
      !left ||
      !right ||
      !track ||
      left.trackId !== tr.trackId ||
      right.trackId !== tr.trackId
    ) {
      changed = true;
      continue;
    }

    const leftIdx = track.clipIds.indexOf(left.id);
    const rightIdx = track.clipIds.indexOf(right.id);
    const gap = Math.abs(left.startTime + left.duration - right.startTime);

    if (leftIdx < 0 || rightIdx !== leftIdx + 1 || gap > 0.05) {
      changed = true;
      continue;
    }

    const clampedDur = clampTransitionDuration(tr.durationSec, left, right);
    if (clampedDur <= 0) {
      changed = true;
      continue;
    }
    if (Math.abs(clampedDur - tr.durationSec) > 1e-6) {
      changed = true;
      nextTransitions[tid] = { ...tr, durationSec: clampedDur };
    } else {
      nextTransitions[tid] = tr;
    }
  }

  if (!changed) return project;
  return { ...project, transitions: nextTransitions };
}

function resolveNonOverlappingStart(
  track: Track,
  clips: Record<string, Clip>,
  desiredStart: Seconds,
  duration: Seconds,
  excludeIds: ReadonlySet<string>,
  fps: number,
): Seconds {
  const clampedStart = snapToFrame(Math.max(0, desiredStart), fps);
  if (!hasOverlapOnTrack(track, clips, clampedStart, duration, excludeIds)) {
    return clampedStart;
  }

  const stationary = track.clipIds
    .filter((id) => !excludeIds.has(id))
    .map((id) => clips[id])
    .filter((c): c is Clip => Boolean(c))
    .sort((a, b) => a.startTime - b.startTime);

  const candidates: Seconds[] = [];
  if (stationary.length === 0 || stationary[0].startTime >= duration - 1e-5) {
    const beforeFirst = Math.max(0, (stationary[0]?.startTime ?? 0) - duration);
    if (!hasOverlapOnTrack(track, clips, beforeFirst, duration, excludeIds)) {
      candidates.push(beforeFirst);
    }
  }

  for (let i = 0; i < stationary.length; i++) {
    const curr = stationary[i];
    const currEnd = curr.startTime + curr.duration;
    const nextStart = i + 1 < stationary.length ? stationary[i + 1].startTime : Infinity;

    if (nextStart - currEnd >= duration - 1e-5) {
      candidates.push(currEnd);
    }

    const beforeCurr = curr.startTime - duration;
    if (beforeCurr >= -1e-5) {
      const clampedBefore = Math.max(0, beforeCurr);
      if (!hasOverlapOnTrack(track, clips, clampedBefore, duration, excludeIds)) {
        candidates.push(clampedBefore);
      }
    }
  }

  if (candidates.length === 0) return clampedStart;

  let best = candidates[0];
  let bestDist = Math.abs(best - clampedStart);
  for (const cand of candidates) {
    const d = Math.abs(cand - clampedStart);
    if (d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return snapToFrame(Math.max(0, best), fps);
}

export interface CreateInitialProjectOptions {
  id?: string;
  name?: string;
  sourceClipId?: string;
  sourceFilePath?: string;
  canvas?: Partial<CanvasSettings>;
}

export function createInitialProject(
  options: CreateInitialProjectOptions = {},
): ProjectState {
  const v1: Track = {
    id: "V1",
    kind: "video",
    role: "main",
    name: "V1 Main",
    zIndex: 0,
    visible: true,
    muted: false,
    solo: false,
    locked: false,
    clipIds: [],
  };

  const a1: Track = {
    id: "A1",
    kind: "audio",
    role: "audio",
    name: "A1",
    zIndex: -1,
    visible: true,
    muted: false,
    solo: false,
    locked: false,
    clipIds: [],
  };

  const tracks: Record<string, Track> = { V1: v1, A1: a1 };

  return {
    id: options.id ?? makeId("proj"),
    version: 1,
    name: options.name ?? "Untitled Project",
    sourceClipId: options.sourceClipId,
    sourceFilePath: options.sourceFilePath,
    canvas: {
      aspectRatio: "original",
      width: 1920,
      height: 1080,
      fps: 60,
      backgroundMode: "black",
      backgroundColor: "#000000",
      ...options.canvas,
    },
    assets: {},
    tracks,
    trackOrder: sortTrackOrder(tracks),
    clips: {},
    transitions: {},
    markers: [],
  };
}

export function addMediaAsset(
  project: ProjectState,
  asset: MediaAsset,
): ProjectState {
  return {
    ...project,
    assets: {
      ...project.assets,
      [asset.id]: asset,
    },
  };
}

export interface AddClipFromAssetOptions {
  trackId?: string;
  startTime?: Seconds;
  sourceIn?: Seconds;
  sourceOut?: Seconds;
  duration?: Seconds;
  audioStreamIndex?: number;
  audioRole?: string;
  magnet?: boolean;
  audioSettings?: Partial<ClipAudioSettings>;
}

export function addClipFromAsset(
  project: ProjectState,
  assetId: string,
  options: AddClipFromAssetOptions = {},
): ProjectState {
  const asset = project.assets[assetId];
  if (!asset) return project;

  const fps = project.canvas.fps;
  const minDur = 1 / fps;
  const nextTracks = { ...project.tracks };
  const nextClips = { ...project.clips };

  let targetTrack: Track | undefined = options.trackId
    ? nextTracks[options.trackId]
    : undefined;

  if (asset.kind === "audio") {
    if (!targetTrack || targetTrack.kind !== "audio") {
      targetTrack = nextTracks["A1"] ?? Object.values(nextTracks).find((t) => t.kind === "audio");
      if (!targetTrack) {
        targetTrack = nextTrackDescriptor(nextTracks, "audio");
        nextTracks[targetTrack.id] = targetTrack;
      }
    }
    if (targetTrack.locked) return project;

    const safeAssetDur = Math.max(
      minDur,
      Number.isFinite(asset.durationSec) ? asset.durationSec : minDur,
    );
    const sIn = Math.max(0, Math.min(safeAssetDur - minDur, options.sourceIn ?? 0));
    const sOut = Math.min(
      safeAssetDur,
      Math.max(sIn + minDur, options.sourceOut ?? safeAssetDur),
    );
    const dur = snapToFrame(Math.max(minDur, sOut - sIn), fps);

    let startTime =
      options.startTime !== undefined
        ? snapToFrame(Math.max(0, options.startTime), fps)
        : snapToFrame(getTrackEnd(targetTrack, nextClips), fps);

    if (hasOverlapOnTrack(targetTrack, nextClips, startTime, dur)) {
      if (!options.trackId) {
        const freeTrack = Object.values(nextTracks).find(
          (t) =>
            t.kind === "audio" &&
            !t.locked &&
            !hasOverlapOnTrack(t, nextClips, startTime, dur),
        );
        if (freeTrack) {
          targetTrack = freeTrack;
        } else {
          targetTrack = nextTrackDescriptor(nextTracks, "audio");
          nextTracks[targetTrack.id] = targetTrack;
        }
      } else {
        startTime = resolveNonOverlappingStart(
          targetTrack,
          nextClips,
          startTime,
          dur,
          new Set(),
          fps,
        );
      }
    }

    const stream = asset.audioStreams[options.audioStreamIndex ?? 0];
    const clipId = makeId("clip");
    const audioClip: AudioClip = {
      id: clipId,
      kind: "audio",
      trackId: targetTrack.id,
      assetId: asset.id,
      audioStreamIndex: options.audioStreamIndex ?? stream?.index ?? 0,
      audioRole: options.audioRole ?? stream?.role ?? "game",
      startTime,
      duration: dur,
      sourceIn: sIn,
      sourceOut: sOut,
      speed: 1,
      keepPitch: true,
      reversed: false,
      audio: { ...cloneAudio(), ...options.audioSettings },
      keyframes: {},
    };

    nextClips[clipId] = audioClip;
    nextTracks[targetTrack.id] = {
      ...targetTrack,
      clipIds: sortTrackClipIds([...targetTrack.clipIds, clipId], nextClips),
    };

    return {
      ...project,
      tracks: nextTracks,
      trackOrder: sortTrackOrder(nextTracks),
      clips: nextClips,
    };
  }

  if (asset.kind === "image") {
    if (!targetTrack || targetTrack.kind !== "video") {
      if (options.startTime !== undefined) {
        targetTrack =
          Object.values(nextTracks).find(
            (t) => t.kind === "video" && t.role === "overlay",
          ) ?? undefined;
        if (!targetTrack) {
          targetTrack = nextTrackDescriptor(nextTracks, "video");
          nextTracks[targetTrack.id] = targetTrack;
        }
      } else {
        targetTrack = getMainTrackFromTracks(nextTracks);
        if (!targetTrack) {
          targetTrack = nextTrackDescriptor(nextTracks, "video", "main");
          nextTracks[targetTrack.id] = targetTrack;
        }
      }
    }
    if (targetTrack.locked) return project;

    const dur = snapToFrame(
      Math.max(minDur, options.duration ?? (asset.durationSec || 5)),
      fps,
    );
    let startTime =
      options.startTime !== undefined
        ? snapToFrame(Math.max(0, options.startTime), fps)
        : snapToFrame(getTrackEnd(targetTrack, nextClips), fps);

    if (targetTrack.role !== "main" && hasOverlapOnTrack(targetTrack, nextClips, startTime, dur)) {
      if (!options.trackId) {
        const freeOverlay = Object.values(nextTracks).find(
          (t) =>
            t.kind === "video" &&
            t.role === "overlay" &&
            !t.locked &&
            !hasOverlapOnTrack(t, nextClips, startTime, dur),
        );
        if (freeOverlay) {
          targetTrack = freeOverlay;
        } else {
          targetTrack = nextTrackDescriptor(nextTracks, "video");
          nextTracks[targetTrack.id] = targetTrack;
        }
      } else {
        startTime = resolveNonOverlappingStart(
          targetTrack,
          nextClips,
          startTime,
          dur,
          new Set(),
          fps,
        );
      }
    }

    const clipId = makeId("clip");
    const imageClip: ImageClip = {
      id: clipId,
      kind: "image",
      trackId: targetTrack.id,
      assetId: asset.id,
      startTime,
      duration: dur,
      transform: cloneTransform(),
      adjustments: cloneAdjustments(),
      keyframes: {},
    };

    nextClips[clipId] = imageClip;
    nextTracks[targetTrack.id] = {
      ...targetTrack,
      clipIds: sortTrackClipIds([...targetTrack.clipIds, clipId], nextClips),
    };

    let nextState: ProjectState = {
      ...project,
      tracks: nextTracks,
      trackOrder: sortTrackOrder(nextTracks),
      clips: nextClips,
    };

    if (targetTrack.role === "main" && (options.magnet ?? true)) {
      nextState = applyMainTrackMagnet(nextState);
    }
    return nextState;
  }

  // Video asset
  if (!targetTrack || targetTrack.kind !== "video") {
    targetTrack = getMainTrackFromTracks(nextTracks);
    if (!targetTrack) {
      targetTrack = nextTrackDescriptor(nextTracks, "video", "main");
      nextTracks[targetTrack.id] = targetTrack;
    }
  }
  if (targetTrack.locked) return project;

  const safeAssetDur = Math.max(
    minDur,
    Number.isFinite(asset.durationSec) ? asset.durationSec : minDur,
  );
  const sIn = Math.max(0, Math.min(safeAssetDur - minDur, options.sourceIn ?? 0));
  const sOut = Math.min(
    safeAssetDur,
    Math.max(sIn + minDur, options.sourceOut ?? safeAssetDur),
  );
  const dur = snapToFrame(Math.max(minDur, sOut - sIn), fps);

  let startTime =
    options.startTime !== undefined
      ? snapToFrame(Math.max(0, options.startTime), fps)
      : snapToFrame(getTrackEnd(targetTrack, nextClips), fps);

  if (targetTrack.role !== "main" && hasOverlapOnTrack(targetTrack, nextClips, startTime, dur)) {
    if (!options.trackId) {
      const freeOverlay = Object.values(nextTracks).find(
        (t) =>
          t.kind === "video" &&
          t.role === "overlay" &&
          !t.locked &&
          !hasOverlapOnTrack(t, nextClips, startTime, dur),
      );
      if (freeOverlay) {
        targetTrack = freeOverlay;
      } else {
        targetTrack = nextTrackDescriptor(nextTracks, "video");
        nextTracks[targetTrack.id] = targetTrack;
      }
    } else {
      startTime = resolveNonOverlappingStart(
        targetTrack,
        nextClips,
        startTime,
        dur,
        new Set(),
        fps,
      );
    }
  } else if (
    targetTrack.role === "main" &&
    options.startTime !== undefined &&
    hasOverlapOnTrack(targetTrack, nextClips, startTime, dur)
  ) {
    // Shift colliding and subsequent V1 clips right to make space for insert
    const shiftedLinkedIds = new Set<string>();
    for (const cid of targetTrack.clipIds) {
      const existing = nextClips[cid];
      if (existing && existing.startTime + existing.duration > startTime + 1e-5) {
        nextClips[cid] = {
          ...existing,
          startTime: snapToFrame(existing.startTime + dur, fps),
        };
        for (const lid of findLinkedClipIds(project.clips, cid)) {
          if (shiftedLinkedIds.has(lid)) continue;
          const linked = nextClips[lid];
          if (!linked || linked.trackId === targetTrack.id) continue;
          const lTrack = nextTracks[linked.trackId];
          if (lTrack?.locked) continue;
          nextClips[lid] = {
            ...linked,
            startTime: snapToFrame(linked.startTime + dur, fps),
          };
          shiftedLinkedIds.add(lid);
        }
      }
    }
    if (shiftedLinkedIds.size > 0) {
      for (const tid of Object.keys(nextTracks)) {
        const t = nextTracks[tid];
        nextTracks[tid] = {
          ...t,
          clipIds: sortTrackClipIds(t.clipIds, nextClips),
        };
      }
    }
  }

  const audio = cloneAudio();
  if (options.audioSettings) {
    Object.assign(audio, options.audioSettings);
  }

  const clipId = makeId("clip");
  const videoClip: VideoClip = {
    id: clipId,
    kind: "video",
    trackId: targetTrack.id,
    assetId: asset.id,
    startTime,
    duration: dur,
    sourceIn: sIn,
    sourceOut: sOut,
    speed: 1,
    keepPitch: true,
    reversed: false,
    audioDetached: false,
    transform: cloneTransform(),
    adjustments: cloneAdjustments(),
    audio,
    keyframes: {},
  };

  nextClips[clipId] = videoClip;
  nextTracks[targetTrack.id] = {
    ...targetTrack,
    clipIds: sortTrackClipIds([...targetTrack.clipIds, clipId], nextClips),
  };

  let nextState: ProjectState = {
    ...project,
    tracks: nextTracks,
    trackOrder: sortTrackOrder(nextTracks),
    clips: nextClips,
  };

  if (targetTrack.role === "main" && (options.magnet ?? true)) {
    nextState = applyMainTrackMagnet(nextState);
  }

  return nextState;
}

export interface AddTextClipPreset {
  trackId?: string;
  duration?: Seconds;
  style?: Partial<TextStyle>;
  transform?: Partial<ClipTransform>;
}

export function addTextClip(
  project: ProjectState,
  startTime: Seconds,
  preset: AddTextClipPreset = {},
): ProjectState {
  const fps = project.canvas.fps;
  const dur = snapToFrame(Math.max(1 / fps, preset.duration ?? 3.0), fps);
  const start = snapToFrame(Math.max(0, startTime), fps);
  const nextTracks = { ...project.tracks };
  const nextClips = { ...project.clips };

  let targetTrack: Track | undefined = preset.trackId
    ? nextTracks[preset.trackId]
    : undefined;

  if (!targetTrack || targetTrack.kind !== "text") {
    targetTrack = Object.values(nextTracks).find(
      (t) =>
        t.kind === "text" &&
        !t.locked &&
        !hasOverlapOnTrack(t, nextClips, start, dur),
    );
    if (!targetTrack) {
      targetTrack = nextTrackDescriptor(nextTracks, "text");
      nextTracks[targetTrack.id] = targetTrack;
    }
  }
  if (targetTrack.locked) return project;

  const finalStart = hasOverlapOnTrack(targetTrack, nextClips, start, dur)
    ? resolveNonOverlappingStart(targetTrack, nextClips, start, dur, new Set(), fps)
    : start;

  const clipId = makeId("text");
  const clip: TextClip = {
    id: clipId,
    kind: "text",
    trackId: targetTrack.id,
    startTime: finalStart,
    duration: dur,
    style: { ...cloneTextStyle(), ...preset.style },
    transform: { ...cloneTransform(), ...preset.transform },
    keyframes: {},
  };

  nextClips[clipId] = clip;
  nextTracks[targetTrack.id] = {
    ...targetTrack,
    clipIds: sortTrackClipIds([...targetTrack.clipIds, clipId], nextClips),
  };

  return {
    ...project,
    tracks: nextTracks,
    trackOrder: sortTrackOrder(nextTracks),
    clips: nextClips,
  };
}

export interface AddAdjustmentClipPreset {
  trackId?: string;
  duration?: Seconds;
  label?: string;
  adjustments?: Partial<ClipAdjustments>;
}

export function addAdjustmentClip(
  project: ProjectState,
  startTime: Seconds,
  preset: AddAdjustmentClipPreset = {},
): ProjectState {
  const fps = project.canvas.fps;
  const dur = snapToFrame(Math.max(1 / fps, preset.duration ?? 5.0), fps);
  const start = snapToFrame(Math.max(0, startTime), fps);
  const nextTracks = { ...project.tracks };
  const nextClips = { ...project.clips };

  let targetTrack: Track | undefined = preset.trackId
    ? nextTracks[preset.trackId]
    : undefined;

  if (!targetTrack || targetTrack.kind !== "adjustment") {
    targetTrack = Object.values(nextTracks).find(
      (t) =>
        t.kind === "adjustment" &&
        !t.locked &&
        !hasOverlapOnTrack(t, nextClips, start, dur),
    );
    if (!targetTrack) {
      targetTrack = nextTrackDescriptor(nextTracks, "adjustment");
      nextTracks[targetTrack.id] = targetTrack;
    }
  }
  if (targetTrack.locked) return project;

  const finalStart = hasOverlapOnTrack(targetTrack, nextClips, start, dur)
    ? resolveNonOverlappingStart(targetTrack, nextClips, start, dur, new Set(), fps)
    : start;

  const clipId = makeId("adj");
  const clip: AdjustmentClip = {
    id: clipId,
    kind: "adjustment",
    trackId: targetTrack.id,
    startTime: finalStart,
    duration: dur,
    label: preset.label ?? "Adjustment Layer",
    adjustments: { ...cloneAdjustments(), ...preset.adjustments },
    keyframes: {},
  };

  nextClips[clipId] = clip;
  nextTracks[targetTrack.id] = {
    ...targetTrack,
    clipIds: sortTrackClipIds([...targetTrack.clipIds, clipId], nextClips),
  };

  return {
    ...project,
    tracks: nextTracks,
    trackOrder: sortTrackOrder(nextTracks),
    clips: nextClips,
  };
}

export function applyMainTrackMagnet(
  project: ProjectState,
  options: { linkage?: boolean } = {},
): ProjectState {
  const mainTrack = getMainTrack(project);
  if (!mainTrack || mainTrack.locked) return project;

  const fps = project.canvas.fps;
  const sortedIds = sortTrackClipIds(mainTrack.clipIds, project.clips);
  const nextClips = { ...project.clips };
  let cursor = 0;
  let movedAny = false;

  const shiftedLinkedIds = new Set<string>();
  for (const cid of sortedIds) {
    const clip = nextClips[cid];
    if (!clip) continue;
    const snappedCursor = snapToFrame(cursor, fps);
    const delta = snappedCursor - clip.startTime;
    if (Math.abs(delta) > 1e-6) {
      movedAny = true;
      nextClips[cid] = { ...clip, startTime: snappedCursor };

      if (options.linkage) {
        const linkedTargets = findLinkedClipIds(project.clips, cid);
        for (const lid of linkedTargets) {
          if (lid === cid || shiftedLinkedIds.has(lid)) continue;
          const linked = nextClips[lid];
          if (!linked || linked.trackId === mainTrack.id) continue;
          const lTrack = project.tracks[linked.trackId];
          if (lTrack?.locked) continue;
          nextClips[lid] = {
            ...linked,
            startTime: Math.max(0, snapToFrame(linked.startTime + delta, fps)),
          };
          shiftedLinkedIds.add(lid);
        }
      }
    }
    cursor = snappedCursor + clip.duration;
  }

  if (!movedAny) {
    if (sortedIds.every((id, i) => id === mainTrack.clipIds[i])) {
      return project;
    }
  }

  const nextTracks: Record<string, Track> = { ...project.tracks };
  for (const tid of Object.keys(nextTracks)) {
    const t = nextTracks[tid];
    nextTracks[tid] = {
      ...t,
      clipIds: sortTrackClipIds(t.clipIds, nextClips),
    };
  }

  return pruneAndClampTransitions({
    ...project,
    tracks: nextTracks,
    clips: nextClips,
  });
}

export function enforceNonOverlap(
  track: Track,
  project: ProjectState,
): ProjectState {
  const fps = project.canvas.fps;
  const sortedIds = sortTrackClipIds(track.clipIds, project.clips);
  const nextClips = { ...project.clips };
  let cursor = 0;
  let changed = false;

  for (const cid of sortedIds) {
    const clip = nextClips[cid];
    if (!clip) continue;
    const safeStart = snapToFrame(Math.max(0, clip.startTime), fps);
    if (safeStart < cursor - 1e-6) {
      const pushed = snapToFrame(cursor, fps);
      nextClips[cid] = { ...clip, startTime: pushed };
      cursor = pushed + clip.duration;
      changed = true;
    } else {
      cursor = safeStart + clip.duration;
    }
  }

  if (!changed) return project;

  return pruneAndClampTransitions({
    ...project,
    tracks: {
      ...project.tracks,
      [track.id]: {
        ...track,
        clipIds: sortTrackClipIds(track.clipIds, nextClips),
      },
    },
    clips: nextClips,
  });
}

function findLinkedClipIds(
  clips: Record<string, Clip>,
  clipId: string,
): string[] {
  const source = clips[clipId];
  if (!source) return [];

  const visited = new Set<string>([clipId]);
  const queue: string[] = [clipId];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const current = clips[currentId];
    if (!current) continue;

    if (current.linkedClipId && clips[current.linkedClipId] && !visited.has(current.linkedClipId)) {
      visited.add(current.linkedClipId);
      queue.push(current.linkedClipId);
    }
    for (const c of Object.values(clips)) {
      if (c.linkedClipId === currentId && !visited.has(c.id)) {
        visited.add(c.id);
        queue.push(c.id);
      }
    }
  }

  visited.delete(clipId);
  return Array.from(visited);
}

function expandSelectionWithGroupsAndLinks(
  project: ProjectState,
  clipIds: readonly string[],
  includeLinks: boolean,
): Set<string> {
  const queue = [...clipIds];
  const expanded = new Set<string>();

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (expanded.has(id)) continue;
    const clip = project.clips[id];
    if (!clip) continue;
    expanded.add(id);

    if (clip.groupId) {
      for (const other of Object.values(project.clips)) {
        if (other.groupId === clip.groupId && !expanded.has(other.id)) {
          queue.push(other.id);
        }
      }
    }

    if (includeLinks) {
      for (const linkedId of findLinkedClipIds(project.clips, id)) {
        if (!expanded.has(linkedId)) {
          queue.push(linkedId);
        }
      }
    }
  }

  return expanded;
}

export interface MoveClipsOptions {
  magnet: boolean;
  linkage: boolean;
  preventOverlap: boolean;
}

export function moveClips(
  project: ProjectState,
  clipIds: readonly string[],
  deltaSec: Seconds,
  targetTrackId?: string,
  options: MoveClipsOptions = { magnet: true, linkage: true, preventOverlap: true },
): ProjectState {
  if (clipIds.length === 0) return project;
  const fps = project.canvas.fps;

  const expandedIds = expandSelectionWithGroupsAndLinks(
    project,
    clipIds,
    options.linkage,
  );

  // Filter out clips on locked tracks
  const movableIds = new Set<string>();
  for (const id of expandedIds) {
    const clip = project.clips[id];
    if (!clip) continue;
    const tr = project.tracks[clip.trackId];
    if (tr && !tr.locked) {
      movableIds.add(id);
    }
  }
  if (movableIds.size === 0) return project;

  let minStart = Infinity;
  for (const id of movableIds) {
    const c = project.clips[id];
    if (c && c.startTime < minStart) minStart = c.startTime;
  }

  const snappedDelta = snapToFrame(Math.max(-minStart, deltaSec), fps);
  const primaryClip = project.clips[clipIds[0]];
  const canSwitchTrack =
    Boolean(targetTrackId) &&
    Boolean(primaryClip) &&
    Boolean(project.tracks[targetTrackId!]) &&
    !project.tracks[targetTrackId!].locked &&
    targetTrackId !== primaryClip?.trackId &&
    isTrackCompatibleWithClip(project.tracks[targetTrackId!], primaryClip!.kind);

  const nextClips: Record<string, Clip> = { ...project.clips };
  const nextTracks: Record<string, Track> = { ...project.tracks };
  const touchedTrackIds = new Set<string>();

  for (const id of movableIds) {
    const clip = nextClips[id];
    if (!clip) continue;
    const newStart = snapToFrame(Math.max(0, clip.startTime + snappedDelta), fps);
    let destTrackId = clip.trackId;

    if (canSwitchTrack && id === primaryClip!.id && targetTrackId) {
      destTrackId = targetTrackId;
    }

    if (destTrackId !== clip.trackId) {
      const oldTrack = nextTracks[clip.trackId];
      const newTrack = nextTracks[destTrackId];
      if (oldTrack && newTrack) {
        nextTracks[clip.trackId] = {
          ...oldTrack,
          clipIds: oldTrack.clipIds.filter((cid) => cid !== id),
        };
        nextTracks[destTrackId] = {
          ...newTrack,
          clipIds: [...newTrack.clipIds, id],
        };
        touchedTrackIds.add(clip.trackId);
        touchedTrackIds.add(destTrackId);
      }
    } else {
      touchedTrackIds.add(clip.trackId);
    }

    nextClips[id] = {
      ...clip,
      trackId: destTrackId,
      startTime: newStart,
    };
  }

  if (options.preventOverlap) {
    for (const tid of touchedTrackIds) {
      const tr = nextTracks[tid];
      if (!tr) continue;
      if (tr.role === "main" && options.magnet) continue;

      const movedOnTrack = sortTrackClipIds(
        tr.clipIds.filter((id) => movableIds.has(id)),
        nextClips,
      );
      const unresolvedIds = new Set(movedOnTrack);
      for (const mid of movedOnTrack) {
        const mc = nextClips[mid];
        if (!mc) continue;
        if (hasOverlapOnTrack(tr, nextClips, mc.startTime, mc.duration, unresolvedIds)) {
          const resolved = resolveNonOverlappingStart(
            tr,
            nextClips,
            mc.startTime,
            mc.duration,
            unresolvedIds,
            fps,
          );
          nextClips[mid] = { ...mc, startTime: resolved };
        }
        unresolvedIds.delete(mid);
      }
    }
  }

  for (const tid of Object.keys(nextTracks)) {
    const tr = nextTracks[tid];
    nextTracks[tid] = {
      ...tr,
      clipIds: sortTrackClipIds(tr.clipIds, nextClips),
    };
  }

  let result: ProjectState = {
    ...project,
    tracks: nextTracks,
    clips: nextClips,
  };

  const mainTrack = getMainTrack(result);
  if (
    options.magnet &&
    mainTrack &&
    touchedTrackIds.has(mainTrack.id)
  ) {
    result = applyMainTrackMagnet(result, { linkage: false });
  }

  return pruneAndClampTransitions(result);
}

function splitSingleClipInternal(
  project: ProjectState,
  clipId: string,
  splitTimeSec: Seconds,
  rightGroupId?: string,
): { project: ProjectState; leftId: string; rightId: string } | null {
  const clip = project.clips[clipId];
  if (!clip) return null;
  const track = project.tracks[clip.trackId];
  if (!track || track.locked) return null;

  const rightId = makeId("clip");
  const split = computeSplitClip(clip, splitTimeSec, project.canvas.fps, rightId);
  if (!split) return null;

  const nextClips = { ...project.clips };
  const leftClip: Clip = { ...split.left };
  const rightClip: Clip = {
    ...split.right,
    groupId: clip.groupId ? (rightGroupId ?? makeId("grp")) : undefined,
  };

  // Keep link on the half overlapping the linked clip, clear on the other if not matched
  if (clip.linkedClipId) {
    const linked = nextClips[clip.linkedClipId];
    if (!linked) {
      leftClip.linkedClipId = undefined;
      rightClip.linkedClipId = undefined;
    } else {
      const leftOverlaps =
        leftClip.startTime < linked.startTime + linked.duration - 1e-5 &&
        leftClip.startTime + leftClip.duration > linked.startTime + 1e-5;
      const rightOverlaps =
        rightClip.startTime < linked.startTime + linked.duration - 1e-5 &&
        rightClip.startTime + rightClip.duration > linked.startTime + 1e-5;
      leftClip.linkedClipId = leftOverlaps ? linked.id : undefined;
      rightClip.linkedClipId = !leftOverlaps && rightOverlaps ? linked.id : undefined;
    }
  }

  nextClips[leftClip.id] = leftClip;
  nextClips[rightClip.id] = rightClip;

  const nextClipIds = sortTrackClipIds([...track.clipIds, rightClip.id], nextClips);
  const nextTracks = {
    ...project.tracks,
    [track.id]: {
      ...track,
      clipIds: nextClipIds,
    },
  };

  // Re-attach outgoing transition from clipId onto rightClip.id
  const nextTransitions = { ...project.transitions };
  for (const [tid, tr] of Object.entries(nextTransitions)) {
    if (tr.leftClipId === clipId) {
      nextTransitions[tid] = { ...tr, leftClipId: rightClip.id };
    }
  }

  return {
    project: pruneAndClampTransitions({
      ...project,
      tracks: nextTracks,
      clips: nextClips,
      transitions: nextTransitions,
    }),
    leftId: leftClip.id,
    rightId: rightClip.id,
  };
}

export function splitClip(
  project: ProjectState,
  clipId: string,
  splitTimeSec: Seconds,
): ProjectState {
  const res = splitSingleClipInternal(project, clipId, splitTimeSec);
  return res ? res.project : project;
}

export function splitAllAtTime(
  project: ProjectState,
  splitTimeSec: Seconds,
): ProjectState {
  const fps = project.canvas.fps;
  const minDur = 1 / fps;
  const splitAt = snapToFrame(splitTimeSec, fps);

  const targetIds = Object.values(project.clips)
    .filter((clip) => {
      const track = project.tracks[clip.trackId];
      if (!track || track.locked) return false;
      return (
        splitAt >= clip.startTime + minDur - 1e-6 &&
        splitAt <= clip.startTime + clip.duration - minDur + 1e-6
      );
    })
    .map((c) => c.id);

  if (targetIds.length === 0) return project;

  const oldLinkPairs: Array<[string, string]> = [];
  for (const id of targetIds) {
    const c = project.clips[id];
    if (c?.linkedClipId && targetIds.includes(c.linkedClipId)) {
      oldLinkPairs.push([id, c.linkedClipId]);
    }
  }

  let next = project;
  const splitMap = new Map<string, { leftId: string; rightId: string }>();
  const rightGroupMap = new Map<string, string>();

  for (const id of targetIds) {
    const originalGroupId = project.clips[id]?.groupId;
    let mappedRightGroupId: string | undefined;
    if (originalGroupId) {
      mappedRightGroupId = rightGroupMap.get(originalGroupId);
      if (!mappedRightGroupId) {
        mappedRightGroupId = makeId("grp");
        rightGroupMap.set(originalGroupId, mappedRightGroupId);
      }
    }
    const res = splitSingleClipInternal(next, id, splitAt, mappedRightGroupId);
    if (res) {
      next = res.project;
      splitMap.set(id, { leftId: res.leftId, rightId: res.rightId });
    }
  }

  if (oldLinkPairs.length > 0) {
    const nextClips = { ...next.clips };
    for (const [aId, bId] of oldLinkPairs) {
      const aSplit = splitMap.get(aId);
      const bSplit = splitMap.get(bId);
      if (aSplit && bSplit) {
        nextClips[aSplit.leftId] = {
          ...nextClips[aSplit.leftId],
          linkedClipId: bSplit.leftId,
        };
        nextClips[aSplit.rightId] = {
          ...nextClips[aSplit.rightId],
          linkedClipId: bSplit.rightId,
        };
      }
    }
    next = { ...next, clips: nextClips };
  }

  return next;
}

export interface TrimEdgeOptions {
  magnet: boolean;
  linkage: boolean;
}

export function trimClipEdge(
  project: ProjectState,
  clipId: string,
  edge: "left" | "right",
  newBoundarySec: Seconds,
  options: TrimEdgeOptions = { magnet: true, linkage: true },
): ProjectState {
  const clip = project.clips[clipId];
  if (!clip) return project;
  const track = project.tracks[clip.trackId];
  if (!track || track.locked) return project;

  const fps = project.canvas.fps;
  const asset =
    clip.kind === "video" || clip.kind === "audio"
      ? project.assets[clip.assetId]
      : undefined;
  const assetDuration = asset?.durationSec ?? Infinity;

  const clipIndex = track.clipIds.indexOf(clipId);
  const prevClip = clipIndex > 0 ? project.clips[track.clipIds[clipIndex - 1]] : undefined;
  const nextClip =
    clipIndex >= 0 && clipIndex + 1 < track.clipIds.length
      ? project.clips[track.clipIds[clipIndex + 1]]
      : undefined;

  let constrainedBoundary = newBoundarySec;
  const isMainMagnet = track.role === "main" && options.magnet;

  if (!isMainMagnet) {
    if (edge === "left" && prevClip) {
      constrainedBoundary = Math.max(
        constrainedBoundary,
        prevClip.startTime + prevClip.duration,
      );
    }
    if (edge === "right" && nextClip) {
      constrainedBoundary = Math.min(constrainedBoundary, nextClip.startTime);
    }
  }

  const trimmed = computeEdgeTrim(
    clip,
    edge,
    constrainedBoundary,
    fps,
    assetDuration,
  );

  const durationDelta = trimmed.duration - clip.duration;
  const nextClips = { ...project.clips };

  if (clip.kind === "video" || clip.kind === "audio") {
    nextClips[clipId] = {
      ...clip,
      startTime: isMainMagnet && edge === "left" ? clip.startTime : trimmed.startTime,
      duration: trimmed.duration,
      sourceIn: trimmed.sourceIn ?? clip.sourceIn,
      sourceOut: trimmed.sourceOut ?? clip.sourceOut,
    };
  } else {
    nextClips[clipId] = {
      ...clip,
      startTime: isMainMagnet && edge === "left" ? clip.startTime : trimmed.startTime,
      duration: trimmed.duration,
    };
  }

  const shiftedLinkedIds = new Set<string>();

  if (options.linkage && clip.kind === "video") {
    for (const linkedId of findLinkedClipIds(project.clips, clipId)) {
      if (shiftedLinkedIds.has(linkedId)) continue;
      const linked = nextClips[linkedId];
      if (!linked || linked.trackId === track.id || linked.kind !== "audio") continue;
      const lTrack = project.tracks[linked.trackId];
      if (lTrack?.locked) continue;
      const lAsset = project.assets[linked.assetId];
      const lTrimmed = computeEdgeTrim(
        linked,
        edge,
        constrainedBoundary,
        fps,
        lAsset?.durationSec ?? Infinity,
      );
      nextClips[linkedId] = {
        ...linked,
        startTime: isMainMagnet && edge === "left" ? linked.startTime : lTrimmed.startTime,
        duration: lTrimmed.duration,
        sourceIn: lTrimmed.sourceIn ?? linked.sourceIn,
        sourceOut: lTrimmed.sourceOut ?? linked.sourceOut,
      };
      shiftedLinkedIds.add(linkedId);
    }
  }

  if (isMainMagnet && Math.abs(durationDelta) > 1e-6) {
    for (let i = clipIndex + 1; i < track.clipIds.length; i++) {
      const subId = track.clipIds[i];
      const sub = nextClips[subId];
      if (!sub) continue;
      nextClips[subId] = {
        ...sub,
        startTime: Math.max(0, snapToFrame(sub.startTime + durationDelta, fps)),
      };
      if (options.linkage) {
        for (const linkedId of findLinkedClipIds(project.clips, subId)) {
          if (shiftedLinkedIds.has(linkedId)) continue;
          const linked = nextClips[linkedId];
          if (!linked || linked.trackId === track.id) continue;
          const lTrack = project.tracks[linked.trackId];
          if (lTrack?.locked) continue;
          nextClips[linkedId] = {
            ...linked,
            startTime: Math.max(0, snapToFrame(linked.startTime + durationDelta, fps)),
          };
          shiftedLinkedIds.add(linkedId);
        }
      }
    }
  }

  const nextTracks = { ...project.tracks };
  for (const tid of Object.keys(nextTracks)) {
    nextTracks[tid] = {
      ...nextTracks[tid],
      clipIds: sortTrackClipIds(nextTracks[tid].clipIds, nextClips),
    };
  }

  return pruneAndClampTransitions({
    ...project,
    tracks: nextTracks,
    clips: nextClips,
  });
}

export function rippleTrimLeft(
  project: ProjectState,
  clipId: string,
  playheadSec: Seconds,
  options: { linkage?: boolean } = { linkage: true },
): ProjectState {
  const clip = project.clips[clipId];
  if (!clip) return project;
  const track = project.tracks[clip.trackId];
  if (!track || track.locked) return project;

  const fps = project.canvas.fps;
  const minDur = 1 / fps;
  const snappedPlayhead = snapToFrame(playheadSec, fps);
  if (
    snappedPlayhead <= clip.startTime + 1e-6 ||
    snappedPlayhead >= clip.startTime + clip.duration - minDur + 1e-6
  ) {
    return project;
  }

  const asset =
    clip.kind === "video" || clip.kind === "audio"
      ? project.assets[clip.assetId]
      : undefined;
  const trimmed = computeEdgeTrim(
    clip,
    "left",
    snappedPlayhead,
    fps,
    asset?.durationSec ?? Infinity,
  );
  const removedDuration = clip.duration - trimmed.duration;
  if (removedDuration <= 1e-6) return project;

  const nextClips = { ...project.clips };
  const clipIndex = track.clipIds.indexOf(clipId);

  if (clip.kind === "video" || clip.kind === "audio") {
    nextClips[clipId] = {
      ...clip,
      startTime: clip.startTime,
      duration: trimmed.duration,
      sourceIn: trimmed.sourceIn ?? clip.sourceIn,
      sourceOut: trimmed.sourceOut ?? clip.sourceOut,
    };
  } else {
    nextClips[clipId] = {
      ...clip,
      startTime: clip.startTime,
      duration: trimmed.duration,
    };
  }

  const shiftedLinkedIds = new Set<string>();
  if (options.linkage && clip.kind === "video") {
    for (const linkedId of findLinkedClipIds(project.clips, clipId)) {
      if (shiftedLinkedIds.has(linkedId)) continue;
      const linked = nextClips[linkedId];
      if (!linked || linked.trackId === track.id || linked.kind !== "audio") continue;
      const lTrack = project.tracks[linked.trackId];
      if (lTrack?.locked) continue;
      const lAsset = project.assets[linked.assetId];
      const lTrimmed = computeEdgeTrim(
        linked,
        "left",
        snappedPlayhead,
        fps,
        lAsset?.durationSec ?? Infinity,
      );
      nextClips[linkedId] = {
        ...linked,
        startTime: linked.startTime,
        duration: lTrimmed.duration,
        sourceIn: lTrimmed.sourceIn ?? linked.sourceIn,
        sourceOut: lTrimmed.sourceOut ?? linked.sourceOut,
      };
      shiftedLinkedIds.add(linkedId);
    }
  }

  for (let i = clipIndex + 1; i < track.clipIds.length; i++) {
    const subId = track.clipIds[i];
    const sub = nextClips[subId];
    if (!sub) continue;
    nextClips[subId] = {
      ...sub,
      startTime: Math.max(0, snapToFrame(sub.startTime - removedDuration, fps)),
    };
    if (options.linkage && track.role === "main") {
      for (const linkedId of findLinkedClipIds(project.clips, subId)) {
        if (shiftedLinkedIds.has(linkedId)) continue;
        const linked = nextClips[linkedId];
        if (!linked || linked.trackId === track.id) continue;
        const lTrack = project.tracks[linked.trackId];
        if (lTrack?.locked) continue;
        nextClips[linkedId] = {
          ...linked,
          startTime: Math.max(0, snapToFrame(linked.startTime - removedDuration, fps)),
        };
        shiftedLinkedIds.add(linkedId);
      }
    }
  }

  const nextTracks = { ...project.tracks };
  for (const tid of Object.keys(nextTracks)) {
    nextTracks[tid] = {
      ...nextTracks[tid],
      clipIds: sortTrackClipIds(nextTracks[tid].clipIds, nextClips),
    };
  }

  return pruneAndClampTransitions({
    ...project,
    tracks: nextTracks,
    clips: nextClips,
  });
}

export function rippleTrimRight(
  project: ProjectState,
  clipId: string,
  playheadSec: Seconds,
  options: { linkage?: boolean } = { linkage: true },
): ProjectState {
  const clip = project.clips[clipId];
  if (!clip) return project;
  const track = project.tracks[clip.trackId];
  if (!track || track.locked) return project;

  const fps = project.canvas.fps;
  const minDur = 1 / fps;
  const snappedPlayhead = snapToFrame(playheadSec, fps);
  if (
    snappedPlayhead <= clip.startTime + minDur - 1e-6 ||
    snappedPlayhead >= clip.startTime + clip.duration - 1e-6
  ) {
    return project;
  }

  const asset =
    clip.kind === "video" || clip.kind === "audio"
      ? project.assets[clip.assetId]
      : undefined;
  const trimmed = computeEdgeTrim(
    clip,
    "right",
    snappedPlayhead,
    fps,
    asset?.durationSec ?? Infinity,
  );
  const removedDuration = clip.duration - trimmed.duration;
  if (removedDuration <= 1e-6) return project;

  const nextClips = { ...project.clips };
  const clipIndex = track.clipIds.indexOf(clipId);

  if (clip.kind === "video" || clip.kind === "audio") {
    nextClips[clipId] = {
      ...clip,
      duration: trimmed.duration,
      sourceIn: trimmed.sourceIn ?? clip.sourceIn,
      sourceOut: trimmed.sourceOut ?? clip.sourceOut,
    };
  } else {
    nextClips[clipId] = {
      ...clip,
      duration: trimmed.duration,
    };
  }

  const shiftedLinkedIds = new Set<string>();
  if (options.linkage && clip.kind === "video") {
    for (const linkedId of findLinkedClipIds(project.clips, clipId)) {
      if (shiftedLinkedIds.has(linkedId)) continue;
      const linked = nextClips[linkedId];
      if (!linked || linked.trackId === track.id || linked.kind !== "audio") continue;
      const lTrack = project.tracks[linked.trackId];
      if (lTrack?.locked) continue;
      const lAsset = project.assets[linked.assetId];
      const lTrimmed = computeEdgeTrim(
        linked,
        "right",
        snappedPlayhead,
        fps,
        lAsset?.durationSec ?? Infinity,
      );
      nextClips[linkedId] = {
        ...linked,
        duration: lTrimmed.duration,
        sourceIn: lTrimmed.sourceIn ?? linked.sourceIn,
        sourceOut: lTrimmed.sourceOut ?? linked.sourceOut,
      };
      shiftedLinkedIds.add(linkedId);
    }
  }

  for (let i = clipIndex + 1; i < track.clipIds.length; i++) {
    const subId = track.clipIds[i];
    const sub = nextClips[subId];
    if (!sub) continue;
    nextClips[subId] = {
      ...sub,
      startTime: Math.max(0, snapToFrame(sub.startTime - removedDuration, fps)),
    };
    if (options.linkage && track.role === "main") {
      for (const linkedId of findLinkedClipIds(project.clips, subId)) {
        if (shiftedLinkedIds.has(linkedId)) continue;
        const linked = nextClips[linkedId];
        if (!linked || linked.trackId === track.id) continue;
        const lTrack = project.tracks[linked.trackId];
        if (lTrack?.locked) continue;
        nextClips[linkedId] = {
          ...linked,
          startTime: Math.max(0, snapToFrame(linked.startTime - removedDuration, fps)),
        };
        shiftedLinkedIds.add(linkedId);
      }
    }
  }

  const nextTracks = { ...project.tracks };
  for (const tid of Object.keys(nextTracks)) {
    nextTracks[tid] = {
      ...nextTracks[tid],
      clipIds: sortTrackClipIds(nextTracks[tid].clipIds, nextClips),
    };
  }

  return pruneAndClampTransitions({
    ...project,
    tracks: nextTracks,
    clips: nextClips,
  });
}

export interface DeleteClipsOptions {
  ripple: boolean;
  magnet: boolean;
  linkage: boolean;
}

export function deleteClips(
  project: ProjectState,
  clipIds: readonly string[],
  options: DeleteClipsOptions = { ripple: false, magnet: true, linkage: true },
): ProjectState {
  if (clipIds.length === 0) return project;

  const expanded = expandSelectionWithGroupsAndLinks(project, clipIds, false);
  const toDelete = new Set<string>();

  for (const id of expanded) {
    const c = project.clips[id];
    if (!c) continue;
    const t = project.tracks[c.trackId];
    if (t && !t.locked) {
      toDelete.add(id);
    }
  }

  if (toDelete.size === 0) return project;

  const fps = project.canvas.fps;
  const nextClips: Record<string, Clip> = {};
  for (const [id, c] of Object.entries(project.clips)) {
    if (toDelete.has(id)) continue;
    if (c.linkedClipId && toDelete.has(c.linkedClipId)) {
      nextClips[id] = { ...c, linkedClipId: undefined };
    } else {
      nextClips[id] = c;
    }
  }

  const nextTracks: Record<string, Track> = { ...project.tracks };
  const trackDeletions = new Map<string, Clip[]>();

  for (const id of toDelete) {
    const c = project.clips[id];
    if (!c) continue;
    const list = trackDeletions.get(c.trackId) ?? [];
    list.push(c);
    trackDeletions.set(c.trackId, list);
  }

  for (const [tid, tr] of Object.entries(nextTracks)) {
    const remainingIds = tr.clipIds.filter((id) => !toDelete.has(id));
    nextTracks[tid] = {
      ...tr,
      clipIds: remainingIds,
    };
  }

  if (options.ripple) {
    const shiftedClipIds = new Set<string>();
    const orderedDeletions = Array.from(trackDeletions.entries()).sort(([aId], [bId]) => {
      const aMain = nextTracks[aId]?.role === "main" ? 0 : 1;
      const bMain = nextTracks[bId]?.role === "main" ? 0 : 1;
      return aMain - bMain;
    });

    for (const [tid, removedList] of orderedDeletions) {
      const tr = nextTracks[tid];
      if (!tr || tr.locked) continue;
      const sortedRemoved = [...removedList].sort((a, b) => a.startTime - b.startTime);

      for (const sid of tr.clipIds) {
        if (shiftedClipIds.has(sid)) continue;
        const surviving = nextClips[sid];
        if (!surviving) continue;
        let shiftLeft = 0;
        for (const rem of sortedRemoved) {
          if (rem.startTime < surviving.startTime - 1e-6) {
            shiftLeft += rem.duration;
          }
        }
        if (shiftLeft > 1e-6) {
          nextClips[sid] = {
            ...surviving,
            startTime: Math.max(0, snapToFrame(surviving.startTime - shiftLeft, fps)),
          };
          shiftedClipIds.add(sid);
          if (options.linkage && tr.role === "main") {
            for (const lid of findLinkedClipIds(project.clips, sid)) {
              if (shiftedClipIds.has(lid)) continue;
              const linked = nextClips[lid];
              if (!linked || linked.trackId === tr.id) continue;
              const lTrack = nextTracks[linked.trackId];
              if (lTrack?.locked) continue;
              nextClips[lid] = {
                ...linked,
                startTime: Math.max(0, snapToFrame(linked.startTime - shiftLeft, fps)),
              };
              shiftedClipIds.add(lid);
            }
          }
        }
      }
    }
  }

  for (const tid of Object.keys(nextTracks)) {
    nextTracks[tid] = {
      ...nextTracks[tid],
      clipIds: sortTrackClipIds(nextTracks[tid].clipIds, nextClips),
    };
  }

  let result: ProjectState = {
    ...project,
    tracks: nextTracks,
    clips: nextClips,
  };

  if (options.magnet) {
    result = applyMainTrackMagnet(result, { linkage: options.linkage });
  }

  return pruneAndClampTransitions(result);
}

export function slipClip(
  project: ProjectState,
  clipId: string,
  deltaSourceSec: Seconds,
): ProjectState {
  const clip = project.clips[clipId];
  if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) return project;
  const track = project.tracks[clip.trackId];
  if (!track || track.locked) return project;

  const asset = project.assets[clip.assetId];
  if (!asset) return project;

  const slipped = computeSlipEdit(clip, deltaSourceSec, asset.durationSec);
  if (
    Math.abs(slipped.sourceIn - clip.sourceIn) <= 1e-6 &&
    Math.abs(slipped.sourceOut - clip.sourceOut) <= 1e-6
  ) {
    return project;
  }

  return {
    ...project,
    clips: {
      ...project.clips,
      [clipId]: {
        ...clip,
        sourceIn: slipped.sourceIn,
        sourceOut: slipped.sourceOut,
      },
    },
  };
}

export function insertFreezeFrame(
  project: ProjectState,
  clipId: string,
  atTimeSec: Seconds,
  freezeDurationSec = 2.0,
): ProjectState {
  const clip = project.clips[clipId];
  if (!clip || clip.kind !== "video") return project;
  const track = project.tracks[clip.trackId];
  if (!track || track.locked) return project;

  const fps = project.canvas.fps;
  const minDur = 1 / fps;
  const freezeDur = snapToFrame(Math.max(minDur, freezeDurationSec), fps);
  const at = snapToFrame(atTimeSec, fps);
  const clipEnd = clip.startTime + clip.duration;

  if (at < clip.startTime - 1e-6 || at > clipEnd + 1e-6) {
    return project;
  }

  const localOffset = Math.max(0, Math.min(clip.duration, at - clip.startTime));
  const freezeSourceTime = !clip.reversed
    ? clip.sourceIn + localOffset * clip.speed
    : clip.sourceOut - localOffset * clip.speed;

  const freezeId = makeId("freeze");
  const createFreeze = (startTime: Seconds): FreezeClip => ({
    id: freezeId,
    kind: "freeze",
    trackId: track.id,
    assetId: clip.assetId,
    startTime,
    duration: freezeDur,
    freezeSourceTime,
    transform: cloneTransform(clip.transform),
    adjustments: cloneAdjustments(clip.adjustments),
    keyframes: {},
  });

  // Case 1: Inside the clip -> split and insert between left & right
  if (at >= clip.startTime + minDur - 1e-6 && at <= clipEnd - minDur + 1e-6) {
    const splitRes = splitSingleClipInternal(project, clipId, at);
    if (!splitRes) return project;

    const afterSplit = splitRes.project;
    const nextClips = { ...afterSplit.clips };
    const rightClip = nextClips[splitRes.rightId];
    const freezeClip = createFreeze(at);
    nextClips[freezeId] = freezeClip;

    // Shift rightClip and all subsequent clips on track (plus their linked audio) by freezeDur
    const updatedTrack = afterSplit.tracks[track.id];
    const shiftedLinkedIds = new Set<string>();
    for (const cid of updatedTrack.clipIds) {
      const c = nextClips[cid];
      if (!c) continue;
      if (cid === rightClip.id || c.startTime >= at - 1e-6) {
        if (cid !== splitRes.leftId) {
          nextClips[cid] = {
            ...c,
            startTime: snapToFrame(c.startTime + freezeDur, fps),
          };
          for (const lid of findLinkedClipIds(afterSplit.clips, cid)) {
            if (shiftedLinkedIds.has(lid)) continue;
            const linked = nextClips[lid];
            if (!linked || linked.trackId === track.id) continue;
            const lTrack = afterSplit.tracks[linked.trackId];
            if (lTrack?.locked) continue;
            nextClips[lid] = {
              ...linked,
              startTime: snapToFrame(linked.startTime + freezeDur, fps),
            };
            shiftedLinkedIds.add(lid);
          }
        }
      }
    }

    const nextTracks: Record<string, Track> = { ...afterSplit.tracks };
    for (const tid of Object.keys(nextTracks)) {
      const t = nextTracks[tid];
      if (tid === track.id) {
        nextTracks[tid] = {
          ...t,
          clipIds: sortTrackClipIds([...t.clipIds, freezeId], nextClips),
        };
      } else if (shiftedLinkedIds.size > 0) {
        nextTracks[tid] = {
          ...t,
          clipIds: sortTrackClipIds(t.clipIds, nextClips),
        };
      }
    }

    return pruneAndClampTransitions({
      ...afterSplit,
      tracks: nextTracks,
      clips: nextClips,
    });
  }

  // Case 2: At start or end edge
  const nextClips = { ...project.clips };
  const insertAtStart = at < clip.startTime + minDur;
  const freezeStart = insertAtStart ? clip.startTime : clipEnd;
  const shiftedLinkedIds = new Set<string>();

  for (const cid of track.clipIds) {
    const c = nextClips[cid];
    if (!c) continue;
    if (insertAtStart ? c.startTime >= clip.startTime - 1e-6 : c.startTime >= clipEnd - 1e-6) {
      nextClips[cid] = {
        ...c,
        startTime: snapToFrame(c.startTime + freezeDur, fps),
      };
      for (const lid of findLinkedClipIds(project.clips, cid)) {
        if (shiftedLinkedIds.has(lid)) continue;
        const linked = nextClips[lid];
        if (!linked || linked.trackId === track.id) continue;
        const lTrack = project.tracks[linked.trackId];
        if (lTrack?.locked) continue;
        nextClips[lid] = {
          ...linked,
          startTime: snapToFrame(linked.startTime + freezeDur, fps),
        };
        shiftedLinkedIds.add(lid);
      }
    }
  }

  nextClips[freezeId] = createFreeze(freezeStart);
  const nextTracks: Record<string, Track> = { ...project.tracks };
  for (const tid of Object.keys(nextTracks)) {
    const t = nextTracks[tid];
    if (tid === track.id) {
      nextTracks[tid] = {
        ...t,
        clipIds: sortTrackClipIds([...t.clipIds, freezeId], nextClips),
      };
    } else if (shiftedLinkedIds.size > 0) {
      nextTracks[tid] = {
        ...t,
        clipIds: sortTrackClipIds(t.clipIds, nextClips),
      };
    }
  }

  return pruneAndClampTransitions({
    ...project,
    tracks: nextTracks,
    clips: nextClips,
  });
}

export function extractAudio(
  project: ProjectState,
  videoClipId: string,
): ProjectState {
  const clip = project.clips[videoClipId];
  if (!clip || clip.kind !== "video" || clip.audioDetached) return project;

  const videoTrack = project.tracks[clip.trackId];
  if (!videoTrack || videoTrack.locked) return project;

  const asset = project.assets[clip.assetId];
  const streams =
    asset && asset.audioStreams.length > 0
      ? asset.audioStreams
      : [{ index: 0, role: "game", channels: 2, sampleRate: 48000 }];

  const nextTracks = { ...project.tracks };
  const nextClips = { ...project.clips };
  const createdIds: string[] = [];

  for (let i = 0; i < streams.length; i++) {
    const stream = streams[i];
    const desiredId = `A${i + 1}`;
    let targetTrack = nextTracks[desiredId];
    if (!targetTrack) {
      targetTrack = {
        id: desiredId,
        kind: "audio",
        role: "audio",
        name: desiredId,
        zIndex: -(i + 1),
        visible: true,
        muted: false,
        solo: false,
        locked: false,
        clipIds: [],
      };
      nextTracks[desiredId] = targetTrack;
    }

    if (
      targetTrack.locked ||
      hasOverlapOnTrack(targetTrack, nextClips, clip.startTime, clip.duration)
    ) {
      const freeAudio = Object.values(nextTracks).find(
        (t) =>
          t.kind === "audio" &&
          !t.locked &&
          !hasOverlapOnTrack(t, nextClips, clip.startTime, clip.duration),
      );
      if (freeAudio) {
        targetTrack = freeAudio;
      } else {
        targetTrack = nextTrackDescriptor(nextTracks, "audio");
        nextTracks[targetTrack.id] = targetTrack;
      }
    }

    const roleVolPct = clip.audio.trackVolumesPct[stream.role];
    const roleMuted = clip.audio.trackMutes[stream.role] ?? false;
    const baseAudio = cloneAudio(clip.audio);
    if (roleVolPct !== undefined && roleVolPct !== 100) {
      const factorDb = roleVolPct <= 0 ? -60 : 20 * Math.log10(roleVolPct / 100);
      baseAudio.volumeDb = Math.max(-60, Math.min(20, clip.audio.volumeDb + factorDb));
    }
    baseAudio.muted = clip.audio.muted || roleMuted;

    const audioClipId = makeId("aud");
    const audioClip: AudioClip = {
      id: audioClipId,
      kind: "audio",
      trackId: targetTrack.id,
      assetId: clip.assetId,
      audioStreamIndex: stream.index,
      audioRole: stream.role,
      startTime: clip.startTime,
      duration: clip.duration,
      sourceIn: clip.sourceIn,
      sourceOut: clip.sourceOut,
      speed: clip.speed,
      keepPitch: clip.keepPitch,
      reversed: clip.reversed,
      linkedClipId: clip.id,
      audio: baseAudio,
      keyframes: cloneKeyframes(
        clip.keyframes.volumeDb ? { volumeDb: clip.keyframes.volumeDb } : {},
      ),
    };

    nextClips[audioClipId] = audioClip;
    nextTracks[targetTrack.id] = {
      ...targetTrack,
      clipIds: sortTrackClipIds([...targetTrack.clipIds, audioClipId], nextClips),
    };
    createdIds.push(audioClipId);
  }

  const groupId = createdIds.length > 1 ? makeId("grp") : undefined;
  if (groupId) {
    for (const cid of createdIds) {
      nextClips[cid] = { ...nextClips[cid], groupId };
    }
  }

  nextClips[clip.id] = {
    ...clip,
    audioDetached: true,
    linkedClipId: createdIds[0] ?? clip.linkedClipId,
  };

  return {
    ...project,
    tracks: nextTracks,
    trackOrder: sortTrackOrder(nextTracks),
    clips: nextClips,
  };
}

export function toggleReverse(
  project: ProjectState,
  clipId: string,
): ProjectState {
  const clip = project.clips[clipId];
  if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) return project;
  const track = project.tracks[clip.trackId];
  if (!track || track.locked) return project;
  if (clip.duration > 120) return project;

  return {
    ...project,
    clips: {
      ...project.clips,
      [clipId]: {
        ...clip,
        reversed: !clip.reversed,
      },
    },
  };
}

export function setAssetReversedProxy(
  project: ProjectState,
  assetId: string,
  proxyPath: string,
  proxyUrl: string,
): ProjectState {
  const asset = project.assets[assetId];
  if (!asset) return project;

  return {
    ...project,
    assets: {
      ...project.assets,
      [assetId]: {
        ...asset,
        reversedProxyPath: proxyPath,
        reversedProxyUrl: proxyUrl,
      },
    },
  };
}

export function setTransition(
  project: ProjectState,
  trackId: string,
  leftClipId: string,
  rightClipId: string,
  type: StudioTransitionType,
  durationSec = 0.5,
): ProjectState {
  const track = project.tracks[trackId];
  const left = project.clips[leftClipId];
  const right = project.clips[rightClipId];
  if (!track || track.locked || !left || !right) return project;
  if (left.trackId !== trackId || right.trackId !== trackId) return project;

  const leftIdx = track.clipIds.indexOf(leftClipId);
  const rightIdx = track.clipIds.indexOf(rightClipId);
  const gap = Math.abs(left.startTime + left.duration - right.startTime);
  if (leftIdx < 0 || rightIdx !== leftIdx + 1 || gap > 0.05) {
    return project;
  }

  const clampedDur = clampTransitionDuration(durationSec, left, right);
  if (clampedDur <= 0) return project;

  const nextTransitions = { ...project.transitions };
  let existingId: string | null = null;
  for (const [id, tr] of Object.entries(nextTransitions)) {
    if (tr.leftClipId === leftClipId && tr.rightClipId === rightClipId) {
      existingId = id;
      break;
    }
  }

  const id = existingId ?? makeId("tr");
  nextTransitions[id] = {
    id,
    trackId,
    leftClipId,
    rightClipId,
    type,
    durationSec: clampedDur,
  };

  return {
    ...project,
    transitions: nextTransitions,
  };
}

export function updateTransitionDuration(
  project: ProjectState,
  transitionId: string,
  durationSec: Seconds,
): ProjectState {
  const tr = project.transitions[transitionId];
  if (!tr) return project;
  const track = project.tracks[tr.trackId];
  if (track?.locked) return project;
  const left = project.clips[tr.leftClipId];
  const right = project.clips[tr.rightClipId];
  if (!left || !right) return project;

  const clamped = clampTransitionDuration(durationSec, left, right);
  return {
    ...project,
    transitions: {
      ...project.transitions,
      [transitionId]: {
        ...tr,
        durationSec: clamped,
      },
    },
  };
}

export function deleteTransition(
  project: ProjectState,
  transitionId: string,
): ProjectState {
  const tr = project.transitions[transitionId];
  if (!tr) return project;
  const track = project.tracks[tr.trackId];
  if (track?.locked) return project;

  const nextTransitions = { ...project.transitions };
  delete nextTransitions[transitionId];
  return {
    ...project,
    transitions: nextTransitions,
  };
}

export function applyTransitionToAll(
  project: ProjectState,
  trackId: string,
  type: StudioTransitionType,
  durationSec = 0.5,
): ProjectState {
  const track = project.tracks[trackId];
  if (!track || track.locked || track.clipIds.length < 2) return project;

  let next = project;
  for (let i = 0; i < track.clipIds.length - 1; i++) {
    const leftId = track.clipIds[i];
    const rightId = track.clipIds[i + 1];
    next = setTransition(next, trackId, leftId, rightId, type, durationSec);
  }
  return next;
}

export function pasteClips(
  project: ProjectState,
  clipboardClips: readonly Clip[],
  targetTimeSec: Seconds,
): ProjectState {
  if (clipboardClips.length === 0) return project;

  const fps = project.canvas.fps;
  const baseStart = Math.min(...clipboardClips.map((c) => c.startTime));
  const anchor = snapToFrame(Math.max(0, targetTimeSec), fps);
  const delta = anchor - baseStart;

  const idMap = new Map<string, string>();
  const groupMap = new Map<string, string>();
  for (const src of clipboardClips) {
    idMap.set(src.id, makeId("clip"));
    if (src.groupId && !groupMap.has(src.groupId)) {
      groupMap.set(src.groupId, makeId("grp"));
    }
  }

  const nextTracks = { ...project.tracks };
  const nextClips = { ...project.clips };
  const pastedIds = new Set<string>();
  let touchedMain = false;

  for (const src of clipboardClips) {
    const newId = idMap.get(src.id)!;
    const newStart = snapToFrame(Math.max(0, src.startTime + delta), fps);

    let destTrack: Track | undefined = nextTracks[src.trackId];
    if (!destTrack || destTrack.locked || !isTrackCompatibleWithClip(destTrack, src.kind)) {
      const kind: TrackKind =
        src.kind === "audio"
          ? "audio"
          : src.kind === "text"
            ? "text"
            : src.kind === "adjustment"
              ? "adjustment"
              : "video";
      destTrack = Object.values(nextTracks).find(
        (t) =>
          t.kind === kind &&
          !t.locked &&
          !hasOverlapOnTrack(t, nextClips, newStart, src.duration, pastedIds),
      );
      if (!destTrack) {
        destTrack = nextTrackDescriptor(nextTracks, kind);
        nextTracks[destTrack.id] = destTrack;
      }
    }

    if (
      destTrack.role !== "main" &&
      hasOverlapOnTrack(destTrack, nextClips, newStart, src.duration, pastedIds)
    ) {
      const freeTrack = Object.values(nextTracks).find(
        (t) =>
          t.kind === destTrack!.kind &&
          !t.locked &&
          !hasOverlapOnTrack(t, nextClips, newStart, src.duration, pastedIds),
      );
      if (freeTrack) {
        destTrack = freeTrack;
      } else {
        destTrack = nextTrackDescriptor(nextTracks, destTrack.kind);
        nextTracks[destTrack.id] = destTrack;
      }
    }

    if (destTrack.role === "main") touchedMain = true;

    const cloned: Clip = {
      ...src,
      id: newId,
      trackId: destTrack.id,
      startTime: newStart,
      groupId: src.groupId ? groupMap.get(src.groupId) : undefined,
      linkedClipId: src.linkedClipId ? idMap.get(src.linkedClipId) : undefined,
      keyframes: cloneKeyframes(src.keyframes),
      ...(src.kind === "video"
        ? {
            transform: cloneTransform(src.transform),
            adjustments: cloneAdjustments(src.adjustments),
            audio: cloneAudio(src.audio),
          }
        : {}),
      ...(src.kind === "audio"
        ? {
            audio: cloneAudio(src.audio),
          }
        : {}),
      ...(src.kind === "image" || src.kind === "freeze"
        ? {
            transform: cloneTransform(src.transform),
            adjustments: cloneAdjustments(src.adjustments),
          }
        : {}),
      ...(src.kind === "text"
        ? {
            style: cloneTextStyle(src.style),
            transform: cloneTransform(src.transform),
          }
        : {}),
      ...(src.kind === "adjustment"
        ? {
            adjustments: cloneAdjustments(src.adjustments),
          }
        : {}),
    } as Clip;

    nextClips[newId] = cloned;
    pastedIds.add(newId);
    nextTracks[destTrack.id] = {
      ...destTrack,
      clipIds: sortTrackClipIds([...destTrack.clipIds, newId], nextClips),
    };
  }

  let result: ProjectState = {
    ...project,
    tracks: nextTracks,
    trackOrder: sortTrackOrder(nextTracks),
    clips: nextClips,
  };

  if (touchedMain) {
    result = applyMainTrackMagnet(result);
  }
  return result;
}

export function duplicateClips(
  project: ProjectState,
  clipIds: readonly string[],
): ProjectState {
  const clips = clipIds
    .map((id) => project.clips[id])
    .filter((c): c is Clip => Boolean(c))
    .sort((a, b) => {
      if (Math.abs(a.startTime - b.startTime) > 1e-6) {
        return a.startTime - b.startTime;
      }
      return a.id.localeCompare(b.id);
    });
  if (clips.length === 0) return project;

  const maxEnd = Math.max(...clips.map((c) => c.startTime + c.duration));
  return pasteClips(project, clips, maxEnd);
}

export function groupClips(
  project: ProjectState,
  clipIds: readonly string[],
): ProjectState {
  const validIds = clipIds.filter((id) => Boolean(project.clips[id]));
  if (validIds.length < 2) return project;

  const groupId = makeId("grp");
  const nextClips = { ...project.clips };
  for (const id of validIds) {
    nextClips[id] = { ...nextClips[id], groupId };
  }

  return {
    ...project,
    clips: nextClips,
  };
}

export function ungroupClips(
  project: ProjectState,
  clipIds: readonly string[],
): ProjectState {
  const targetSet = new Set(clipIds);
  const affectedGroupIds = new Set<string>();
  const nextClips = { ...project.clips };
  let changed = false;

  for (const id of targetSet) {
    const clip = nextClips[id];
    if (clip?.groupId) {
      affectedGroupIds.add(clip.groupId);
      nextClips[id] = { ...clip, groupId: undefined };
      changed = true;
    }
  }

  if (!changed) return project;

  // Dissolve singleton groups left behind
  for (const gid of affectedGroupIds) {
    const remaining = Object.values(nextClips).filter((c) => c.groupId === gid);
    if (remaining.length === 1) {
      nextClips[remaining[0].id] = { ...remaining[0], groupId: undefined };
    }
  }

  return {
    ...project,
    clips: nextClips,
  };
}

export interface AddMarkerInput {
  id?: string;
  timeSec: Seconds;
  label?: string;
  color?: Marker["color"];
  clipId?: string;
}

export function addMarker(
  project: ProjectState,
  marker: AddMarkerInput,
): ProjectState {
  const fps = project.canvas.fps;
  const newMarker: Marker = {
    id: marker.id ?? makeId("mkr"),
    timeSec: snapToFrame(Math.max(0, marker.timeSec), fps),
    label: marker.label ?? "Marker",
    color: marker.color ?? "purple",
    clipId: marker.clipId,
  };
  const nextMarkers = [...project.markers, newMarker].sort(
    (a, b) => a.timeSec - b.timeSec,
  );
  return {
    ...project,
    markers: nextMarkers,
  };
}

export function updateMarker(
  project: ProjectState,
  markerId: string,
  patch: Partial<Omit<Marker, "id">>,
): ProjectState {
  const idx = project.markers.findIndex((m) => m.id === markerId);
  if (idx < 0) return project;

  const fps = project.canvas.fps;
  const existing = project.markers[idx];
  const updated: Marker = {
    ...existing,
    ...patch,
    timeSec:
      patch.timeSec !== undefined
        ? snapToFrame(Math.max(0, patch.timeSec), fps)
        : existing.timeSec,
  };

  const nextMarkers = project.markers
    .map((m, i) => (i === idx ? updated : m))
    .sort((a, b) => a.timeSec - b.timeSec);

  return {
    ...project,
    markers: nextMarkers,
  };
}

export function deleteMarker(
  project: ProjectState,
  markerId: string,
): ProjectState {
  const filtered = project.markers.filter((m) => m.id !== markerId);
  if (filtered.length === project.markers.length) return project;
  return {
    ...project,
    markers: filtered,
  };
}

export type ClipPropertiesPatch = {
  transform?: Partial<ClipTransform>;
  adjustments?: Partial<ClipAdjustments>;
  audio?: Partial<ClipAudioSettings>;
  style?: Partial<TextStyle>;
  label?: string;
  speed?: number;
  keepPitch?: boolean;
  keyframes?: KeyframeMap;
};

export function updateClipProperties(
  project: ProjectState,
  clipId: string,
  patch: ClipPropertiesPatch,
  options: { magnet?: boolean; linkage?: boolean } = { magnet: true, linkage: true },
): ProjectState {
  const clip = project.clips[clipId];
  if (!clip) return project;
  const track = project.tracks[clip.trackId];
  if (!track || track.locked) return project;

  const fps = project.canvas.fps;
  const minDur = 1 / fps;
  let updated: Clip = { ...clip };

  if (patch.keyframes) {
    updated = { ...updated, keyframes: cloneKeyframes(patch.keyframes) };
  }

  if (
    patch.transform &&
    (updated.kind === "video" ||
      updated.kind === "image" ||
      updated.kind === "freeze" ||
      updated.kind === "text")
  ) {
    updated = {
      ...updated,
      transform: {
        ...updated.transform,
        ...patch.transform,
        crop: patch.transform.crop
          ? { ...updated.transform.crop, ...patch.transform.crop }
          : updated.transform.crop,
      },
    };
  }

  if (
    patch.adjustments &&
    (updated.kind === "video" ||
      updated.kind === "image" ||
      updated.kind === "freeze" ||
      updated.kind === "adjustment")
  ) {
    updated = {
      ...updated,
      adjustments: { ...updated.adjustments, ...patch.adjustments },
    };
  }

  if (patch.audio && (updated.kind === "video" || updated.kind === "audio")) {
    updated = {
      ...updated,
      audio: {
        ...updated.audio,
        ...patch.audio,
        trackVolumesPct: patch.audio.trackVolumesPct
          ? { ...patch.audio.trackVolumesPct }
          : updated.audio.trackVolumesPct,
        trackMutes: patch.audio.trackMutes
          ? { ...patch.audio.trackMutes }
          : updated.audio.trackMutes,
      },
    };
  }

  if (patch.style && updated.kind === "text") {
    updated = {
      ...updated,
      style: { ...updated.style, ...patch.style },
    };
  }

  if (patch.label !== undefined && updated.kind === "adjustment") {
    updated = { ...updated, label: patch.label };
  }

  if (patch.keepPitch !== undefined && (updated.kind === "video" || updated.kind === "audio")) {
    updated = { ...updated, keepPitch: patch.keepPitch };
  }

  let durationDelta = 0;
  let newSpeedApplied: number | null = null;
  if (
    patch.speed !== undefined &&
    Number.isFinite(patch.speed) &&
    (updated.kind === "video" || updated.kind === "audio")
  ) {
    const newSpeed = Math.min(4.0, Math.max(0.25, patch.speed));
    newSpeedApplied = newSpeed;
    const oldDur = updated.duration;
    const rawNewDur = (updated.sourceOut - updated.sourceIn) / newSpeed;
    const newDur = snapToFrame(Math.max(minDur, rawNewDur), fps);
    durationDelta = newDur - oldDur;

    // Scale keyframes proportionally to new duration
    const scaledKeyframes: KeyframeMap = {};
    const ratio = oldDur > 1e-6 ? newDur / oldDur : 1;
    for (const prop of Object.keys(updated.keyframes) as AnimatableProperty[]) {
      const list = updated.keyframes[prop];
      if (list && list.length > 0) {
        scaledKeyframes[prop] = list.map((kf) => ({
          ...kf,
          localTime: Math.min(newDur, Math.max(0, kf.localTime * ratio)),
        }));
      }
    }

    updated = {
      ...updated,
      speed: newSpeed,
      duration: newDur,
      keyframes: scaledKeyframes,
    };
  }

  const nextClips = {
    ...project.clips,
    [clipId]: updated,
  };

  const shiftedLinkedIds = new Set<string>();
  if (options.linkage && newSpeedApplied !== null && clip.kind === "video") {
    for (const lid of findLinkedClipIds(project.clips, clipId)) {
      if (shiftedLinkedIds.has(lid)) continue;
      const linked = nextClips[lid];
      if (!linked || linked.trackId === track.id || linked.kind !== "audio") continue;
      const lTrack = project.tracks[linked.trackId];
      if (lTrack?.locked) continue;
      const lOldDur = linked.duration;
      const lNewDur = snapToFrame(
        Math.max(minDur, (linked.sourceOut - linked.sourceIn) / newSpeedApplied),
        fps,
      );
      const lRatio = lOldDur > 1e-6 ? lNewDur / lOldDur : 1;
      const lScaledKeyframes: KeyframeMap = {};
      for (const prop of Object.keys(linked.keyframes) as AnimatableProperty[]) {
        const list = linked.keyframes[prop];
        if (list && list.length > 0) {
          lScaledKeyframes[prop] = list.map((kf) => ({
            ...kf,
            localTime: Math.min(lNewDur, Math.max(0, kf.localTime * lRatio)),
          }));
        }
      }
      nextClips[lid] = {
        ...linked,
        speed: newSpeedApplied,
        duration: lNewDur,
        keyframes: lScaledKeyframes,
      };
      shiftedLinkedIds.add(lid);
    }
  }

  if (
    track.role === "main" &&
    (options.magnet ?? true) &&
    Math.abs(durationDelta) > 1e-6
  ) {
    const clipIndex = track.clipIds.indexOf(clipId);
    for (let i = clipIndex + 1; i < track.clipIds.length; i++) {
      const subId = track.clipIds[i];
      const sub = nextClips[subId];
      if (!sub) continue;
      nextClips[subId] = {
        ...sub,
        startTime: Math.max(0, snapToFrame(sub.startTime + durationDelta, fps)),
      };
      if (options.linkage) {
        for (const lid of findLinkedClipIds(project.clips, subId)) {
          if (shiftedLinkedIds.has(lid)) continue;
          const linked = nextClips[lid];
          if (!linked || linked.trackId === track.id) continue;
          const lTrack = project.tracks[linked.trackId];
          if (lTrack?.locked) continue;
          nextClips[lid] = {
            ...linked,
            startTime: Math.max(0, snapToFrame(linked.startTime + durationDelta, fps)),
          };
          shiftedLinkedIds.add(lid);
        }
      }
    }
  }

  return pruneAndClampTransitions({
    ...project,
    clips: nextClips,
  });
}

export function updateTrackState(
  project: ProjectState,
  trackId: string,
  patch: Partial<Pick<Track, "visible" | "muted" | "solo" | "locked" | "name">>,
): ProjectState {
  const track = project.tracks[trackId];
  if (!track) return project;

  return {
    ...project,
    tracks: {
      ...project.tracks,
      [trackId]: {
        ...track,
        ...patch,
      },
    },
  };
}

export function addTrack(
  project: ProjectState,
  kind: TrackKind,
): ProjectState {
  const newTrack = nextTrackDescriptor(project.tracks, kind);
  const nextTracks = {
    ...project.tracks,
    [newTrack.id]: newTrack,
  };

  return {
    ...project,
    tracks: nextTracks,
    trackOrder: sortTrackOrder(nextTracks),
  };
}

export function updateCanvasSettings(
  project: ProjectState,
  patch: Partial<CanvasSettings>,
): ProjectState {
  let nextCanvas: CanvasSettings = {
    ...project.canvas,
    ...patch,
  };

  if (
    patch.aspectRatio !== undefined &&
    patch.width === undefined &&
    patch.height === undefined
  ) {
    const primaryAsset = Object.values(project.assets).find((a) => a.hasVideo);
    const baseW = primaryAsset?.width || project.canvas.width;
    const baseH = primaryAsset?.height || project.canvas.height;
    const dims = resolveAspectDimensions(patch.aspectRatio, baseW, baseH);
    nextCanvas = {
      ...nextCanvas,
      width: dims.width,
      height: dims.height,
    };
  }

  return {
    ...project,
    canvas: nextCanvas,
  };
}
