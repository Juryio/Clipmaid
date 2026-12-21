import {
  CanvasCompositor,
  type MediaFrameResolver,
  type MediaSourceResolution,
} from "../components/editor/CanvasCompositor";
import { evaluateClipVolumeDb } from "./keyframes";
import { clampTransitionDuration, computeProjectDuration, dbToLinearGain } from "./math";
import type {
  AudioClip,
  ClipAudioSettings,
  FreezeClip,
  ImageClip,
  MediaAsset,
  ProjectState,
  Track,
  VideoClip,
} from "./types";

export const MAX_VIDEO_DECODERS = 6;
const PREWARM_BEHIND_SEC = 0.5;
const PREWARM_AHEAD_SEC = 2.0;
const DRIFT_DEADBAND_SEC = 0.08;
const DRIFT_HARD_SEEK_SEC = 0.75;
const FAST_SEEK_THROTTLE_MS = 35;

export interface PlaybackEngineCallbacks {
  onTimeUpdate?: (timeSec: number) => void;
  onPlayStateChange?: (isPlaying: boolean, shuttleRate: number) => void;
  onEnded?: () => void;
}

interface SeekGateState {
  isSeeking: boolean;
  pendingSeekTime: number | null;
  lastFastSeekMs: number;
}

interface PooledMediaSlot<T extends HTMLMediaElement> {
  id: string;
  element: T;
  boundClipId: string | null;
  boundSrc: string | null;
  lastUsedMs: number;
  seekGate: SeekGateState;
  audioSource: MediaElementAudioSourceNode | null;
  gainNode: GainNode | null;
  rvfcHandle: number | null;
  onSeekedListener: () => void;
  onLoadedMetadataListener: () => void;
  onLoadedDataListener: () => void;
}

interface FreezeFrameCacheEntry {
  key: string;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function createSeekGate(): SeekGateState {
  return {
    isSeeking: false,
    pendingSeekTime: null,
    lastFastSeekMs: 0,
  };
}

function computeTargetSourceTime(
  clip: VideoClip | AudioClip,
  asset: MediaAsset,
  localTimeSec: number,
): { sourceTime: number; usingReversedProxy: boolean } {
  const clampedLocal = clamp(localTimeSec, 0, clip.duration);
  if (clip.reversed) {
    const origSourceTime = clamp(
      clip.sourceOut - clampedLocal * clip.speed,
      0,
      Math.max(0, asset.durationSec),
    );
    if (asset.reversedProxyUrl) {
      const proxyTime = clamp(
        asset.durationSec - origSourceTime,
        0,
        Math.max(0, asset.durationSec),
      );
      return { sourceTime: proxyTime, usingReversedProxy: true };
    }
    return { sourceTime: origSourceTime, usingReversedProxy: false };
  }
  const sourceTime = clamp(
    clip.sourceIn + clampedLocal * clip.speed,
    0,
    Math.max(0, asset.durationSec || clip.sourceOut),
  );
  return { sourceTime, usingReversedProxy: false };
}

function computeFadeGain(audio: ClipAudioSettings, localTimeSec: number, durationSec: number): number {
  const fadeIn =
    audio.fadeInSec > 0 ? clamp(localTimeSec / audio.fadeInSec, 0, 1) : 1;
  const fadeOut =
    audio.fadeOutSec > 0
      ? clamp((durationSec - localTimeSec) / audio.fadeOutSec, 0, 1)
      : 1;
  return Math.min(fadeIn, fadeOut);
}

function setElementPreservesPitch(el: HTMLMediaElement, keepPitch: boolean): void {
  const anyEl = el as HTMLMediaElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ("preservesPitch" in anyEl) anyEl.preservesPitch = keepPitch;
  if ("mozPreservesPitch" in anyEl) anyEl.mozPreservesPitch = keepPitch;
  if ("webkitPreservesPitch" in anyEl) anyEl.webkitPreservesPitch = keepPitch;
}

export class PlaybackEngine implements MediaFrameResolver {
  private project: ProjectState | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private lastCanvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private readonly compositor = new CanvasCompositor();
  private callbacks: PlaybackEngineCallbacks = {};

  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private readonly videoPool: PooledMediaSlot<HTMLVideoElement>[] = [];
  private readonly audioSlots = new Map<string, PooledMediaSlot<HTMLAudioElement>>();
  private readonly imageElements = new Map<string, HTMLImageElement>();
  private readonly freezeCache = new Map<string, FreezeFrameCacheEntry>();
  private readonly audioPreviewUrls = new Map<string, (string | undefined)[]>();

  private isPlaying = false;
  private isScrubbing = false;
  private shuttleRate = 1;
  private currentTimeSec = 0;
  private anchorTimelineSec = 0;
  private anchorAudioSec = 0;
  private anchorPerfMs = 0;
  private anchoredWithRunningAudio = false;

  private rafId: number | null = null;
  private dirty = true;
  private hiddenClipId: string | null = null;
  private disposed = false;

