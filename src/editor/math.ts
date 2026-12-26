import { evaluateKeyframeChannel, sortKeyframes } from "./keyframes";
import type {
  AnimatableProperty,
  AudioClip,
  Clip,
  Keyframe,
  KeyframeMap,
  ProjectState,
  Seconds,
  StudioAspectRatio,
  TimelineViewportState,
  VideoClip,
} from "./types";

function safeFps(fps: number): number {
  return Number.isFinite(fps) && fps > 0 ? fps : 60;
}

export function clamp(val: number, min: number, max: number): number {
  const hi = Math.max(min, max);
  if (!Number.isFinite(val)) return min;
  if (val <= min) return min;
  if (val >= hi) return hi;
  return val;
}

export function clampLocalTime(
  clip: Pick<Clip, "startTime" | "duration">,
  playheadSec: number,
): Seconds {
  const raw = playheadSec - clip.startTime;
  const maxDur = Math.max(0, clip.duration);
  return clamp(raw, 0, maxDur);
}

function toEvenDimension(val: number, fallback: number): number {
  const base = Number.isFinite(val) && val > 0 ? Math.round(val) : fallback;
  const clamped = Math.max(2, base);
  return clamped % 2 === 0 ? clamped : clamped - 1;
}

export function snapToFrame(sec: number, fps: number): Seconds {
  if (!Number.isFinite(sec)) return 0;
  const f = safeFps(fps);
  const snapped = Math.round(sec * f) / f;
  return Object.is(snapped, -0) ? 0 : snapped;
}

export function timeToPx(sec: number, pps: number): number {
  if (!Number.isFinite(sec) || !Number.isFinite(pps)) return 0;
  return sec * pps;
}

export function pxToTime(px: number, pps: number): Seconds {
  if (!Number.isFinite(px) || !Number.isFinite(pps) || pps <= 0) return 0;
  return px / pps;
}

export function computeZoomScrollLeft(
  anchorTimeSec: Seconds,
  newPps: number,
  anchorViewportX: number,
): number {
  if (!Number.isFinite(anchorTimeSec) || !Number.isFinite(newPps) || !Number.isFinite(anchorViewportX)) {
    return 0;
  }
  return Math.max(0, anchorTimeSec * newPps - anchorViewportX);
}

export function computeMinZoomPps(
  projectDuration: Seconds,
  viewportWidthPx: number,
): number {
  const usableWidth = Math.max(120, Number.isFinite(viewportWidthPx) ? viewportWidthPx : 1000) * 0.9;
  const dur = Math.max(1, Number.isFinite(projectDuration) ? projectDuration : 1);
  return clamp(usableWidth / dur, 2, 200);
}

export function formatSmpteTimecode(sec: number, fps: number): string {
  const f = safeFps(fps);
  const framesPerSec = Math.max(1, Math.round(f));
  const safeSec = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalFrames = Math.max(0, Math.round(safeSec * f));
  const ff = totalFrames % framesPerSec;
  const wholeSeconds = Math.floor(totalFrames / framesPerSec);
  const ss = wholeSeconds % 60;
  const mm = Math.floor(wholeSeconds / 60) % 60;
  const hh = Math.floor(wholeSeconds / 3600);

  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export function parseSmpteTimecode(tc: string, fps: number): Seconds | null {
  const trimmed = tc.trim();
  if (!trimmed) return null;

  const f = safeFps(fps);
  const framesPerSec = Math.max(1, Math.round(f));

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }

  const parts = trimmed.split(":");
  if (parts.length < 2 || parts.length > 4) return null;
  if (!parts.every((p) => /^\d+$/.test(p))) return null;

  const nums = parts.map((p) => Number(p));
  let hh = 0;
  let mm = 0;
  let ss = 0;
  let ff = 0;

  if (nums.length === 4) {
    [hh, mm, ss, ff] = nums;
  } else if (nums.length === 3) {
    [mm, ss, ff] = nums;
  } else {
    [ss, ff] = nums;
  }

  if (mm >= 60 || ss >= 60 || ff >= framesPerSec) return null;
  const totalFrames = (hh * 3600 + mm * 60 + ss) * framesPerSec + ff;
  return totalFrames / f;
}

export function dbToLinearGain(db: number): number {
  if (!Number.isFinite(db) || db <= -60) return 0;
  return Math.pow(10, db / 20);
}

export function linearGainToDb(gain: number): number {
  if (!Number.isFinite(gain) || gain <= 0.001) return -60;
  return Math.max(-60, 20 * Math.log10(gain));
}

