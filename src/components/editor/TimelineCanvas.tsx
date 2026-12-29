import { useCallback, useEffect, useRef } from "react";
import {
  downsampleWaveformPeaks,
  formatFilmstripTileKey,
  MediaCache,
  quantizeTimestampBucket,
  selectFilmstripLodInterval,
  selectWaveformLodLevel,
  sharedMediaCache,
} from "../../editor/mediaCache";
import { dbToLinearGain, timeToPx } from "../../editor/math";
import type {
  AudioClip,
  FreezeClip,
  Marker,
  ProjectState,
  Seconds,
  Track,
  VideoClip,
} from "../../editor/types";
import { getClipFilmstripLod, getClipWaveformLod } from "../../services/tauriBridge";
import { formatRulerTime } from "../../utils/format";

const DEFAULT_RULER_HEIGHT = 28;
const DEFAULT_TRACK_GAP = 4;
const MAX_TILE_REQUESTS_PER_PASS = 16;

interface PendingTileRequest {
  assetId: string;
  filePath: string;
  interval: ReturnType<typeof selectFilmstripLodInterval>;
  sourceTime: number;
  key: string;
  visible: boolean;
}

function resolvePalette(el: Element): ResolvedPalette {
  const styles = getComputedStyle(el);
  return {
    bgPanel: readToken(styles, "--color-editor-bg", "--color-frame", "--color-paper"),
    bgPanel2: readToken(styles, "--color-editor-panel-2", "--color-paper-2"),
    bgLaneAlt: readToken(styles, "--color-editor-panel", "--color-paper"),
    rule: readToken(styles, "--color-rule"),
    rule2: readToken(styles, "--color-rule-2"),
    ink: readToken(styles, "--color-ink"),
    muted: readToken(styles, "--color-muted"),
    accent: readToken(styles, "--color-editor-accent", "--color-accent"),
    accentBlue: readToken(styles, "--color-editor-accent-blue", "--color-accent-2"),
    accentMagenta: readToken(styles, "--color-editor-accent-magenta", "--color-accent"),
    accentSoft: readToken(styles, "--color-accent-soft"),
    waveformAudio: readToken(styles, "--color-editor-clip-audio-border", "--color-track-chat", "--color-accent"),
    waveformEmbedded: readToken(styles, "--color-editor-accent-blue", "--color-ink-2"),
    playhead: readToken(styles, "--color-editor-playhead", "--color-ink"),
    markerCyan: readToken(styles, "--color-editor-clip-audio-border", "--color-track-chat", "--color-accent-2"),
  };
}

export interface TrackLayoutRow {
  track: Track;
  topPx: number;
  heightPx: number;
}

export interface TimelineCanvasProps {
  project: ProjectState;
  rows: TrackLayoutRow[];
  rulerHeightPx?: number;
  trackGapPx?: number;
  playheadSec: Seconds;
  previewAxisSec: Seconds | null;
  inPointSec: Seconds | null;
  outPointSec: Seconds | null;
  selectedMarkerId: string | null;
  pixelsPerSecond: number;
  scrollLeftPx: number;
  scrollTopPx: number;
  viewportWidthPx: number;
  viewportHeightPx: number;
  mediaCache?: MediaCache;
}

interface ResolvedPalette {
  bgPanel: string;
  bgPanel2: string;
  bgLaneAlt: string;
  rule: string;
  rule2: string;
  ink: string;
  muted: string;
  accent: string;
  accentBlue: string;
  accentMagenta: string;
  accentSoft: string;
  waveformAudio: string;
  waveformEmbedded: string;
  playhead: string;
  markerCyan: string;
}

function readToken(styles: CSSStyleDeclaration, ...names: string[]): string {
  for (const name of names) {
    const val = styles.getPropertyValue(name).trim();
    if (val) return val;
  }
  return "currentColor";
}

function pickRulerIntervals(pps: number): { majorSec: number; minorDivs: number } {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const step of steps) {
    if (step * pps >= 76) {
      const minorDivs = step <= 0.25 ? 2 : step === 15 ? 3 : 5;
      return { majorSec: step, minorDivs };
    }
  }
  return { majorSec: 600, minorDivs: 5 };
}

