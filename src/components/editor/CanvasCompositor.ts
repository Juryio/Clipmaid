import { evaluateClipTransform } from "../../editor/keyframes";
import { clampTransitionDuration } from "../../editor/math";
import type {
  AdjustmentClip,
  Clip,
  ClipAdjustments,
  ClipTransform,
  FreezeClip,
  ImageClip,
  ProjectState,
  StudioFilterPresetId,
  StudioTransitionType,
  TextClip,
  TextStyle,
  Track,
  Transition,
  VideoClip,
} from "../../editor/types";

export type DrawableVisualSource =
  | HTMLVideoElement
  | HTMLImageElement
  | ImageBitmap
  | HTMLCanvasElement
  | OffscreenCanvas;

export interface MediaSourceResolution {
  source: DrawableVisualSource;
  sourceWidth: number;
  sourceHeight: number;
}

export interface MediaFrameResolver {
  getFrameForClip(
    clip: VideoClip | ImageClip | FreezeClip,
    localTimeSec: number,
  ): MediaSourceResolution | null;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface ClipBoundingBox {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  rotationDeg: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
  corners: [Point2D, Point2D, Point2D, Point2D];
}

export interface CompositeFrameOptions {
  /** Optional clip ID to exclude (e.g., while inline text editing in DOM) */
  hiddenClipId?: string | null;
}

interface FilterCoefficients {
  brightness: number;
  contrast: number;
  saturate: number;
  sepia: number;
  grayscale: number;
  hueRotateDeg: number;
}

const NEUTRAL_FILTER: FilterCoefficients = {
  brightness: 1,
  contrast: 1,
  saturate: 1,
  sepia: 0,
  grayscale: 0,
  hueRotateDeg: 0,
};

const PRESET_FILTERS: Record<StudioFilterPresetId, FilterCoefficients> = {
  none: { ...NEUTRAL_FILTER },
  cinematic: {
    brightness: 0.97,
    contrast: 1.16,
    saturate: 0.88,
    sepia: 0.08,
    grayscale: 0,
    hueRotateDeg: 0,
  },
  vivid: {
    brightness: 1.02,
    contrast: 1.12,
    saturate: 1.38,
    sepia: 0,
    grayscale: 0,
    hueRotateDeg: 0,
  },
  warm: {
    brightness: 1.02,
    contrast: 1.05,
    saturate: 1.15,
    sepia: 0.18,
    grayscale: 0,
    hueRotateDeg: 0,
  },
  cool: {
    brightness: 1.0,
    contrast: 1.06,
    saturate: 0.96,
    sepia: 0,
    grayscale: 0,
    hueRotateDeg: -10,
  },
  bw: {
    brightness: 1.0,
    contrast: 1.15,
    saturate: 1.0,
    sepia: 0,
    grayscale: 1.0,
    hueRotateDeg: 0,
  },
  vintage: {
    brightness: 1.04,
    contrast: 0.92,
    saturate: 0.72,
    sepia: 0.28,
    grayscale: 0,
    hueRotateDeg: 0,
  },
  crisp: {
    brightness: 1.0,
    contrast: 1.22,
    saturate: 1.12,
    sepia: 0,
    grayscale: 0,
    hueRotateDeg: 0,
  },
};

function clamp(v: number, min: number, max: number): number {
  const hi = Math.max(min, max);
  if (!Number.isFinite(v)) return min;
  if (v <= min) return min;
  if (v >= hi) return hi;
  return v;
}

function clampNormalizedCrop(crop: ClipTransform["crop"]): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const x = clamp(crop.x, 0, 0.99);
  const y = clamp(crop.y, 0, 0.99);
  const width = clamp(crop.width, 0.01, 1 - x);
  const height = clamp(crop.height, 0.01, 1 - y);
  return { x, y, width, height };
}

function easeOutCubic(t: number): number {
  const inv = 1 - clamp(t, 0, 1);
  return 1 - inv * inv * inv;
}