export interface EdgeTrimResult {
  startTime: Seconds;
  duration: Seconds;
  sourceIn?: Seconds;
  sourceOut?: Seconds;
}

export function computeEdgeTrim(
  clip: Clip,
  edge: "left" | "right",
  newBoundarySec: Seconds,
  fps: number,
  assetDurationSec = Infinity,
): EdgeTrimResult {
  const f = safeFps(fps);
  const minDuration = 1 / f;
  const timelineEnd = clip.startTime + clip.duration;

  if (clip.kind !== "video" && clip.kind !== "audio") {
    if (edge === "left") {
      const maxStart = Math.max(0, timelineEnd - minDuration);
      const snapped = snapToFrame(newBoundarySec, f);
      const startTime = clamp(snapped, 0, maxStart);
      const duration = Math.max(minDuration, timelineEnd - startTime);
      return { startTime, duration };
    }
    const minEnd = clip.startTime + minDuration;
    const snapped = snapToFrame(newBoundarySec, f);
    const end = Math.max(minEnd, snapped);
    return {
      startTime: clip.startTime,
      duration: end - clip.startTime,
    };
  }

  const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
  const safeAssetDur =
    Number.isFinite(assetDurationSec) && assetDurationSec > 0
      ? assetDurationSec
      : Infinity;

  if (!clip.reversed) {
    if (edge === "left") {
      const minStart = Math.max(0, clip.startTime - clip.sourceIn / speed);
      const maxStart = Math.max(minStart, timelineEnd - minDuration);
      const snapped = snapToFrame(newBoundarySec, f);
      const clampedStart = clamp(snapped, minStart, maxStart);
      const deltaTimeline = clampedStart - clip.startTime;
      const newSourceIn = clamp(
        clip.sourceIn + deltaTimeline * speed,
        0,
        Math.max(0, clip.sourceOut - minDuration * speed),
      );
      const duration = Math.max(minDuration, (clip.sourceOut - newSourceIn) / speed);
      const startTime = Math.max(0, timelineEnd - duration);
      return {
        startTime,
        duration,
        sourceIn: newSourceIn,
        sourceOut: clip.sourceOut,
      };
    }

    const minEnd = clip.startTime + minDuration;
    const maxEnd = Number.isFinite(safeAssetDur)
      ? Math.max(minEnd, clip.startTime + (safeAssetDur - clip.sourceIn) / speed)
      : Infinity;
    const snapped = snapToFrame(newBoundarySec, f);
    const clampedEnd = clamp(snapped, minEnd, maxEnd);
    const rawDuration = clampedEnd - clip.startTime;
    const minSourceOut = clip.sourceIn + minDuration * speed;
    const maxSourceOut = Number.isFinite(safeAssetDur)
      ? Math.max(minSourceOut, safeAssetDur)
      : Infinity;
    const newSourceOut = clamp(
      clip.sourceIn + rawDuration * speed,
      minSourceOut,
      maxSourceOut,
    );
    const duration = Math.max(minDuration, (newSourceOut - clip.sourceIn) / speed);
    return {
      startTime: clip.startTime,
      duration,
      sourceIn: clip.sourceIn,
      sourceOut: newSourceOut,
    };
  }

  // Reversed playback: timeline start aligns with sourceOut, timeline end aligns with sourceIn
  if (edge === "left") {
    const maxExtendLeft = Number.isFinite(safeAssetDur)
      ? Math.max(0, (safeAssetDur - clip.sourceOut) / speed)
      : Infinity;
    const minStart = Number.isFinite(maxExtendLeft)
      ? Math.max(0, clip.startTime - maxExtendLeft)
      : 0;
    const maxStart = Math.max(minStart, timelineEnd - minDuration);
    const snapped = snapToFrame(newBoundarySec, f);
    const clampedStart = clamp(snapped, minStart, maxStart);
    const deltaTimeline = clampedStart - clip.startTime;
    const minSourceOut = clip.sourceIn + minDuration * speed;
    const maxSourceOut = Number.isFinite(safeAssetDur)
      ? Math.max(minSourceOut, safeAssetDur)
      : Infinity;
    const newSourceOut = clamp(
      clip.sourceOut - deltaTimeline * speed,
      minSourceOut,
      maxSourceOut,
    );
    const duration = Math.max(minDuration, (newSourceOut - clip.sourceIn) / speed);
    const startTime = Math.max(0, timelineEnd - duration);
    return {
      startTime,
      duration,
      sourceIn: clip.sourceIn,
      sourceOut: newSourceOut,
    };
  }

  const minEnd = clip.startTime + minDuration;
  const maxEnd = Math.max(minEnd, timelineEnd + clip.sourceIn / speed);
  const snapped = snapToFrame(newBoundarySec, f);
  const clampedEnd = clamp(snapped, minEnd, maxEnd);
  const rawDuration = clampedEnd - clip.startTime;
  const newSourceIn = clamp(
    clip.sourceOut - rawDuration * speed,
    0,
    Math.max(0, clip.sourceOut - minDuration * speed),
  );
  const duration = Math.max(minDuration, (clip.sourceOut - newSourceIn) / speed);
  return {
    startTime: clip.startTime,
    duration,
    sourceIn: newSourceIn,
    sourceOut: clip.sourceOut,
  };
}

