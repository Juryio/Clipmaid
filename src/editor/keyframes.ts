import type {
  AnimatableProperty,
  AudioClip,
  Clip,
  ClipTransform,
  EasingMode,
  FreezeClip,
  ImageClip,
  Keyframe,
  KeyframeMap,
  Seconds,
  TextClip,
  VideoClip,
} from "./types";

function clamp01(t: number): number {
  if (!Number.isFinite(t)) return 0;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t;
}

function clampRange(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}

function formatExprNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.round(n * 1_000_000) / 1_000_000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

export function evaluateEasing(t: number, easing: EasingMode): number {
  const u = clamp01(t);
  switch (easing) {
    case "linear":
      return u;
    case "ease-in":
      return u * u;
    case "ease-out":
      return 1 - (1 - u) * (1 - u);
    case "ease-in-out":
      return u * u * (3 - 2 * u);
    case "step":
      return u < 1 ? 0 : 1;
    default:
      return u;
  }
}

export function sortKeyframes(keyframes: readonly Keyframe[]): Keyframe[] {
  return [...keyframes].sort((a, b) => {
    const ta = Number.isFinite(a.localTime) ? a.localTime : Number.POSITIVE_INFINITY;
    const tb = Number.isFinite(b.localTime) ? b.localTime : Number.POSITIVE_INFINITY;
    return ta - tb;
  });
}

export function evaluateKeyframeChannel(
  keyframes: readonly Keyframe[] | undefined,
  localTime: Seconds,
  fallbackValue: number,
): number {
  const safeFallback = Number.isFinite(fallbackValue) ? fallbackValue : 0;
  if (!keyframes || keyframes.length === 0 || !Number.isFinite(localTime)) {
    return safeFallback;
  }
  const finite = keyframes.filter(
    (kf) => Number.isFinite(kf.localTime) && Number.isFinite(kf.value),
  );
  if (finite.length === 0) return safeFallback;

  const sorted = sortKeyframes(finite);
  if (localTime <= sorted[0].localTime) return sorted[0].value;
  const last = sorted[sorted.length - 1];
  if (localTime >= last.localTime) return last.value;

  for (let i = 0; i < sorted.length - 1; i++) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (localTime >= k0.localTime && localTime <= k1.localTime) {
      const span = k1.localTime - k0.localTime;
      if (span <= 1e-9) return k1.value;
      const ratio = (localTime - k0.localTime) / span;
      const eased = evaluateEasing(ratio, k0.easing);
      const interpolated = k0.value + (k1.value - k0.value) * eased;
      return Number.isFinite(interpolated) ? interpolated : safeFallback;
    }
  }

  return last.value;
}

export function evaluateClipTransform(
  clip: VideoClip | ImageClip | FreezeClip | TextClip,
  localTime: Seconds,
): ClipTransform {
  const kf = clip.keyframes;
  const base = clip.transform;
  return {
    ...base,
    positionX: evaluateKeyframeChannel(kf.positionX, localTime, base.positionX),
    positionY: evaluateKeyframeChannel(kf.positionY, localTime, base.positionY),
    scaleX: evaluateKeyframeChannel(kf.scaleX, localTime, base.scaleX),
    scaleY: evaluateKeyframeChannel(kf.scaleY, localTime, base.scaleY),
    rotation: evaluateKeyframeChannel(kf.rotation, localTime, base.rotation),
    opacity: clampRange(evaluateKeyframeChannel(kf.opacity, localTime, base.opacity), 0, 100),
    crop: { ...base.crop },
  };
}

export function evaluateClipVolumeDb(
  clip: VideoClip | AudioClip,
  localTime: Seconds,
): number {
  return clampRange(
    evaluateKeyframeChannel(clip.keyframes.volumeDb, localTime, clip.audio.volumeDb),
    -60,
    20,
  );
}

export function hasKeyframeAt(
  clip: Clip,
  prop: AnimatableProperty,
  localTime: Seconds,
  epsilon = 0.02,
): boolean {
  if (!Number.isFinite(localTime)) return false;
  const list = clip.keyframes[prop];
  if (!list || list.length === 0) return false;
  const eps = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : 0.02;
  return list.some((kf) => Number.isFinite(kf.localTime) && Math.abs(kf.localTime - localTime) <= eps);
}