  constructor(callbacks: PlaybackEngineCallbacks = {}) {
    this.callbacks = callbacks;
  }

  setCallbacks(callbacks: PlaybackEngineCallbacks): void {
    this.callbacks = callbacks;
  }

  attachCanvas(canvas: HTMLCanvasElement | null): void {
    if (canvas) {
      this.lastCanvas = canvas;
    }
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext("2d") : null;
    this.markDirty();
  }

  revive(): void {
    if (!this.disposed) return;
    this.disposed = false;
    if (!this.canvas && this.lastCanvas?.isConnected) {
      this.canvas = this.lastCanvas;
      this.ctx = this.lastCanvas.getContext("2d");
    } else if (this.canvas && !this.ctx) {
      this.ctx = this.canvas.getContext("2d");
    }
    if (this.project) {
      this.syncMediaElements(this.currentTimeSec, false);
    }
    this.markDirty();
  }

  setProject(project: ProjectState): void {
    this.project = project;
    const duration = computeProjectDuration(project);
    if (this.currentTimeSec > duration) {
      this.currentTimeSec = duration;
    }
    this.syncMediaElements(this.currentTimeSec, false);
    this.markDirty();
  }

  setHiddenClipId(clipId: string | null): void {
    if (this.hiddenClipId !== clipId) {
      this.hiddenClipId = clipId;
      this.markDirty();
    }
  }

  /**
   * Registers extracted .m4a preview track URLs for multi-track audio assets (index 1..N).
   */
  setAudioPreviewTracks(assetId: string, urls: (string | undefined)[]): void {
    this.audioPreviewUrls.set(assetId, urls);
    if (this.project) {
      this.syncMediaElements(this.currentTimeSec, false);
    }
  }