function splitKeyframesAt(
  keyframes: KeyframeMap,
  localSplit: Seconds,
): { left: KeyframeMap; right: KeyframeMap } {
  const left: KeyframeMap = {};
  const right: KeyframeMap = {};
  const eps = 1e-6;

  for (const prop of Object.keys(keyframes) as AnimatableProperty[]) {
    const raw = keyframes[prop];
    if (!raw || raw.length === 0) continue;
    const sorted = sortKeyframes(raw);

    const exact = sorted.find((kf) => Math.abs(kf.localTime - localSplit) <= eps);
    const before = sorted.filter((kf) => kf.localTime < localSplit - eps);
    const after = sorted.filter((kf) => kf.localTime > localSplit + eps);

    const leftList: Keyframe[] = [...before];
    const rightList: Keyframe[] = [];

    if (exact) {
      leftList.push({ ...exact, localTime: localSplit });
      rightList.push({
        ...exact,
        id: `${exact.id}_r`,
        localTime: 0,
      });
    } else if (before.length > 0 && after.length > 0) {
      const boundaryVal = evaluateKeyframeChannel(sorted, localSplit, 0);
      const prevKf = before[before.length - 1];
      leftList.push({
        id: `kf_split_l_${prop}_${Math.round(localSplit * 1000)}`,
        localTime: localSplit,
        value: boundaryVal,
        easing: prevKf.easing,
      });
      rightList.push({
        id: `kf_split_r_${prop}_${Math.round(localSplit * 1000)}`,
        localTime: 0,
        value: boundaryVal,
        easing: prevKf.easing,
      });
    } else if (before.length > 0) {
      const prevKf = before[before.length - 1];
      rightList.push({
        id: `kf_split_r_${prop}_${Math.round(localSplit * 1000)}`,
        localTime: 0,
        value: prevKf.value,
        easing: prevKf.easing,
      });
    } else if (after.length > 0) {
      const firstKf = after[0];
      leftList.push({
        id: `kf_split_l_${prop}_${Math.round(localSplit * 1000)}`,
        localTime: localSplit,
        value: firstKf.value,
        easing: firstKf.easing,
      });
    }

    for (const kf of after) {
      rightList.push({
        ...kf,
        localTime: Math.max(0, kf.localTime - localSplit),
      });
    }

    if (leftList.length > 0) left[prop] = leftList;
    if (rightList.length > 0) right[prop] = rightList;
  }

  return { left, right };
}

export function computeSplitClip<T extends Clip>(
  clip: T,
  splitTimeSec: Seconds,
  fps: number,
  rightId = `${clip.id}_split_${Math.random().toString(36).slice(2, 7)}`,
): { left: T; right: T } | null {
  const f = safeFps(fps);
  const minDuration = 1 / f;
  const splitAt = snapToFrame(splitTimeSec, f);
  const clipEnd = clip.startTime + clip.duration;

  if (
    splitAt < clip.startTime + minDuration - 1e-6 ||
    splitAt > clipEnd - minDuration + 1e-6
  ) {
    return null;
  }

  const leftDuration = splitAt - clip.startTime;
  const rightDuration = clipEnd - splitAt;
  if (leftDuration < minDuration - 1e-6 || rightDuration < minDuration - 1e-6) {
    return null;
  }

  const { left: leftKf, right: rightKf } = splitKeyframesAt(clip.keyframes, leftDuration);

  if (clip.kind === "video" || clip.kind === "audio") {
    const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
    const sourceSpan = leftDuration * speed;

    let leftSourceIn: Seconds;
    let leftSourceOut: Seconds;
    let rightSourceIn: Seconds;
    let rightSourceOut: Seconds;

    if (!clip.reversed) {
      leftSourceIn = clip.sourceIn;
      leftSourceOut = Math.min(clip.sourceOut, clip.sourceIn + sourceSpan);
      rightSourceIn = leftSourceOut;
      rightSourceOut = clip.sourceOut;
    } else {
      leftSourceOut = clip.sourceOut;
      leftSourceIn = Math.max(clip.sourceIn, clip.sourceOut - sourceSpan);
      rightSourceIn = clip.sourceIn;
      rightSourceOut = leftSourceIn;
    }

    const left = {
      ...clip,
      duration: leftDuration,
      sourceIn: leftSourceIn,
      sourceOut: leftSourceOut,
      keyframes: leftKf,
    } as T;

    const right = {
      ...clip,
      id: rightId,
      startTime: splitAt,
      duration: rightDuration,
      sourceIn: rightSourceIn,
      sourceOut: rightSourceOut,
      keyframes: rightKf,
    } as T;

    return { left, right };
  }

  const left = {
    ...clip,
    duration: leftDuration,
    keyframes: leftKf,
  } as T;

  const right = {
    ...clip,
    id: rightId,
    startTime: splitAt,
    duration: rightDuration,
    keyframes: rightKf,
  } as T;

  return { left, right };
}