export function computeContainedSize(
  sourceW: number,
  sourceH: number,
  canvasW: number,
  canvasH: number,
): { width: number; height: number } {
  if (sourceW <= 0 || sourceH <= 0 || canvasW <= 0 || canvasH <= 0) {
    return { width: canvasW, height: canvasH };
  }
  const srcAspect = sourceW / sourceH;
  const dstAspect = canvasW / canvasH;
  if (srcAspect > dstAspect) {
    return { width: canvasW, height: canvasW / srcAspect };
  }
  return { width: canvasH * srcAspect, height: canvasH };
}

export function buildCanvasCssFilter(adjustments: ClipAdjustments): string {
  const preset = PRESET_FILTERS[adjustments.filterPreset] ?? NEUTRAL_FILTER;
  const intensity = clamp(adjustments.filterIntensity, 0, 100) / 100;

  const pBright = 1 + (preset.brightness - 1) * intensity;
  const pContrast = 1 + (preset.contrast - 1) * intensity;
  const pSat = 1 + (preset.saturate - 1) * intensity;
  const pSepia = preset.sepia * intensity;
  const pGray = preset.grayscale * intensity;
  const pHue = preset.hueRotateDeg * intensity;

  const adjBright = clamp(1 + adjustments.brightness / 100, 0, 3);
  const adjContrast = clamp(1 + adjustments.contrast / 100, 0, 3);
  const adjSat = clamp(1 + adjustments.saturation / 100, 0, 3);

  const totalBright = pBright * adjBright;
  const totalContrast = pContrast * adjContrast;
  const totalSat = pSat * adjSat;

  const parts: string[] = [];
  if (Math.abs(totalBright - 1) > 0.004) {
    parts.push(`brightness(${totalBright.toFixed(3)})`);
  }
  if (Math.abs(totalContrast - 1) > 0.004) {
    parts.push(`contrast(${totalContrast.toFixed(3)})`);
  }
  if (Math.abs(totalSat - 1) > 0.004) {
    parts.push(`saturate(${totalSat.toFixed(3)})`);
  }
  if (pSepia > 0.004) {
    parts.push(`sepia(${pSepia.toFixed(3)})`);
  }
  if (pGray > 0.004) {
    parts.push(`grayscale(${pGray.toFixed(3)})`);
  }
  if (Math.abs(pHue) > 0.2) {
    parts.push(`hue-rotate(${pHue.toFixed(1)}deg)`);
  }
  return parts.length > 0 ? parts.join(" ") : "none";
}