  getTime(): number {
    if (!this.isPlaying) {
      return this.currentTimeSec;
    }
    const audioClock = this.getAudioClockSec();
    if (audioClock !== null) {
      if (!this.anchoredWithRunningAudio) {
        this.anchorTimelineSec = this.currentTimeSec;
        this.anchorAudioSec = audioClock;
        this.anchoredWithRunningAudio = true;
      }
      return this.anchorTimelineSec + (audioClock - this.anchorAudioSec) * this.shuttleRate;
    }
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    return this.anchorTimelineSec + ((now - this.anchorPerfMs) / 1000) * this.shuttleRate;
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  getShuttleRate(): number {
    return this.shuttleRate;
  }

  markDirty(): void {
    this.dirty = true;
    this.ensureLoopRunning();
  }

  private getAudioClockSec(): number | null {
    if (!this.audioCtx || this.audioCtx.state !== "running") return null;
    const latency = typeof this.audioCtx.outputLatency === "number" ? this.audioCtx.outputLatency : 0;
    return this.audioCtx.currentTime - latency;
  }

  private ensureAudioContext(): AudioContext | null {
    if (this.disposed) return null;
    if (this.audioCtx) {
      if (this.audioCtx.state === "suspended") {
        void this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    }
    if (typeof window === "undefined") return null;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;

    const ctx = new Ctor();
    const master = ctx.createGain();
    master.gain.value = this.isScrubbing ? 0 : 1;
    master.connect(ctx.destination);
    this.audioCtx = ctx;
    this.masterGain = master;

    // Connect any already-created pooled media slots
    for (const slot of this.videoPool) {
      this.connectSlotAudio(slot);
    }
    for (const slot of this.audioSlots.values()) {
      this.connectSlotAudio(slot);
    }
    return ctx;
  }

  private connectSlotAudio<T extends HTMLMediaElement>(slot: PooledMediaSlot<T>): void {
    if (!this.audioCtx || !this.masterGain || slot.audioSource) return;
    try {
      const src = this.audioCtx.createMediaElementSource(slot.element);
      const gain = this.audioCtx.createGain();
      gain.gain.value = 0;
      src.connect(gain);
      gain.connect(this.masterGain);
      slot.audioSource = src;
      slot.gainNode = gain;
    } catch {
      // Element may already have a source or unsupported media environment
    }
  }

  play(shuttleRate = 1): void {
    if (this.disposed || !this.project) return;
    const rate = shuttleRate === 0 ? 1 : shuttleRate;
    const duration = computeProjectDuration(this.project);
    if (rate > 0 && this.currentTimeSec >= duration - 0.001) {
      this.currentTimeSec = 0;
    }

    this.ensureAudioContext();
    this.isPlaying = true;
    this.isScrubbing = false;
    this.shuttleRate = rate;

    const audioClock = this.getAudioClockSec();
    this.anchorTimelineSec = this.currentTimeSec;
    this.anchorPerfMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (audioClock !== null) {
      this.anchorAudioSec = audioClock;
      this.anchoredWithRunningAudio = true;
    } else {
      this.anchorAudioSec = 0;
      this.anchoredWithRunningAudio = false;
    }

    this.setMasterMuted(false);
    this.syncMediaElements(this.currentTimeSec, true);
    this.callbacks.onPlayStateChange?.(true, this.shuttleRate);
    this.markDirty();
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.currentTimeSec = clamp(
      this.getTime(),
      0,
      this.project ? computeProjectDuration(this.project) : 0,
    );
    this.isPlaying = false;
    this.shuttleRate = 1;
    this.anchoredWithRunningAudio = false;

    for (const slot of this.videoPool) {
      slot.element.pause();
    }
    for (const slot of this.audioSlots.values()) {
      slot.element.pause();
    }
    this.callbacks.onPlayStateChange?.(false, 1);
    this.callbacks.onTimeUpdate?.(this.currentTimeSec);
    this.markDirty();
  }

  togglePlay(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.play(1);
    }
  }

  beginScrub(): void {
    if (this.isPlaying) {
      this.pause();
    }
    this.isScrubbing = true;
    this.setMasterMuted(true);
  }

  seek(timeSec: number, scrubbing = false): void {
    if (this.disposed || !this.project) return;
    const duration = computeProjectDuration(this.project);
    const clamped = clamp(timeSec, 0, duration);

    this.currentTimeSec = clamped;
    if (scrubbing && !this.isScrubbing) {
      this.isScrubbing = true;
      this.setMasterMuted(true);
    }

    if (this.isPlaying) {
      this.anchorTimelineSec = clamped;
      this.anchorPerfMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const audioClock = this.getAudioClockSec();
      this.anchorAudioSec = audioClock ?? 0;
      this.anchoredWithRunningAudio = audioClock !== null;
    }

    this.syncMediaElements(clamped, false, true);
    this.callbacks.onTimeUpdate?.(clamped);
    this.markDirty();
    if (!scrubbing && !this.isPlaying) {
      this.renderNow();
    }
  }

  endScrub(exactTimeSec?: number): void {
    const target = exactTimeSec !== undefined ? exactTimeSec : this.currentTimeSec;
    this.isScrubbing = false;
    this.setMasterMuted(false);
    if (this.disposed || !this.project) return;
    const clamped = clamp(target, 0, computeProjectDuration(this.project));
    this.currentTimeSec = clamped;
    // Force exact final seek (never fastSeek) on pointerup
    this.syncMediaElements(clamped, false, true);
    this.callbacks.onTimeUpdate?.(clamped);
    this.markDirty();
    if (!this.isPlaying) {
      this.renderNow();
    }
  }

  renderNow(): void {
    if (this.disposed || !this.project || !this.canvas || !this.ctx) return;
    if (
      this.canvas.width !== this.project.canvas.width ||
      this.canvas.height !== this.project.canvas.height
    ) {
      this.canvas.width = this.project.canvas.width;
      this.canvas.height = this.project.canvas.height;
    }
    this.compositor.compositeFrame(this.ctx, this.project, this.currentTimeSec, this, {
      hiddenClipId: this.hiddenClipId,
    });
    this.dirty = false;
  }

  private setMasterMuted(muted: boolean): void {
    if (!this.masterGain || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(muted ? 0 : 1, now, 0.006);
  }

  private ensureLoopRunning(): void {
    if (this.disposed || this.rafId !== null) return;
    if (typeof requestAnimationFrame === "undefined") return;
    this.rafId = requestAnimationFrame(this.onAnimationFrame);
  }

  private readonly onAnimationFrame = (): void => {
    this.rafId = null;
    if (this.disposed || !this.project) return;

    const duration = computeProjectDuration(this.project);

    if (this.isPlaying) {
      let nextTime = this.getTime();
      if (this.shuttleRate > 0 && nextTime >= duration) {
        this.currentTimeSec = duration;
        this.pause();
        this.renderNow();
        this.callbacks.onEnded?.();
        return;
      }
      if (this.shuttleRate < 0 && nextTime <= 0) {
        this.currentTimeSec = 0;
        this.pause();
        this.renderNow();
        return;
      }
      nextTime = clamp(nextTime, 0, duration);
      this.currentTimeSec = nextTime;
      this.syncMediaElements(nextTime, false);
      this.callbacks.onTimeUpdate?.(nextTime);
      this.dirty = true;
    }

    if (this.dirty) {
      this.renderNow();
    }

    if (this.isPlaying) {
      this.ensureLoopRunning();
    }
  };

  private createVideoSlot(): PooledMediaSlot<HTMLVideoElement> {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.preload = "auto";
    video.playsInline = true;
    video.muted = false;

    const slot: PooledMediaSlot<HTMLVideoElement> = {
      id: `vslot-${this.videoPool.length}`,
      element: video,
      boundClipId: null,
      boundSrc: null,
      lastUsedMs: 0,
      seekGate: createSeekGate(),
      audioSource: null,
      gainNode: null,
      rvfcHandle: null,
      onSeekedListener: () => {},
      onLoadedMetadataListener: () => {},
      onLoadedDataListener: () => {},
    };

    slot.onSeekedListener = () => {
      if (this.disposed) return;
      slot.seekGate.isSeeking = false;
      this.markDirty();
      const pending = slot.seekGate.pendingSeekTime;
      if (pending !== null && Math.abs(pending - video.currentTime) > 0.015) {
        slot.seekGate.pendingSeekTime = null;
        this.dispatchMediaSeek(slot, pending, this.isScrubbing);
      } else {
        slot.seekGate.pendingSeekTime = null;
      }
    };
    slot.onLoadedMetadataListener = () => {
      if (this.disposed) return;
      const pending = slot.seekGate.pendingSeekTime;
      if (pending !== null && !slot.seekGate.isSeeking && !video.seeking) {
        slot.seekGate.pendingSeekTime = null;
        this.dispatchMediaSeek(slot, pending, this.isScrubbing);
      }
      this.markDirty();
    };
    slot.onLoadedDataListener = () => {
      if (this.disposed) return;
      this.markDirty();
    };
    video.addEventListener("seeked", slot.onSeekedListener);
    video.addEventListener("loadedmetadata", slot.onLoadedMetadataListener);
    video.addEventListener("loadeddata", slot.onLoadedDataListener);

    this.registerRvfc(slot);
    this.connectSlotAudio(slot);
    this.videoPool.push(slot);
    return slot;
  }

  private registerRvfc(slot: PooledMediaSlot<HTMLVideoElement>): void {
    const video = slot.element as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (typeof video.requestVideoFrameCallback !== "function") return;
    const onVideoFrame = () => {
      if (this.disposed) return;
      this.dirty = true;
      if (this.isPlaying) {
        this.ensureLoopRunning();
      } else {
        this.renderNow();
      }
      slot.rvfcHandle = video.requestVideoFrameCallback!(onVideoFrame);
    };
    slot.rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
  }

  private acquireVideoSlot(
    clipId: string,
    src: string,
    protectedClipIds: ReadonlySet<string>,
  ): PooledMediaSlot<HTMLVideoElement> {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const existing = this.videoPool.find((s) => s.boundClipId === clipId);
    if (existing) {
      existing.lastUsedMs = nowMs;
      if (existing.boundSrc !== src) {
        existing.boundSrc = src;
        existing.element.src = src;
        existing.seekGate = createSeekGate();
      }
      return existing;
    }

    // Reuse an unbound slot first
    let target = this.videoPool.find((s) => s.boundClipId === null);
    if (!target && this.videoPool.length < MAX_VIDEO_DECODERS) {
      target = this.createVideoSlot();
    }

    if (!target) {
      // Evict LRU slot not in the active/prewarm protected set
      const candidates = [...this.videoPool].sort((a, b) => a.lastUsedMs - b.lastUsedMs);
      target =
        candidates.find((s) => !s.boundClipId || !protectedClipIds.has(s.boundClipId)) ??
        candidates[0];
    }

    target.boundClipId = clipId;
    target.lastUsedMs = nowMs;
    target.seekGate = createSeekGate();
    if (target.boundSrc !== src) {
      target.element.pause();
      target.boundSrc = src;
      target.element.src = src;
    }
    return target;
  }

  private acquireAudioSlot(slotKey: string, src: string): PooledMediaSlot<HTMLAudioElement> {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    let slot = this.audioSlots.get(slotKey);
    if (!slot) {
      const audio = document.createElement("audio");
      audio.crossOrigin = "anonymous";
      audio.preload = "auto";
      slot = {
        id: slotKey,
        element: audio,
        boundClipId: slotKey,
        boundSrc: null,
        lastUsedMs: nowMs,
        seekGate: createSeekGate(),
        audioSource: null,
        gainNode: null,
        rvfcHandle: null,
        onSeekedListener: () => {},
        onLoadedMetadataListener: () => {},
        onLoadedDataListener: () => {},
      };
      slot.onSeekedListener = () => {
        if (this.disposed) return;
        slot!.seekGate.isSeeking = false;
        const pending = slot!.seekGate.pendingSeekTime;
        if (pending !== null && Math.abs(pending - audio.currentTime) > 0.02) {
          slot!.seekGate.pendingSeekTime = null;
          this.dispatchMediaSeek(slot!, pending, this.isScrubbing);
        } else {
          slot!.seekGate.pendingSeekTime = null;
        }
      };
      slot.onLoadedMetadataListener = () => {
        if (this.disposed) return;
        const pending = slot!.seekGate.pendingSeekTime;
        if (pending !== null && !slot!.seekGate.isSeeking && !audio.seeking) {
          slot!.seekGate.pendingSeekTime = null;
          this.dispatchMediaSeek(slot!, pending, this.isScrubbing);
        }
      };
      audio.addEventListener("seeked", slot.onSeekedListener);
      audio.addEventListener("loadedmetadata", slot.onLoadedMetadataListener);
      this.connectSlotAudio(slot);
      this.audioSlots.set(slotKey, slot);
    }
    slot.lastUsedMs = nowMs;
    if (slot.boundSrc !== src) {
      slot.element.pause();
      slot.boundSrc = src;
      slot.element.src = src;
      slot.seekGate = createSeekGate();
    }
    return slot;
  }

  private requestMediaSeek<T extends HTMLMediaElement>(
    slot: PooledMediaSlot<T>,
    targetTimeSec: number,
    scrubbing: boolean,
  ): void {
    slot.seekGate.pendingSeekTime = targetTimeSec;
    if (slot.seekGate.isSeeking || slot.element.seeking) {
      return;
    }
    slot.seekGate.pendingSeekTime = null;
    this.dispatchMediaSeek(slot, targetTimeSec, scrubbing);
  }

  private dispatchMediaSeek<T extends HTMLMediaElement>(
    slot: PooledMediaSlot<T>,
    targetTimeSec: number,
    scrubbing: boolean,
  ): void {
    const el = slot.element;
    if (el.readyState < 1) {
      slot.seekGate.pendingSeekTime = targetTimeSec;
      return;
    }

    const clampedTarget = Number.isFinite(el.duration) && el.duration > 0
      ? clamp(targetTimeSec, 0, el.duration)
      : Math.max(0, targetTimeSec);

    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (scrubbing) {
      if (nowMs - slot.seekGate.lastFastSeekMs < FAST_SEEK_THROTTLE_MS) {
        slot.seekGate.pendingSeekTime = clampedTarget;
        return;
      }
      slot.seekGate.lastFastSeekMs = nowMs;
      slot.seekGate.isSeeking = true;
      const fastVideo = el as unknown as { fastSeek?: (t: number) => void };
      if (typeof fastVideo.fastSeek === "function") {
        fastVideo.fastSeek(clampedTarget);
      } else {
        el.currentTime = clampedTarget;
      }
      return;
    }

    slot.seekGate.isSeeking = true;
    el.currentTime = clampedTarget;
  }

  private applyGain(slot: PooledMediaSlot<HTMLMediaElement>, linearGain: number, rampSec = 0.012): void {
    if (!slot.gainNode || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    const target = this.isScrubbing || this.shuttleRate < 0 ? 0 : Math.max(0, linearGain);
    slot.gainNode.gain.cancelScheduledValues(now);
    slot.gainNode.gain.setTargetAtTime(target, now, Math.max(0.004, rampSec));
  }

  private getTrackAudible(project: ProjectState, track: Track): boolean {
    if (track.muted) return false;
    const anySolo = Object.values(project.tracks).some((t) => t.solo);
    return !anySolo || track.solo;
  }

  private computeTransitionAudioGain(
    project: ProjectState,
    track: Track,
    clipId: string,
    playheadSec: number,
  ): number {
    for (const transition of Object.values(project.transitions)) {
      if (transition.trackId !== track.id) continue;
      if (transition.leftClipId !== clipId && transition.rightClipId !== clipId) continue;

      const leftClip = project.clips[transition.leftClipId];
      const rightClip = project.clips[transition.rightClipId];
      if (!leftClip || !rightClip) continue;

      const dur = clampTransitionDuration(
        transition.durationSec,
        leftClip,
        rightClip,
      );
      if (dur <= 0.001) continue;

      const seam = leftClip.startTime + leftClip.duration;
      const winStart = seam - dur / 2;
      const winEnd = seam + dur / 2;
      if (playheadSec < winStart || playheadSec > winEnd) continue;

      const p = clamp((playheadSec - winStart) / dur, 0, 1);
      // Equal-power crossfade curve
      return clipId === transition.leftClipId
        ? Math.cos(p * Math.PI * 0.5)
        : Math.sin(p * Math.PI * 0.5);
    }
    return 1;
  }

  private syncMediaElements(
    playheadSec: number,
    justStartedPlaying: boolean,
    explicitSeek = false,
  ): void {
    if (this.disposed) return;
    const project = this.project;
    if (!project) return;

    const winStart = playheadSec - PREWARM_BEHIND_SEC;
    const winEnd = playheadSec + PREWARM_AHEAD_SEC;

    const protectedVideoClips = new Set<string>();
    const activeAudioKeys = new Set<string>();

    // Collect clips within prewarm window
    const visualClips: { clip: VideoClip | FreezeClip; track: Track }[] = [];
    const audioClips: { clip: AudioClip; track: Track }[] = [];

    for (const track of Object.values(project.tracks)) {
      for (const clipId of track.clipIds) {
        const clip = project.clips[clipId];
        if (!clip) continue;
        const clipEnd = clip.startTime + clip.duration;
        if (clipEnd < winStart || clip.startTime > winEnd) continue;

        if (clip.kind === "video" || clip.kind === "freeze") {
          visualClips.push({ clip, track });
          protectedVideoClips.add(clip.id);
        } else if (clip.kind === "audio") {
          audioClips.push({ clip, track });
        } else if (clip.kind === "image") {
          this.ensureImagePreloaded(project.assets[clip.assetId]);
        }
      }
    }

    // Prioritize currently active clips first for decoder pool allocation
    visualClips.sort((a, b) => {
      const aActive =
        playheadSec >= a.clip.startTime && playheadSec < a.clip.startTime + a.clip.duration ? 0 : 1;
      const bActive =
        playheadSec >= b.clip.startTime && playheadSec < b.clip.startTime + b.clip.duration ? 0 : 1;
      return aActive - bActive;
    });

    for (const { clip, track } of visualClips) {
      const asset = project.assets[clip.assetId];
      if (!asset) continue;

      if (clip.kind === "freeze") {
        const slot = this.acquireVideoSlot(clip.id, asset.assetUrl, protectedVideoClips);
        if (Math.abs(slot.element.currentTime - clip.freezeSourceTime) > 0.02) {
          this.requestMediaSeek(slot, clip.freezeSourceTime, false);
        }
        slot.element.pause();
        this.applyGain(slot, 0);
        continue;
      }

      const active =
        playheadSec >= clip.startTime && playheadSec < clip.startTime + clip.duration;
      const localTime = clamp(playheadSec - clip.startTime, 0, clip.duration);
      const { sourceTime, usingReversedProxy } = computeTargetSourceTime(clip, asset, localTime);
      const videoUrl = usingReversedProxy && asset.reversedProxyUrl ? asset.reversedProxyUrl : asset.assetUrl;

      const slot = this.acquireVideoSlot(clip.id, videoUrl, protectedVideoClips);
      const forwardPlayback = this.isPlaying && this.shuttleRate > 0 && (!clip.reversed || usingReversedProxy);

      setElementPreservesPitch(slot.element, clip.keepPitch);

      if (active && forwardPlayback) {
        const nominalRate = clip.speed * this.shuttleRate;
        const drift = slot.element.currentTime - sourceTime;

        if (justStartedPlaying || explicitSeek || Math.abs(drift) > DRIFT_HARD_SEEK_SEC) {
          if (Math.abs(drift) > DRIFT_DEADBAND_SEC) {
            this.applyGain(slot, 0, 0.005);
            this.requestMediaSeek(slot, sourceTime, false);
          }
          slot.element.playbackRate = nominalRate;
        } else if (Math.abs(drift) > DRIFT_DEADBAND_SEC) {
          const factor = clamp(1 - drift * 0.3, 0.97, 1.03);
          slot.element.playbackRate = nominalRate * factor;
        } else {
          slot.element.playbackRate = nominalRate;
        }

        if (slot.element.paused) {
          void slot.element.play().catch(() => {});
        }
      } else {
        if (!slot.element.paused) {
          slot.element.pause();
        }
        const shouldSeek =
          explicitSeek ||
          !active ||
          Math.abs(slot.element.currentTime - sourceTime) > 0.025;
        if (shouldSeek) {
          this.requestMediaSeek(slot, sourceTime, this.isScrubbing);
        }
      }

      // Stream 0 gain for VideoClip
      const trackAudible = this.getTrackAudible(project, track);
      let stream0Gain = 0;
      if (active && forwardPlayback && trackAudible && !clip.audioDetached && !clip.audio.muted) {
        const role = asset.audioStreams[0]?.role ?? "game";
        const roleMuted = clip.audio.trackMutes[role] ?? false;
        const rolePct = clip.audio.trackVolumesPct[role] ?? 100;
        if (!roleMuted) {
          const dbGain = dbToLinearGain(evaluateClipVolumeDb(clip, localTime));
          const fadeGain = computeFadeGain(clip.audio, localTime, clip.duration);
          const transGain = this.computeTransitionAudioGain(project, track, clip.id, playheadSec);
          stream0Gain = dbGain * fadeGain * (rolePct / 100) * transGain;
        }
      }
      this.applyGain(slot, stream0Gain);

      // Synchronized secondary .m4a audio preview tracks (streams 1..N)
      const previewUrls = this.audioPreviewUrls.get(asset.id);
      if (previewUrls && previewUrls.length > 1) {
        for (let idx = 1; idx < previewUrls.length; idx++) {
          const previewUrl = previewUrls[idx];
          if (!previewUrl) continue;

          const slotKey = `${clip.id}::stream-${idx}`;
          activeAudioKeys.add(slotKey);
          const aSlot = this.acquireAudioSlot(slotKey, previewUrl);
          setElementPreservesPitch(aSlot.element, clip.keepPitch);

          if (active && forwardPlayback && !clip.audioDetached) {
            const nominalRate = clip.speed * this.shuttleRate;
            const drift = aSlot.element.currentTime - sourceTime;
            if (justStartedPlaying || explicitSeek || Math.abs(drift) > DRIFT_HARD_SEEK_SEC) {
              if (Math.abs(drift) > DRIFT_DEADBAND_SEC) {
                this.requestMediaSeek(aSlot, sourceTime, false);
              }
              aSlot.element.playbackRate = nominalRate;
            } else if (Math.abs(drift) > DRIFT_DEADBAND_SEC) {
              aSlot.element.playbackRate = nominalRate * clamp(1 - drift * 0.5, 0.95, 1.05);
            } else {
              aSlot.element.playbackRate = nominalRate;
            }
            if (aSlot.element.paused) {
              void aSlot.element.play().catch(() => {});
            }
          } else {
            if (!aSlot.element.paused) aSlot.element.pause();
            if (explicitSeek || Math.abs(aSlot.element.currentTime - sourceTime) > 0.03) {
              this.requestMediaSeek(aSlot, sourceTime, this.isScrubbing);
            }
          }

          let secGain = 0;
          if (active && forwardPlayback && trackAudible && !clip.audioDetached && !clip.audio.muted) {
            const role = asset.audioStreams[idx]?.role ?? `track_${idx + 1}`;
            const roleMuted = clip.audio.trackMutes[role] ?? false;
            const rolePct = clip.audio.trackVolumesPct[role] ?? 100;
            if (!roleMuted) {
              const dbGain = dbToLinearGain(evaluateClipVolumeDb(clip, localTime));
              const fadeGain = computeFadeGain(clip.audio, localTime, clip.duration);
              const transGain = this.computeTransitionAudioGain(project, track, clip.id, playheadSec);
              secGain = dbGain * fadeGain * (rolePct / 100) * transGain;
            }
          }
          this.applyGain(aSlot, secGain);
        }
      }
    }

    // Dedicated AudioClip lanes
    for (const { clip, track } of audioClips) {
      const asset = project.assets[clip.assetId];
      if (!asset) continue;

      const active =
        playheadSec >= clip.startTime && playheadSec < clip.startTime + clip.duration;
      const localTime = clamp(playheadSec - clip.startTime, 0, clip.duration);
      const { sourceTime, usingReversedProxy } = computeTargetSourceTime(clip, asset, localTime);

      const previewUrls = this.audioPreviewUrls.get(asset.id);
      const streamPreviewUrl =
        clip.audioStreamIndex > 0 ? previewUrls?.[clip.audioStreamIndex] : undefined;
      const audioUrl =
        usingReversedProxy && asset.reversedProxyUrl
          ? asset.reversedProxyUrl
          : streamPreviewUrl ?? asset.assetUrl;

      const slotKey = `${clip.id}::audio`;
      activeAudioKeys.add(slotKey);
      const aSlot = this.acquireAudioSlot(slotKey, audioUrl);
      setElementPreservesPitch(aSlot.element, clip.keepPitch);

      const forwardPlayback =
        this.isPlaying && this.shuttleRate > 0 && (!clip.reversed || usingReversedProxy);

      if (active && forwardPlayback) {
        const nominalRate = clip.speed * this.shuttleRate;
        const drift = aSlot.element.currentTime - sourceTime;
        if (justStartedPlaying || explicitSeek || Math.abs(drift) > DRIFT_HARD_SEEK_SEC) {
          if (Math.abs(drift) > DRIFT_DEADBAND_SEC) {
            this.requestMediaSeek(aSlot, sourceTime, false);
          }
          aSlot.element.playbackRate = nominalRate;
        } else if (Math.abs(drift) > DRIFT_DEADBAND_SEC) {
          aSlot.element.playbackRate = nominalRate * clamp(1 - drift * 0.5, 0.95, 1.05);
        } else {
          aSlot.element.playbackRate = nominalRate;
        }
        if (aSlot.element.paused) {
          void aSlot.element.play().catch(() => {});
        }
      } else {
        if (!aSlot.element.paused) aSlot.element.pause();
        if (explicitSeek || Math.abs(aSlot.element.currentTime - sourceTime) > 0.03) {
          this.requestMediaSeek(aSlot, sourceTime, this.isScrubbing);
        }
      }

      const trackAudible = this.getTrackAudible(project, track);
      let gain = 0;
      if (active && forwardPlayback && trackAudible && !clip.audio.muted) {
        const role = clip.audioRole || asset.audioStreams[clip.audioStreamIndex]?.role || "game";
        const roleMuted = clip.audio.trackMutes[role] ?? false;
        const rolePct = clip.audio.trackVolumesPct[role] ?? 100;
        if (!roleMuted) {
          const dbGain = dbToLinearGain(evaluateClipVolumeDb(clip, localTime));
          const fadeGain = computeFadeGain(clip.audio, localTime, clip.duration);
          const transGain = this.computeTransitionAudioGain(project, track, clip.id, playheadSec);
          gain = dbGain * fadeGain * (rolePct / 100) * transGain;
        }
      }
      this.applyGain(aSlot, gain);
    }

    // Silence and pause any pooled video slots outside the active window
    for (const slot of this.videoPool) {
      if (!slot.boundClipId || !protectedVideoClips.has(slot.boundClipId)) {
        if (!slot.element.paused) slot.element.pause();
        this.applyGain(slot, 0);
      }
    }

    // Release audio slots outside prewarm window
    for (const [key, slot] of Array.from(this.audioSlots.entries())) {
      if (!activeAudioKeys.has(key)) {
        this.releaseAudioSlot(key, slot);
      }
    }
  }

  private releaseAudioSlot(key: string, slot: PooledMediaSlot<HTMLAudioElement>): void {
    slot.element.pause();
    slot.element.removeEventListener("seeked", slot.onSeekedListener);
    slot.element.removeEventListener("loadedmetadata", slot.onLoadedMetadataListener);
    slot.element.removeEventListener("loadeddata", slot.onLoadedDataListener);
    try {
      slot.gainNode?.disconnect();
      slot.audioSource?.disconnect();
    } catch {
      // Ignore
    }
    slot.element.removeAttribute("src");
    slot.element.load();
    this.audioSlots.delete(key);
  }

  private ensureImagePreloaded(asset: MediaAsset | undefined): HTMLImageElement | null {
    if (!asset) return null;
    let img = this.imageElements.get(asset.id);
    if (!img && typeof Image !== "undefined") {
      img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        if (!this.disposed) this.markDirty();
      };
      img.src = asset.assetUrl;
      this.imageElements.set(asset.id, img);
    } else if (img && img.src !== asset.assetUrl) {
      img.src = asset.assetUrl;
    }
    return img ?? null;
  }

  getFrameForClip(
    clip: VideoClip | ImageClip | FreezeClip,
  ): MediaSourceResolution | null {
    if (!this.project) return null;
    const asset = this.project.assets[clip.assetId];
    if (!asset) return null;

    if (clip.kind === "image") {
      const img = this.ensureImagePreloaded(asset);
      if (!img || !img.complete || img.naturalWidth === 0) return null;
      return {
        source: img,
        sourceWidth: img.naturalWidth,
        sourceHeight: img.naturalHeight,
      };
    }

    if (clip.kind === "freeze") {
      const cacheKey = `${clip.assetId}::${clip.freezeSourceTime.toFixed(4)}`;
      const cached = this.freezeCache.get(cacheKey);
      if (cached) {
        return {
          source: cached.canvas,
          sourceWidth: cached.width,
          sourceHeight: cached.height,
        };
      }
      const slot = this.videoPool.find((s) => s.boundClipId === clip.id);
      if (!slot || slot.element.readyState < 2 || slot.element.videoWidth === 0) {
        return null;
      }
      if (
        Math.abs(slot.element.currentTime - clip.freezeSourceTime) <= 0.05 &&
        !slot.element.seeking &&
        typeof document !== "undefined"
      ) {
        const snap = document.createElement("canvas");
        snap.width = slot.element.videoWidth;
        snap.height = slot.element.videoHeight;
        const sCtx = snap.getContext("2d");
        if (sCtx) {
          sCtx.drawImage(slot.element, 0, 0);
          this.freezeCache.set(cacheKey, {
            key: cacheKey,
            canvas: snap,
            width: snap.width,
            height: snap.height,
          });
          return {
            source: snap,
            sourceWidth: snap.width,
            sourceHeight: snap.height,
          };
        }
      }
      return {
        source: slot.element,
        sourceWidth: slot.element.videoWidth,
        sourceHeight: slot.element.videoHeight,
      };
    }

    const slot = this.videoPool.find((s) => s.boundClipId === clip.id);
    if (!slot || slot.element.readyState < 2 || slot.element.videoWidth === 0) {
      return null;
    }
    return {
      source: slot.element,
      sourceWidth: slot.element.videoWidth,
      sourceHeight: slot.element.videoHeight,
    };
  }

  /**
   * Captures the currently composited canvas frame as a PNG Blob (e.g. for Snapshot).
   */
  async captureCurrentFrameBlob(): Promise<Blob | null> {
    if (this.disposed) return null;
    this.renderNow();
    if (!this.canvas) return null;
    return await new Promise<Blob | null>((resolve) => {
      this.canvas!.toBlob((blob) => resolve(blob), "image/png");
    });
  }

  dispose(): void {
    this.disposed = true;
    this.isPlaying = false;
    this.isScrubbing = false;
    this.shuttleRate = 1;
    this.anchoredWithRunningAudio = false;
    if (this.rafId !== null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    for (const slot of this.videoPool) {
      const video = slot.element as HTMLVideoElement & {
        cancelVideoFrameCallback?: (handle: number) => void;
      };
      if (slot.rvfcHandle !== null && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(slot.rvfcHandle);
      }
      slot.element.pause();
      slot.element.removeEventListener("seeked", slot.onSeekedListener);
      slot.element.removeEventListener("loadedmetadata", slot.onLoadedMetadataListener);
      slot.element.removeEventListener("loadeddata", slot.onLoadedDataListener);
      try {
        slot.gainNode?.disconnect();
        slot.audioSource?.disconnect();
      } catch {
        // Ignore
      }
      slot.element.removeAttribute("src");
      slot.element.load();
    }
    this.videoPool.length = 0;

    for (const [key, slot] of Array.from(this.audioSlots.entries())) {
      this.releaseAudioSlot(key, slot);
    }

    this.imageElements.clear();
    this.freezeCache.clear();
    this.audioPreviewUrls.clear();

    try {
      this.masterGain?.disconnect();
    } catch {
      // Ignore
    }
    this.masterGain = null;

    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    this.canvas = null;
    this.ctx = null;
  }
}