export function computeSlipEdit(
  clip: VideoClip | AudioClip,
  deltaSourceSec: Seconds,
  assetDurationSec: Seconds,
): { sourceIn: Seconds; sourceOut: Seconds } {
  const span = Math.max(0, clip.sourceOut - clip.sourceIn);
  const maxStart = Number.isFinite(assetDurationSec)
    ? Math.max(0, assetDurationSec - span)
    : Infinity;
  const newSourceIn = clamp(clip.sourceIn + deltaSourceSec, 0, maxStart);
  return {
    sourceIn: newSourceIn,
    sourceOut: newSourceIn + span,
  };
}

export function computeSnappingCandidates(
  project: ProjectState,
  viewport: TimelineViewportState,
  excludeClipIds: readonly string[] = [],
): number[] {
  const excluded = new Set(excludeClipIds);
  const points = new Set<number>([0]);

  if (Number.isFinite(viewport.playheadSec) && viewport.playheadSec >= 0) {
    points.add(viewport.playheadSec);
  }
  if (viewport.inPointSec !== null && viewport.inPointSec >= 0) {
    points.add(viewport.inPointSec);
  }
  if (viewport.outPointSec !== null && viewport.outPointSec >= 0) {
    points.add(viewport.outPointSec);
  }

  for (const marker of project.markers) {
    if (marker.timeSec >= 0) points.add(marker.timeSec);
  }

  for (const clip of Object.values(project.clips)) {
    if (excluded.has(clip.id)) continue;
    points.add(clip.startTime);
    points.add(clip.startTime + clip.duration);
  }

  return Array.from(points).sort((a, b) => a - b);
}

export function snapTimeToCandidates(
  timeSec: Seconds,
  candidates: readonly number[],
  pps: number,
  tolerancePx = 8,
): { snappedTime: Seconds; snapped: boolean; guideSec: number | null } {
  const toleranceSec = pps > 0 ? tolerancePx / pps : 0;
  let best: number | null = null;
  let bestDist = toleranceSec;

  for (const cand of candidates) {
    const dist = Math.abs(cand - timeSec);
    if (dist <= bestDist) {
      bestDist = dist;
      best = cand;
    }
  }

  if (best === null) {
    return { snappedTime: timeSec, snapped: false, guideSec: null };
  }
  return { snappedTime: best, snapped: true, guideSec: best };
}

export function clampTransitionDuration(
  dur: Seconds,
  leftClip: Clip,
  rightClip: Clip,
): Seconds {
  const maxAllowed = 0.45 * Math.min(leftClip.duration, rightClip.duration);
  if (maxAllowed <= 0) return 0;
  const minAllowed = Math.min(0.05, maxAllowed);
  return clamp(dur, minAllowed, maxAllowed);
}

export function computeProjectDuration(project: ProjectState): Seconds {
  let maxEnd = 0;
  for (const clip of Object.values(project.clips)) {
    const end = clip.startTime + clip.duration;
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

export function resolveAspectDimensions(
  aspect: StudioAspectRatio,
  srcW: number,
  srcH: number,
): { width: number; height: number } {
  switch (aspect) {
    case "16:9":
      return { width: 1920, height: 1080 };
    case "9:16":
      return { width: 1080, height: 1920 };
    case "1:1":
      return { width: 1080, height: 1080 };
    case "4:5":
      return { width: 1080, height: 1350 };
    case "4:3":
      return { width: 1440, height: 1080 };
    case "original":
    default:
      return {
        width: toEvenDimension(srcW, 1920),
        height: toEvenDimension(srcH, 1080),
      };
  }
}