export function upsertKeyframe<T extends Clip>(
  clip: T,
  prop: AnimatableProperty,
  localTime: Seconds,
  value: number,
  easing: EasingMode = "linear",
  epsilon = 0.02,
): T {
  if (!Number.isFinite(localTime) || !Number.isFinite(value)) return clip;
  const maxDur = Number.isFinite(clip.duration) ? Math.max(0, clip.duration) : 0;
  const clampedTime = clampRange(localTime, 0, maxDur);
  const eps = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : 0.02;
  const existing = clip.keyframes[prop] ?? [];
  const idx = existing.findIndex(
    (kf) => Number.isFinite(kf.localTime) && Math.abs(kf.localTime - clampedTime) <= eps,
  );

  let nextList: Keyframe[];
  if (idx >= 0) {
    nextList = existing.map((kf, i) =>
      i === idx ? { ...kf, localTime: clampedTime, value, easing } : kf,
    );
  } else {
    const id = `kf_${prop}_${Math.round(clampedTime * 1000)}_${Math.random().toString(36).slice(2, 7)}`;
    nextList = [...existing, { id, localTime: clampedTime, value, easing }];
  }

  const nextKeyframes: KeyframeMap = {
    ...clip.keyframes,
    [prop]: sortKeyframes(nextList),
  };

  return {
    ...clip,
    keyframes: nextKeyframes,
  };
}

export function removeKeyframe<T extends Clip>(
  clip: T,
  prop: AnimatableProperty,
  localTime: Seconds,
  epsilon = 0.02,
): T {
  if (!Number.isFinite(localTime)) return clip;
  const existing = clip.keyframes[prop];
  if (!existing || existing.length === 0) return clip;
  const eps = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : 0.02;

  const filtered = existing.filter(
    (kf) => !Number.isFinite(kf.localTime) || Math.abs(kf.localTime - localTime) > eps,
  );
  if (filtered.length === existing.length) return clip;

  const nextKeyframes: KeyframeMap = { ...clip.keyframes };
  if (filtered.length === 0) {
    delete nextKeyframes[prop];
  } else {
    nextKeyframes[prop] = filtered;
  }

  return {
    ...clip,
    keyframes: nextKeyframes,
  };
}

export function compileKeyframeFfmpegExpr(
  keyframes: readonly Keyframe[] | undefined,
  fallbackValue: number,
  clipDuration: Seconds,
): string {
  if (!keyframes || keyframes.length === 0) {
    return formatExprNum(fallbackValue);
  }

  const maxDur = Number.isFinite(clipDuration) ? Math.max(0, clipDuration) : 0;
  const finite = keyframes.filter(
    (kf) => Number.isFinite(kf.localTime) && Number.isFinite(kf.value),
  );
  if (finite.length === 0) {
    return formatExprNum(fallbackValue);
  }
  const sorted = sortKeyframes(finite).map((kf) => ({
    ...kf,
    localTime: clampRange(kf.localTime, 0, maxDur),
  }));

  if (sorted.length === 1) {
    return formatExprNum(sorted[0].value);
  }

  let tail = formatExprNum(sorted[sorted.length - 1].value);

  for (let i = sorted.length - 2; i >= 0; i--) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    const t0 = formatExprNum(k0.localTime);
    const t1 = formatExprNum(k1.localTime);
    const dt = k1.localTime - k0.localTime;
    const v0 = formatExprNum(k0.value);
    const v1 = formatExprNum(k1.value);

    let segExpr: string;
    if (dt <= 1e-6) {
      segExpr = v1;
    } else {
      const dtStr = formatExprNum(dt);
      const u = `((t-${t0})/${dtStr})`;
      const dv = formatExprNum(k1.value - k0.value);

      switch (k0.easing) {
        case "linear":
          segExpr = `(${v0}+${dv}*${u})`;
          break;
        case "ease-in":
          segExpr = `(${v0}+${dv}*pow(${u},2))`;
          break;
        case "ease-out":
          segExpr = `(${v0}+${dv}*(1-pow(1-${u},2)))`;
          break;
        case "ease-in-out":
          segExpr = `(${v0}+${dv}*(pow(${u},2)*(3-2*${u})))`;
          break;
        case "step":
          segExpr = `if(lt(t,${t1}),${v0},${v1})`;
          break;
        default:
          segExpr = `(${v0}+${dv}*${u})`;
          break;
      }
    }

    tail = `if(between(t,${t0},${t1}),${segExpr},${tail})`;
  }

  const firstTime = formatExprNum(sorted[0].localTime);
  const firstVal = formatExprNum(sorted[0].value);
  return `if(lt(t,${firstTime}),${firstVal},${tail})`;
}