function resolveMarkerColor(marker: Marker, p: ResolvedPalette): string {
  switch (marker.color) {
    case "blue":
      return p.accentBlue;
    case "magenta":
      return p.accentMagenta;
    case "cyan":
      return p.markerCyan;
    case "white":
      return p.ink;
    case "purple":
    default:
      return p.accent;
  }
}

export function TimelineCanvas({
  project,
  rows,
  rulerHeightPx = DEFAULT_RULER_HEIGHT,
  trackGapPx = DEFAULT_TRACK_GAP,
  playheadSec,
  previewAxisSec,
  inPointSec,
  outPointSec,
  selectedMarkerId,
  pixelsPerSecond,
  scrollLeftPx,
  scrollTopPx,
  viewportWidthPx,
  viewportHeightPx,
  mediaCache = sharedMediaCache,
}: TimelineCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRafRef = useRef<number | null>(null);
  const paletteRef = useRef<ResolvedPalette | null>(null);
  const propsRef = useRef({
    project,
    rows,
    playheadSec,
    previewAxisSec,
    inPointSec,
    outPointSec,
    selectedMarkerId,
    pixelsPerSecond,
    scrollLeftPx,
    scrollTopPx,
    viewportWidthPx,
    viewportHeightPx,
    mediaCache,
    rulerHeightPx,
    trackGapPx,
  });

  propsRef.current = {
    project,
    rows,
    playheadSec,
    previewAxisSec,
    inPointSec,
    outPointSec,
    selectedMarkerId,
    pixelsPerSecond,
    scrollLeftPx,
    scrollTopPx,
    viewportWidthPx,
    viewportHeightPx,
    mediaCache,
    rulerHeightPx,
    trackGapPx,
  };

  const scheduleRedraw = useCallback(() => {
    if (drawRafRef.current !== null) return;
    drawRafRef.current = window.requestAnimationFrame(() => {
      drawRafRef.current = null;
      drawNow();
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const drawNow = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const {
      project: proj,
      rows: trackRows,
      playheadSec: phSec,
      previewAxisSec: axisSec,
      inPointSec: inSec,
      outPointSec: outSec,
      selectedMarkerId: selMarkerId,
      pixelsPerSecond: pps,
      scrollLeftPx: sLeft,
      scrollTopPx: sTop,
      viewportWidthPx: vpW,
      viewportHeightPx: vpH,
      mediaCache: cache,
      rulerHeightPx: rulerH,
      trackGapPx: trackGap,
    } = propsRef.current;

    const width = Math.max(1, Math.floor(Number.isFinite(vpW) ? vpW : 1));
    const height = Math.max(1, Math.floor(Number.isFinite(vpH) ? vpH : 1));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.floor(width * dpr);
    const targetH = Math.floor(height * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    if (!paletteRef.current) {
      paletteRef.current = resolvePalette(canvas);
    }
    const palette = paletteRef.current;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Background
    ctx.fillStyle = palette.bgPanel;
    ctx.fillRect(0, 0, width, height);

    const safePps = Number.isFinite(pps) && pps > 0 ? Math.max(1, pps) : 1;
    const safeScrollLeft = Number.isFinite(sLeft) ? Math.max(0, sLeft) : 0;
    const safeScrollTop = Number.isFinite(sTop) ? Math.max(0, sTop) : 0;
    const safePlayheadSec = Number.isFinite(phSec) ? Math.max(0, phSec) : 0;
    const safeAxisSec = axisSec !== null && Number.isFinite(axisSec) ? Math.max(0, axisSec) : null;
    const safeInSec = inSec !== null && Number.isFinite(inSec) ? Math.max(0, inSec) : null;
    const safeOutSec = outSec !== null && Number.isFinite(outSec) ? Math.max(0, outSec) : null;
    const visStartSec = Math.max(0, safeScrollLeft / safePps);
    const visEndSec = (safeScrollLeft + width) / safePps;
    // ±0.5x horizontal overscan window
    const overscanSec = (width * 0.5) / safePps;
    const overscanStartSec = Math.max(0, visStartSec - overscanSec);
    const overscanEndSec = visEndSec + overscanSec;

    const activeTileKeys = new Set<string>();
    const queuedTileKeys = new Set<string>();
    const tileRequests: PendingTileRequest[] = [];
    const preferredTileInterval = selectFilmstripLodInterval(safePps, 64);

    // 2. Track lane backgrounds & clip media (filmstrips / waveforms)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, rulerH, width, Math.max(0, height - rulerH));
    ctx.clip();

    for (let rowIdx = 0; rowIdx < trackRows.length; rowIdx++) {
      const row = trackRows[rowIdx];
      const laneY = rulerH + row.topPx - safeScrollTop;
      if (laneY + row.heightPx < rulerH || laneY > height) continue;

      if (rowIdx % 2 === 1) {
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = palette.bgLaneAlt;
        ctx.fillRect(0, laneY, width, row.heightPx);
        ctx.restore();
      }

      ctx.fillStyle = palette.rule;
      ctx.fillRect(0, laneY + row.heightPx + trackGap - 1, width, 1);

      for (const clipId of row.track.clipIds) {
        const clip = proj.clips[clipId];
        if (!clip) continue;
        const clipEnd = clip.startTime + clip.duration;

        // Pre-warm tiles inside ±0.5x overscan window even if slightly outside visible viewport
        if (clipEnd < overscanStartSec || clip.startTime > overscanEndSec) continue;

        if (clip.kind === "video") {
          const asset = proj.assets[clip.assetId];
          if (asset?.filePath) {
            prewarmAndDrawVideoFilmstrip(
              ctx,
              clip,
              asset.id,
              asset.filePath,
              asset.durationSec,
              laneY,
              row.heightPx,
              safePps,
              safeScrollLeft,
              width,
              visStartSec,
              visEndSec,
              overscanStartSec,
              overscanEndSec,
              preferredTileInterval,
              cache,
              activeTileKeys,
              queuedTileKeys,
              tileRequests,
            );
          }
          if (!clip.audioDetached && asset && asset.audioStreams.length > 0) {
            drawClipWaveform(
              ctx,
              clip,
              asset.id,
              asset.filePath,
              asset.durationSec,
              0,
              laneY + row.heightPx - 16,
              14,
              safePps,
              safeScrollLeft,
              width,
              palette.waveformEmbedded,
              0.7,
              cache,
              scheduleRedraw,
            );
          }
        } else if (clip.kind === "freeze") {
          const asset = proj.assets[clip.assetId];
          if (asset?.filePath) {
            drawFreezeFilmstrip(
              ctx,
              clip,
              asset.id,
              asset.filePath,
              laneY,
              row.heightPx,
              safePps,
              safeScrollLeft,
              width,
              visStartSec,
              visEndSec,
              preferredTileInterval,
              cache,
              activeTileKeys,
              queuedTileKeys,
              tileRequests,
            );
          }
        } else if (clip.kind === "audio") {
          const asset = proj.assets[clip.assetId];
          if (asset) {
            drawClipWaveform(
              ctx,
              clip,
              asset.id,
              asset.filePath,
              asset.durationSec,
              clip.audioStreamIndex,
              laneY + 4,
              Math.max(12, row.heightPx - 8),
              safePps,
              safeScrollLeft,
              width,
              palette.waveformAudio,
              0.85,
              cache,
              scheduleRedraw,
            );
          }
        }
      }
    }

    // In/Out subtle track tint
    if (safeInSec !== null || safeOutSec !== null) {
      const rangeStart = safeInSec ?? 0;
      const rangeEnd = safeOutSec ?? visEndSec;
      if (rangeEnd > rangeStart) {
        const rx = timeToPx(rangeStart, safePps) - safeScrollLeft;
        const rw = timeToPx(rangeEnd - rangeStart, safePps);
        ctx.save();
        ctx.globalAlpha = 0.08;
        ctx.fillStyle = palette.accent;
        ctx.fillRect(rx, rulerH, rw, height - rulerH);
        ctx.restore();
      }
    }

    ctx.restore();

    cache.cancelStaleTileRequests(activeTileKeys);

    // Prioritize visible viewport tiles before overscan tiles and cap requests per draw pass
    if (tileRequests.length > 0) {
      let dispatched = 0;
      const dispatch = (req: PendingTileRequest) => {
        if (dispatched >= MAX_TILE_REQUESTS_PER_PASS) return;
        dispatched++;
        void cache
          .requestTile(req.assetId, req.interval, req.sourceTime, async (signal, bucketTs) => {
            const tile = await getClipFilmstripLod(req.filePath, req.interval, bucketTs);
            if (!tile?.tile_url || signal.aborted) return undefined;
            const resp = await fetch(tile.tile_url, { signal });
            if (!resp.ok || signal.aborted) return undefined;
            const blob = await resp.blob();
            if (signal.aborted) return undefined;
            return await createImageBitmap(blob);
          })
          .then((bmp) => {
            if (bmp) scheduleRedraw();
          });
      };
      for (const req of tileRequests) {
        if (req.visible) dispatch(req);
      }
      for (const req of tileRequests) {
        if (!req.visible) dispatch(req);
      }
    }

    // 3. Time Ruler
    ctx.fillStyle = palette.bgPanel2;
    ctx.fillRect(0, 0, width, rulerH);
    ctx.fillStyle = palette.rule;
    ctx.fillRect(0, rulerH - 1, width, 1);

    if (safeInSec !== null || safeOutSec !== null) {
      const rStart = safeInSec ?? 0;
      const rEnd = safeOutSec ?? visEndSec;
      if (rEnd > rStart) {
        const rx = timeToPx(rStart, safePps) - safeScrollLeft;
        const rw = timeToPx(rEnd - rStart, safePps);
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = palette.accent;
        ctx.fillRect(rx, 0, rw, 5);
        ctx.restore();
      }
    }

    const { majorSec, minorDivs } = pickRulerIntervals(safePps);
    const minorSec = majorSec / minorDivs;
    const firstMajorIdx = Math.max(0, Math.floor(visStartSec / majorSec) - 1);
    const lastMajorIdx = Math.ceil(visEndSec / majorSec) + 1;
    const showFrames = majorSec < 1;

    ctx.font = '500 10px "Mona Sans", ui-sans-serif, system-ui, sans-serif';
    ctx.textBaseline = "top";
    ctx.textAlign = "left";

    for (let idx = firstMajorIdx; idx <= lastMajorIdx; idx++) {
      const t = idx * majorSec;
      const x = Math.round(timeToPx(t, safePps) - safeScrollLeft);
      if (x >= -60 && x <= width + 60) {
        ctx.fillStyle = palette.rule2;
        ctx.fillRect(x, rulerH - 11, 1, 10);
        ctx.fillStyle = palette.muted;
        ctx.fillText(formatRulerTime(t, showFrames, proj.canvas.fps), x + 4, 4);
      }

      for (let m = 1; m < minorDivs; m++) {
        const mt = t + m * minorSec;
        const mx = Math.round(timeToPx(mt, safePps) - safeScrollLeft);
        if (mx >= 0 && mx <= width) {
          ctx.fillStyle = palette.rule;
          ctx.fillRect(mx, rulerH - 6, 1, 5);
        }
      }
    }

    // 4. Markers on Ruler
    for (const marker of proj.markers) {
      const mx = Math.round(timeToPx(marker.timeSec, safePps) - safeScrollLeft);
      if (mx < -12 || mx > width + 12) continue;
      const col = resolveMarkerColor(marker, palette);
      const isSelected = marker.id === selMarkerId;

      if (isSelected) {
        ctx.save();
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = col;
        ctx.fillRect(mx, rulerH, 1, height - rulerH);
        ctx.restore();
      }

      ctx.save();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(mx, rulerH - 1);
      ctx.lineTo(mx - 5, rulerH - 8);
      ctx.lineTo(mx - 5, rulerH - 14);
      ctx.lineTo(mx + 5, rulerH - 14);
      ctx.lineTo(mx + 5, rulerH - 8);
      ctx.closePath();
      ctx.fill();
      if (isSelected) {
        ctx.strokeStyle = palette.ink;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 5. Preview Axis (Hover Guide)
    if (safeAxisSec !== null) {
      const ax = Math.round(timeToPx(safeAxisSec, safePps) - safeScrollLeft) + 0.5;
      if (ax >= 0 && ax <= width) {
        ctx.save();
        ctx.strokeStyle = palette.accentMagenta;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(ax, rulerH);
        ctx.lineTo(ax, height);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 6. Playhead Triangle + Hairline
    const px = Math.round(timeToPx(safePlayheadSec, safePps) - safeScrollLeft);
    if (px >= -10 && px <= width + 10) {
      ctx.save();
      ctx.fillStyle = palette.playhead;
      ctx.fillRect(px, rulerH, 1.5, height - rulerH);

      ctx.beginPath();
      ctx.moveTo(px - 6, 2);
      ctx.lineTo(px + 7, 2);
      ctx.lineTo(px + 7, 11);
      ctx.lineTo(px + 0.5, 18);
      ctx.lineTo(px - 6, 11);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }, [scheduleRedraw]);

  // Invalidate cached CSS palette tokens on theme/attribute changes
  useEffect(() => {
    const invalidatePalette = () => {
      paletteRef.current = null;
      scheduleRedraw();
    };
    const observer = new MutationObserver(invalidatePalette);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "style"],
    });
    const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
    mql?.addEventListener?.("change", invalidatePalette);
    return () => {
      observer.disconnect();
      mql?.removeEventListener?.("change", invalidatePalette);
    };
  }, [scheduleRedraw]);

  useEffect(() => {
    drawNow();
  }, [
    drawNow,
    project,
    rows,
    rulerHeightPx,
    trackGapPx,
    playheadSec,
    previewAxisSec,
    inPointSec,
    outPointSec,
    selectedMarkerId,
    pixelsPerSecond,
    scrollLeftPx,
    scrollTopPx,
    viewportWidthPx,
    viewportHeightPx,
    mediaCache,
  ]);

  useEffect(() => {
    return () => {
      if (drawRafRef.current !== null) {
        window.cancelAnimationFrame(drawRafRef.current);
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none block h-full w-full"
      style={{
        width: `${Math.max(1, viewportWidthPx)}px`,
        height: `${Math.max(1, viewportHeightPx)}px`,
      }}
    />
  );
}

function prewarmAndDrawVideoFilmstrip(
  ctx: CanvasRenderingContext2D,
  clip: VideoClip,
  assetId: string,
  filePath: string,
  assetDurationSec: number,
  laneY: number,
  rowHeight: number,
  pps: number,
  scrollLeftPx: number,
  viewportWidthPx: number,
  visStartSec: number,
  visEndSec: number,
  overscanStartSec: number,
  overscanEndSec: number,
  preferredInterval: ReturnType<typeof selectFilmstripLodInterval>,
  cache: MediaCache,
  activeTileKeys: Set<string>,
  queuedTileKeys: Set<string>,
  tileRequests: PendingTileRequest[],
): void {
  const clipX = timeToPx(clip.startTime, pps) - scrollLeftPx;
  const clipW = timeToPx(clip.duration, pps);
  const visLeft = Math.max(0, clipX);
  const visRight = Math.min(viewportWidthPx, clipX + clipW);

  const hasEmbeddedAudio = !clip.audioDetached;
  const stripY = laneY + 3;
  const stripH = Math.max(14, rowHeight - (hasEmbeddedAudio ? 20 : 6));
  const tileDrawW = Math.max(24, Math.min(96, Math.round(stripH * (16 / 9))));

  const speed = clip.speed > 0 ? clip.speed : 1;
  const timelineStepSec = Math.max(preferredInterval / speed, tileDrawW / pps);

  // Collect tile requests across ±0.5x overscan window, marking visible viewport priority
  const clipOverscanStart = Math.max(clip.startTime, overscanStartSec);
  const clipOverscanEnd = Math.min(clip.startTime + clip.duration, overscanEndSec);
  const firstStepIdx = Math.floor((clipOverscanStart - clip.startTime) / timelineStepSec);
  const lastStepIdx = Math.ceil((clipOverscanEnd - clip.startTime) / timelineStepSec);

  for (let i = firstStepIdx; i <= lastStepIdx; i++) {
    const localTime = Math.max(0, Math.min(clip.duration, i * timelineStepSec));
    const timelineTime = clip.startTime + localTime;
    const sourceTime = clip.reversed
      ? Math.max(0, Math.min(assetDurationSec, clip.sourceOut - localTime * speed))
      : Math.max(0, Math.min(assetDurationSec, clip.sourceIn + localTime * speed));

    const bucket = quantizeTimestampBucket(sourceTime, preferredInterval);
    const key = formatFilmstripTileKey(assetId, preferredInterval, bucket);
    activeTileKeys.add(key);

    if (
      !queuedTileKeys.has(key) &&
      !cache.getTile(assetId, preferredInterval, sourceTime) &&
      !cache.isTileFailed(assetId, preferredInterval, sourceTime)
    ) {
      queuedTileKeys.add(key);
      tileRequests.push({
        assetId,
        filePath,
        interval: preferredInterval,
        sourceTime,
        key,
        visible: timelineTime >= visStartSec && timelineTime <= visEndSec,
      });
    }
  }

  if (visRight <= visLeft) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(visLeft, stripY, visRight - visLeft, stripH);
  ctx.clip();
  ctx.globalAlpha = 0.72;

  for (let drawX = clipX; drawX < visRight; drawX += tileDrawW) {
    if (drawX + tileDrawW < visLeft) continue;
    const samplePx = drawX + tileDrawW * 0.5 - clipX;
    const localTime = Math.max(0, Math.min(clip.duration, samplePx / pps));
    const sourceTime = clip.reversed
      ? Math.max(0, Math.min(assetDurationSec, clip.sourceOut - localTime * speed))
      : Math.max(0, Math.min(assetDurationSec, clip.sourceIn + localTime * speed));

    const best = cache.getBestAvailableTile(assetId, sourceTime, preferredInterval);
    if (best) {
      ctx.drawImage(best.bitmap, drawX, stripY, tileDrawW, stripH);
    }
  }

  ctx.restore();
}

function drawFreezeFilmstrip(
  ctx: CanvasRenderingContext2D,
  clip: FreezeClip,
  assetId: string,
  filePath: string,
  laneY: number,
  rowHeight: number,
  pps: number,
  scrollLeftPx: number,
  viewportWidthPx: number,
  visStartSec: number,
  visEndSec: number,
  preferredInterval: ReturnType<typeof selectFilmstripLodInterval>,
  cache: MediaCache,
  activeTileKeys: Set<string>,
  queuedTileKeys: Set<string>,
  tileRequests: PendingTileRequest[],
): void {
  const bucket = quantizeTimestampBucket(clip.freezeSourceTime, preferredInterval);
  const exactKey = formatFilmstripTileKey(assetId, preferredInterval, bucket);
  activeTileKeys.add(exactKey);

  const exact = cache.getTile(assetId, preferredInterval, clip.freezeSourceTime);
  if (
    !exact &&
    !queuedTileKeys.has(exactKey) &&
    !cache.isTileFailed(assetId, preferredInterval, clip.freezeSourceTime)
  ) {
    queuedTileKeys.add(exactKey);
    const clipEnd = clip.startTime + clip.duration;
    tileRequests.push({
      assetId,
      filePath,
      interval: preferredInterval,
      sourceTime: clip.freezeSourceTime,
      key: exactKey,
      visible: clipEnd >= visStartSec && clip.startTime <= visEndSec,
    });
  }

  const best = cache.getBestAvailableTile(assetId, clip.freezeSourceTime, preferredInterval);
  if (!best) return;

  const clipX = timeToPx(clip.startTime, pps) - scrollLeftPx;
  const clipW = timeToPx(clip.duration, pps);
  const visLeft = Math.max(0, clipX);
  const visRight = Math.min(viewportWidthPx, clipX + clipW);
  if (visRight <= visLeft) return;

  const stripY = laneY + 3;
  const stripH = Math.max(14, rowHeight - 6);
  const tileDrawW = Math.max(24, Math.min(96, Math.round(stripH * (16 / 9))));

  ctx.save();
  ctx.beginPath();
  ctx.rect(visLeft, stripY, visRight - visLeft, stripH);
  ctx.clip();
  ctx.globalAlpha = 0.72;
  for (let drawX = clipX; drawX < visRight; drawX += tileDrawW) {
    if (drawX + tileDrawW < visLeft) continue;
    ctx.drawImage(best.bitmap, drawX, stripY, tileDrawW, stripH);
  }
  ctx.restore();
}

function drawClipWaveform(
  ctx: CanvasRenderingContext2D,
  clip: VideoClip | AudioClip,
  assetId: string,
  filePath: string | undefined,
  assetDurationSec: number,
  streamIndex: number,
  y: number,
  height: number,
  pps: number,
  scrollLeftPx: number,
  viewportWidthPx: number,
  color: string,
  alpha: number,
  cache: MediaCache,
  onWaveformLoaded: () => void,
): void {
  const preferredSpp = selectWaveformLodLevel(pps);
  const entry = cache.getBestAvailableWaveform(assetId, streamIndex, preferredSpp);
  if (!entry && filePath && !cache.isWaveformFailed(assetId, streamIndex, preferredSpp)) {
    void cache
      .requestWaveform(assetId, streamIndex, preferredSpp, async () => {
        const data = await getClipWaveformLod(filePath, streamIndex, preferredSpp);
        return data?.peaks_base64;
      })
      .then((peaks) => {
        if (peaks) onWaveformLoaded();
      });
    return;
  }
  if (!entry || entry.peaks.length < 2) return;

  const clipX = timeToPx(clip.startTime, pps) - scrollLeftPx;
  const clipW = timeToPx(clip.duration, pps);
  const visLeft = Math.max(0, clipX);
  const visRight = Math.min(viewportWidthPx, clipX + clipW);
  const visW = visRight - visLeft;
  if (visW < 2) return;

  const bins = Math.max(2, Math.min(Math.floor(visW / 2), 800));
  const speed = clip.speed > 0 ? clip.speed : 1;
  const leftOffsetSec = Math.max(0, (visLeft - clipX) / pps);
  const rightOffsetSec = Math.min(clip.duration, (visRight - clipX) / pps);

  let sliceStart: number;
  let sliceEnd: number;
  if (clip.reversed) {
    sliceStart = Math.max(0, clip.sourceOut - rightOffsetSec * speed);
    sliceEnd = Math.min(assetDurationSec, clip.sourceOut - leftOffsetSec * speed);
  } else {
    sliceStart = Math.max(0, clip.sourceIn + leftOffsetSec * speed);
    sliceEnd = Math.min(assetDurationSec, clip.sourceIn + rightOffsetSec * speed);
  }

  const downsampled = downsampleWaveformPeaks(
    entry.peaks,
    Math.max(0.1, assetDurationSec),
    sliceStart,
    sliceEnd,
    bins,
  );
  if (downsampled.length < 2) return;

  const gainScale = clip.audio.muted
    ? 0.08
    : Math.max(0.15, Math.min(1.5, dbToLinearGain(clip.audio.volumeDb)));

  const midY = y + height / 2;
  const halfH = height / 2;
  const barW = Math.max(1, visW / bins - 0.5);

  ctx.save();
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;

  for (let b = 0; b < bins; b++) {
    const sampleIdx = clip.reversed ? bins - 1 - b : b;
    const minPeak = downsampled[sampleIdx * 2] * gainScale;
    const maxPeak = downsampled[sampleIdx * 2 + 1] * gainScale;
    const amp = Math.max(Math.abs(minPeak), Math.abs(maxPeak), 0.04);
    const barH = Math.max(1.5, Math.min(height, amp * halfH * 1.9));
    const bx = visLeft + (b / bins) * visW;
    ctx.fillRect(bx, midY - barH / 2, barW, barH);
  }

  ctx.restore();
}