function drawTemperatureAndVignette(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  adjustments: ClipAdjustments,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (w <= 0 || h <= 0) return;

  const temp = clamp(adjustments.temperature, -50, 50);
  if (Math.abs(temp) >= 0.5) {
    const strength = Math.abs(temp) / 50;
    ctx.save();
    ctx.globalCompositeOperation = "soft-light";
    ctx.globalAlpha = strength * 0.42;
    ctx.fillStyle = temp > 0 ? "#ff9c38" : "#3b8bff";
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  }

  const vignette = clamp(adjustments.vignette, 0, 100);
  if (vignette > 0.5) {
    const strength = vignette / 100;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const innerR = Math.min(w, h) * 0.25;
    const outerR = Math.hypot(w / 2, h / 2);
    if (outerR > innerR) {
      ctx.save();
      const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(1, `rgba(0,0,0,${(strength * 0.85).toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, w, h);
      ctx.restore();
    }
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, "");
  let r = 0;
  let g = 0;
  let b = 0;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16) || 0;
    g = parseInt(clean[1] + clean[1], 16) || 0;
    b = parseInt(clean[2] + clean[2], 16) || 0;
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16) || 0;
    g = parseInt(clean.slice(2, 4), 16) || 0;
    b = parseInt(clean.slice(4, 6), 16) || 0;
  }
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function buildFontString(style: TextStyle, scaledFontSize: number): string {
  const weight = style.bold ? "700" : "400";
  const italic = style.italic ? "italic " : "";
  return `${italic}${weight} ${Math.max(1, scaledFontSize).toFixed(2)}px "${style.fontFamily}", sans-serif`;
}

export interface TextLayoutMetrics {
  lines: string[];
  fontSizePx: number;
  lineHeightPx: number;
  textBlockWidth: number;
  textBlockHeight: number;
  padPx: number;
  boxWidth: number;
  boxHeight: number;
  lineWidths: number[];
  font: string;
}

export function measureTextLayerMetrics(
  ctx: Pick<CanvasRenderingContext2D, "font" | "measureText">,
  style: TextStyle,
  canvasH: number,
): TextLayoutMetrics {
  const uiScale = canvasH > 0 ? canvasH / 1080 : 1;
  const fontSizePx = Math.max(8, style.fontSize * uiScale);
  const lineHeightPx = fontSizePx * 1.24;
  const padPx = Math.max(0, style.bgPadding * uiScale);
  const font = buildFontString(style, fontSizePx);

  ctx.font = font;
  const rawLines = style.content.length > 0 ? style.content.split(/\r?\n/) : [""];
  const lineWidths = rawLines.map((line) => {
    const metrics = ctx.measureText(line.length > 0 ? line : " ");
    return Math.max(line.length > 0 ? metrics.width : fontSizePx * 0.4, 4);
  });

  const textBlockWidth = lineWidths.reduce((max, w) => Math.max(max, w), 0);
  const textBlockHeight = rawLines.length * lineHeightPx;
  const boxWidth = textBlockWidth + padPx * 2;
  const boxHeight = textBlockHeight + padPx * 2;

  return {
    lines: rawLines,
    fontSizePx,
    lineHeightPx,
    textBlockWidth,
    textBlockHeight,
    padPx,
    boxWidth,
    boxHeight,
    lineWidths,
    font,
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = clamp(radius, 0, Math.min(w, h) / 2);
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function evaluateTextAnimationOffsets(
  clip: TextClip,
  localTimeSec: number,
  canvasH: number,
): { alpha: number; offsetY: number; scale: number } {
  const uiScale = canvasH > 0 ? canvasH / 1080 : 1;
  const { style, duration } = clip;
  let alpha = 1;
  let offsetY = 0;
  let scale = 1;

  if (style.inAnimation !== "none" && style.inDurationSec > 0 && localTimeSec < style.inDurationSec) {
    const progress = clamp(localTimeSec / style.inDurationSec, 0, 1);
    const eased = easeOutCubic(progress);
    switch (style.inAnimation) {
      case "fade":
        alpha *= eased;
        break;
      case "slide-up":
        alpha *= clamp(progress * 2, 0, 1);
        offsetY += (1 - eased) * 64 * uiScale;
        break;
      case "slide-down":
        alpha *= clamp(progress * 2, 0, 1);
        offsetY -= (1 - eased) * 64 * uiScale;
        break;
      case "scale-up":
        alpha *= clamp(progress * 2, 0, 1);
        scale *= 0.6 + 0.4 * eased;
        break;
    }
  }

  const outStart = duration - style.outDurationSec;
  if (
    style.outAnimation !== "none" &&
    style.outDurationSec > 0 &&
    localTimeSec > outStart
  ) {
    const remaining = clamp((duration - localTimeSec) / style.outDurationSec, 0, 1);
    const eased = easeOutCubic(remaining);
    switch (style.outAnimation) {
      case "fade":
        alpha *= eased;
        break;
      case "slide-up":
        alpha *= clamp(remaining * 2, 0, 1);
        offsetY -= (1 - eased) * 64 * uiScale;
        break;
      case "slide-down":
        alpha *= clamp(remaining * 2, 0, 1);
        offsetY += (1 - eased) * 64 * uiScale;
        break;
      case "scale-up":
        alpha *= clamp(remaining * 2, 0, 1);
        scale *= 0.6 + 0.4 * eased;
        break;
    }
  }

  return { alpha, offsetY, scale };
}

/**
 * Shared Canvas2D text renderer used identically by live Player preview
 * and exportBuilder PNG rasterization for 100% WYSIWYG parity.
 */
export function renderTextLayerToContext(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  clip: TextClip,
  localTimeSec: number,
  canvasW: number,
  canvasH: number,
): void {
  const uiScale = canvasH > 0 ? canvasH / 1080 : 1;
  const evalTransform = evaluateClipTransform(clip, localTimeSec);
  const anim = evaluateTextAnimationOffsets(clip, localTimeSec, canvasH);
  const effectiveAlpha = clamp((evalTransform.opacity / 100) * anim.alpha, 0, 1);
  if (effectiveAlpha <= 0.001) return;

  const { style } = clip;
  const metrics = measureTextLayerMetrics(ctx, style, canvasH);

  ctx.save();
  ctx.globalAlpha *= effectiveAlpha;
  ctx.translate(
    canvasW / 2 + evalTransform.positionX,
    canvasH / 2 + evalTransform.positionY + anim.offsetY,
  );
  if (Math.abs(evalTransform.rotation) > 0.001) {
    ctx.rotate((evalTransform.rotation * Math.PI) / 180);
  }
  const sx = (evalTransform.scaleX / 100) * anim.scale * (evalTransform.flipH ? -1 : 1);
  const sy = (evalTransform.scaleY / 100) * anim.scale * (evalTransform.flipV ? -1 : 1);
  ctx.scale(sx, sy);

  // Background rounded box
  if (style.bgOpacity > 0.005 && metrics.boxWidth > 0 && metrics.boxHeight > 0) {
    ctx.save();
    ctx.fillStyle = hexToRgba(style.bgColor, style.bgOpacity);
    drawRoundedRectPath(
      ctx,
      -metrics.boxWidth / 2,
      -metrics.boxHeight / 2,
      metrics.boxWidth,
      metrics.boxHeight,
      style.bgRadius * uiScale,
    );
    ctx.fill();
    ctx.restore();
  }

  ctx.font = metrics.font;
  ctx.textBaseline = "middle";
  ctx.textAlign = style.align;

  const strokeWidthPx = Math.max(0, style.outlineWidth * uiScale);
  const startY = -metrics.textBlockHeight / 2 + metrics.lineHeightPx / 2;
  let anchorX = 0;
  if (style.align === "left") {
    anchorX = -metrics.textBlockWidth / 2;
  } else if (style.align === "right") {
    anchorX = metrics.textBlockWidth / 2;
  }

  if (style.shadowBlur > 0 || style.shadowOffsetX !== 0 || style.shadowOffsetY !== 0) {
    ctx.shadowColor = style.shadowColor || "rgba(0,0,0,0.65)";
    ctx.shadowBlur = Math.max(0, style.shadowBlur * uiScale);
    ctx.shadowOffsetX = style.shadowOffsetX * uiScale;
    ctx.shadowOffsetY = style.shadowOffsetY * uiScale;
  }

  for (let i = 0; i < metrics.lines.length; i++) {
    const line = metrics.lines[i];
    const y = startY + i * metrics.lineHeightPx;

    if (strokeWidthPx > 0.1) {
      ctx.save();
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.lineWidth = strokeWidthPx * 2;
      ctx.strokeStyle = style.outlineColor || "#000000";
      ctx.strokeText(line, anchorX, y);
      ctx.restore();
    }

    ctx.fillStyle = style.color || "#FFFFFF";
    ctx.fillText(line, anchorX, y);
  }

  ctx.restore();
}

let sharedMeasureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

function getMeasureContext(): Pick<CanvasRenderingContext2D, "font" | "measureText"> {
  if (sharedMeasureCtx) return sharedMeasureCtx;
  if (typeof OffscreenCanvas !== "undefined") {
    const c = new OffscreenCanvas(16, 16);
    const ctx = c.getContext("2d");
    if (ctx) {
      sharedMeasureCtx = ctx;
      return ctx;
    }
  }
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d");
    if (ctx) {
      sharedMeasureCtx = ctx;
      return ctx;
    }
  }
  return {
    font: "",
    measureText: (text: string) => ({ width: text.length * 18 }) as TextMetrics,
  };
}

/**
 * Computes exact transformed bounding box and 4 corner coordinates in canvas pixel space
 * for interactive TransformOverlay handles & alignment snap guides.
 */
export function computeClipBoundingBox(
  clip: VideoClip | ImageClip | FreezeClip | TextClip,
  localTimeSec: number,
  canvasW: number,
  canvasH: number,
  sourceWidth = canvasW,
  sourceHeight = canvasH,
): ClipBoundingBox {
  const t = evaluateClipTransform(clip, localTimeSec);
  let baseW: number;
  let baseH: number;

  if (clip.kind === "text") {
    const metrics = measureTextLayerMetrics(getMeasureContext(), clip.style, canvasH);
    baseW = Math.max(24, metrics.boxWidth);
    baseH = Math.max(24, metrics.boxHeight);
  } else {
    const crop = clampNormalizedCrop(t.crop);
    const croppedW = Math.max(1, sourceWidth * crop.width);
    const croppedH = Math.max(1, sourceHeight * crop.height);
    const contained = computeContainedSize(croppedW, croppedH, canvasW, canvasH);
    baseW = contained.width;
    baseH = contained.height;
  }

  const width = Math.abs(baseW * (t.scaleX / 100));
  const height = Math.abs(baseH * (t.scaleY / 100));
  const centerX = canvasW / 2 + t.positionX;
  const centerY = canvasH / 2 + t.positionY;

  const rad = (t.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = width / 2;
  const hh = height / 2;

  const rotatePt = (lx: number, ly: number): Point2D => ({
    x: centerX + lx * cos - ly * sin,
    y: centerY + lx * sin + ly * cos,
  });

  return {
    centerX,
    centerY,
    width,
    height,
    rotationDeg: t.rotation,
    scaleX: t.scaleX,
    scaleY: t.scaleY,
    opacity: t.opacity,
    corners: [
      rotatePt(-hw, -hh),
      rotatePt(hw, -hh),
      rotatePt(hw, hh),
      rotatePt(-hw, hh),
    ],
  };
}

function createScratchCanvas(
  width: number,
  height: number,
): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== "undefined") {
    const el = document.createElement("canvas");
    el.width = width;
    el.height = height;
    return el;
  }
  return null;
}

function getScratchContext(
  canvas: HTMLCanvasElement | OffscreenCanvas,
): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  return canvas.getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
}

interface ActiveTransitionState {
  transition: Transition;
  leftClip: Clip;
  rightClip: Clip;
  durationSec: number;
  progress: number;
}

function findActiveTransitionForTrack(
  project: ProjectState,
  track: Track,
  playheadSec: number,
): ActiveTransitionState | null {
  const orderedClips = track.clipIds
    .map((id) => project.clips[id])
    .filter((c): c is Clip => Boolean(c) && c.trackId === track.id)
    .sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));

  for (const transition of Object.values(project.transitions)) {
    if (transition.trackId !== track.id) continue;
    const leftClip = project.clips[transition.leftClipId];
    const rightClip = project.clips[transition.rightClipId];
    if (!leftClip || !rightClip) continue;
    if (leftClip.trackId !== track.id || rightClip.trackId !== track.id) continue;

    const leftIdx = orderedClips.findIndex((c) => c.id === leftClip.id);
    if (leftIdx < 0 || leftIdx + 1 >= orderedClips.length) continue;
    if (orderedClips[leftIdx + 1].id !== rightClip.id) continue;

    const seam = leftClip.startTime + leftClip.duration;
    if (Math.abs(rightClip.startTime - seam) > 0.05) continue;

    const clampedDur = clampTransitionDuration(
      transition.durationSec,
      leftClip,
      rightClip,
    );
    if (clampedDur <= 0.001) continue;

    const winStart = seam - clampedDur / 2;
    const winEnd = seam + clampedDur / 2;
    if (playheadSec >= winStart && playheadSec <= winEnd) {
      const progress = clamp((playheadSec - winStart) / clampedDur, 0, 1);
      return {
        transition,
        leftClip,
        rightClip,
        durationSec: clampedDur,
        progress,
      };
    }
  }
  return null;
}

export class CanvasCompositor {
  private scratchA: HTMLCanvasElement | OffscreenCanvas | null = null;
  private scratchB: HTMLCanvasElement | OffscreenCanvas | null = null;
  private scratchAdj: HTMLCanvasElement | OffscreenCanvas | null = null;

  dispose(): void {
    for (const key of ["scratchA", "scratchB", "scratchAdj"] as const) {
      const canvas = this[key];
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
        this[key] = null;
      }
    }
  }

  private ensureScratch(
    slot: "a" | "b" | "adj",
    width: number,
    height: number,
  ): HTMLCanvasElement | OffscreenCanvas | null {
    const key = slot === "a" ? "scratchA" : slot === "b" ? "scratchB" : "scratchAdj";
    let canvas = this[key];
    if (!canvas) {
      canvas = createScratchCanvas(width, height);
      this[key] = canvas;
    } else if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    return canvas;
  }

  private drawVisualClip(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    clip: VideoClip | ImageClip | FreezeClip,
    localTimeSec: number,
    canvasW: number,
    canvasH: number,
    resolver: MediaFrameResolver,
  ): void {
    const resolved = resolver.getFrameForClip(clip, localTimeSec);
    if (!resolved) return;

    const { source, sourceWidth, sourceHeight } = resolved;
    if (sourceWidth <= 0 || sourceHeight <= 0) return;

    const t: ClipTransform = evaluateClipTransform(clip, localTimeSec);
    const alpha = clamp(t.opacity / 100, 0, 1);
    if (alpha <= 0.001) return;

    const crop = clampNormalizedCrop(t.crop);

    const sx = crop.x * sourceWidth;
    const sy = crop.y * sourceHeight;
    const sw = crop.width * sourceWidth;
    const sh = crop.height * sourceHeight;

    const baseSize = computeContainedSize(sw, sh, canvasW, canvasH);
    const drawW = baseSize.width;
    const drawH = baseSize.height;

    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(canvasW / 2 + t.positionX, canvasH / 2 + t.positionY);
    if (Math.abs(t.rotation) > 0.001) {
      ctx.rotate((t.rotation * Math.PI) / 180);
    }
    ctx.scale(
      (t.scaleX / 100) * (t.flipH ? -1 : 1),
      (t.scaleY / 100) * (t.flipV ? -1 : 1),
    );

    const cssFilter = buildCanvasCssFilter(clip.adjustments);
    if (cssFilter !== "none" && "filter" in ctx) {
      ctx.filter = cssFilter;
    }

    ctx.drawImage(source as CanvasImageSource, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);

    if ("filter" in ctx) {
      ctx.filter = "none";
    }

    drawTemperatureAndVignette(ctx, clip.adjustments, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  private renderSingleClipToContext(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    clip: Clip,
    localTimeSec: number,
    canvasW: number,
    canvasH: number,
    resolver: MediaFrameResolver,
  ): void {
    switch (clip.kind) {
      case "video":
      case "image":
      case "freeze":
        this.drawVisualClip(ctx, clip, localTimeSec, canvasW, canvasH, resolver);
        break;
      case "text":
        renderTextLayerToContext(ctx, clip, localTimeSec, canvasW, canvasH);
        break;
      case "adjustment":
        this.applyAdjustmentLayer(ctx, clip, canvasW, canvasH);
        break;
      case "audio":
        break;
    }
  }

  private applyAdjustmentLayer(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    clip: AdjustmentClip,
    canvasW: number,
    canvasH: number,
  ): void {
    const cssFilter = buildCanvasCssFilter(clip.adjustments);
    const hasTemp = Math.abs(clip.adjustments.temperature) >= 0.5;
    const hasVig = clip.adjustments.vignette > 0.5;

    if (cssFilter !== "none") {
      const scratch = this.ensureScratch("adj", canvasW, canvasH);
      const sCtx = scratch ? getScratchContext(scratch) : null;
      if (scratch && sCtx) {
        sCtx.clearRect(0, 0, canvasW, canvasH);
        sCtx.drawImage(ctx.canvas as CanvasImageSource, 0, 0);

        ctx.save();
        ctx.clearRect(0, 0, canvasW, canvasH);
        if ("filter" in ctx) {
          ctx.filter = cssFilter;
        }
        ctx.drawImage(scratch as CanvasImageSource, 0, 0);
        if ("filter" in ctx) {
          ctx.filter = "none";
        }
        ctx.restore();
      }
    }

    if (hasTemp || hasVig) {
      drawTemperatureAndVignette(ctx, clip.adjustments, 0, 0, canvasW, canvasH);
    }
  }

  private renderTransitionPair(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    active: ActiveTransitionState,
    playheadSec: number,
    canvasW: number,
    canvasH: number,
    resolver: MediaFrameResolver,
  ): void {
    const canvasA = this.ensureScratch("a", canvasW, canvasH);
    const canvasB = this.ensureScratch("b", canvasW, canvasH);
    const ctxA = canvasA ? getScratchContext(canvasA) : null;
    const ctxB = canvasB ? getScratchContext(canvasB) : null;
    if (!canvasA || !canvasB || !ctxA || !ctxB) return;

    ctxA.clearRect(0, 0, canvasW, canvasH);
    ctxB.clearRect(0, 0, canvasW, canvasH);

    const leftLocal = clamp(
      playheadSec - active.leftClip.startTime,
      0,
      active.leftClip.duration,
    );
    const rightLocal = clamp(
      playheadSec - active.rightClip.startTime,
      0,
      active.rightClip.duration,
    );

    this.renderSingleClipToContext(ctxA, active.leftClip, leftLocal, canvasW, canvasH, resolver);
    this.renderSingleClipToContext(ctxB, active.rightClip, rightLocal, canvasW, canvasH, resolver);

    const p = active.progress;
    const type: StudioTransitionType = active.transition.type;

    ctx.save();
    switch (type) {
      case "dissolve": {
        // Draw incoming at full opacity, then outgoing at (1 - p) to avoid 25% background bleed at midpoint.
        ctx.globalAlpha = 1;
        ctx.drawImage(canvasB as CanvasImageSource, 0, 0);
        ctx.globalAlpha = 1 - p;
        ctx.drawImage(canvasA as CanvasImageSource, 0, 0);
        break;
      }
      case "fadeblack": {
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, canvasW, canvasH);
        if (p < 0.5) {
          ctx.globalAlpha = 1 - p * 2;
          ctx.drawImage(canvasA as CanvasImageSource, 0, 0);
        } else {
          ctx.globalAlpha = (p - 0.5) * 2;
          ctx.drawImage(canvasB as CanvasImageSource, 0, 0);
        }
        break;
      }
      case "slideleft": {
        ctx.drawImage(canvasA as CanvasImageSource, -p * canvasW, 0);
        ctx.drawImage(canvasB as CanvasImageSource, (1 - p) * canvasW, 0);
        break;
      }
      case "slideright": {
        ctx.drawImage(canvasA as CanvasImageSource, p * canvasW, 0);
        ctx.drawImage(canvasB as CanvasImageSource, -(1 - p) * canvasW, 0);
        break;
      }
      case "slideup": {
        ctx.drawImage(canvasA as CanvasImageSource, 0, -p * canvasH);
        ctx.drawImage(canvasB as CanvasImageSource, 0, (1 - p) * canvasH);
        break;
      }
      case "slidedown": {
        ctx.drawImage(canvasA as CanvasImageSource, 0, p * canvasH);
        ctx.drawImage(canvasB as CanvasImageSource, 0, -(1 - p) * canvasH);
        break;
      }
      case "zoomin": {
        const scaleA = 1 + 0.35 * p;
        ctx.save();
        ctx.globalAlpha = 1 - p;
        ctx.translate(canvasW / 2, canvasH / 2);
        ctx.scale(scaleA, scaleA);
        ctx.drawImage(canvasA as CanvasImageSource, -canvasW / 2, -canvasH / 2);
        ctx.restore();

        const scaleB = 0.72 + 0.28 * p;
        ctx.save();
        ctx.globalAlpha = p;
        ctx.translate(canvasW / 2, canvasH / 2);
        ctx.scale(scaleB, scaleB);
        ctx.drawImage(canvasB as CanvasImageSource, -canvasW / 2, -canvasH / 2);
        ctx.restore();
        break;
      }
    }
    ctx.restore();
  }

  private renderBackground(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    project: ProjectState,
    orderedTracks: Track[],
    playheadSec: number,
    resolver: MediaFrameResolver,
  ): void {
    const { width: canvasW, height: canvasH, backgroundMode, backgroundColor } = project.canvas;
    ctx.fillStyle = backgroundMode === "color" ? backgroundColor || "#000000" : "#000000";
    ctx.fillRect(0, 0, canvasW, canvasH);

    if (backgroundMode !== "blur") return;

    const mainTrack =
      orderedTracks.find((t) => t.role === "main") ??
      orderedTracks.find((t) => t.kind === "video");
    if (!mainTrack) return;

    const activeClip = mainTrack.clipIds
      .map((id) => project.clips[id])
      .find(
        (c): c is VideoClip | ImageClip | FreezeClip =>
          Boolean(c) &&
          (c!.kind === "video" || c!.kind === "image" || c!.kind === "freeze") &&
          playheadSec >= c!.startTime &&
          playheadSec < c!.startTime + c!.duration,
      );

    if (!activeClip) return;
    const localTime = clamp(playheadSec - activeClip.startTime, 0, activeClip.duration);
    const resolved = resolver.getFrameForClip(activeClip, localTime);
    if (!resolved || resolved.sourceWidth <= 0 || resolved.sourceHeight <= 0) return;

    // Cover-scale backdrop with blur
    const srcAspect = resolved.sourceWidth / resolved.sourceHeight;
    const dstAspect = canvasW / canvasH;
    let drawW = canvasW;
    let drawH = canvasH;
    if (srcAspect > dstAspect) {
      drawH = canvasH;
      drawW = canvasH * srcAspect;
    } else {
      drawW = canvasW;
      drawH = canvasW / srcAspect;
    }

    ctx.save();
    if ("filter" in ctx) {
      ctx.filter = "blur(28px) brightness(0.75)";
    }
    ctx.drawImage(
      resolved.source as CanvasImageSource,
      (canvasW - drawW) / 2,
      (canvasH - drawH) / 2,
      drawW,
      drawH,
    );
    if ("filter" in ctx) {
      ctx.filter = "none";
    }
    ctx.restore();
  }

  compositeFrame(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    project: ProjectState,
    playheadSec: number,
    resolver: MediaFrameResolver,
    options: CompositeFrameOptions = {},
  ): void {
    const canvasW = project.canvas.width;
    const canvasH = project.canvas.height;
    if (canvasW <= 0 || canvasH <= 0) return;

    const orderedTracks = Object.values(project.tracks)
      .filter((track) => track.visible && track.kind !== "audio")
      .sort((a, b) => a.zIndex - b.zIndex);

    this.renderBackground(ctx, project, orderedTracks, playheadSec, resolver);

    for (const track of orderedTracks) {
      const activeTransition = findActiveTransitionForTrack(project, track, playheadSec);
      const transitionSkipIds = new Set<string>();

      if (activeTransition) {
        const leftHidden = options.hiddenClipId === activeTransition.leftClip.id;
        const rightHidden = options.hiddenClipId === activeTransition.rightClip.id;
        if (!leftHidden && !rightHidden) {
          this.renderTransitionPair(
            ctx,
            activeTransition,
            playheadSec,
            canvasW,
            canvasH,
            resolver,
          );
          transitionSkipIds.add(activeTransition.leftClip.id);
          transitionSkipIds.add(activeTransition.rightClip.id);
        }
      }

      for (const clipId of track.clipIds) {
        if (transitionSkipIds.has(clipId) || options.hiddenClipId === clipId) continue;
        const clip = project.clips[clipId];
        if (!clip || clip.kind === "audio") continue;

        const clipEnd = clip.startTime + clip.duration;
        if (playheadSec < clip.startTime || playheadSec >= clipEnd) continue;

        const localTime = clamp(playheadSec - clip.startTime, 0, clip.duration);
        this.renderSingleClipToContext(ctx, clip, localTime, canvasW, canvasH, resolver);
      }
    }
  }
}
