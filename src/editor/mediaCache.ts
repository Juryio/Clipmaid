export const FILMSTRIP_LOD_TIERS = [5.0, 2.0, 0.5, 0.1] as const;
export type FilmstripLodInterval = (typeof FILMSTRIP_LOD_TIERS)[number];

export const WAVEFORM_LOD_TIERS = [64, 256, 1024, 4096] as const;
export type WaveformLodSamplesPerPeak = (typeof WAVEFORM_LOD_TIERS)[number];

export const DEFAULT_WAVEFORM_SAMPLE_RATE = 8000;
export const DEFAULT_MAX_FILMSTRIP_TILES = 384;

export interface ClosableBitmap {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface FilmstripTileKeyParts {
  assetId: string;
  intervalSec: FilmstripLodInterval;
  timestampBucket: number;
}

export function selectFilmstripLodInterval(
  pixelsPerSecond: number,
  targetMinTilePx = 64,
): FilmstripLodInterval {
  const safePps = Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0 ? pixelsPerSecond : 1;
  // Iterate finest -> coarsest and pick the first tier whose tile spans >= targetMinTilePx
  const ascending: readonly FilmstripLodInterval[] = [0.1, 0.5, 2.0, 5.0];
  for (const interval of ascending) {
    if (interval * safePps >= targetMinTilePx) {
      return interval;
    }
  }
  return 5.0;
}

export function selectWaveformLodLevel(
  pixelsPerSecond: number,
  sampleRate = DEFAULT_WAVEFORM_SAMPLE_RATE,
): WaveformLodSamplesPerPeak {
  const safePps = Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0 ? pixelsPerSecond : 1;
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : DEFAULT_WAVEFORM_SAMPLE_RATE;
  // Pick the coarsest LOD that still supplies >= 1 peak per horizontal pixel
  const descending: readonly WaveformLodSamplesPerPeak[] = [4096, 1024, 256, 64];
  for (const samplesPerPeak of descending) {
    const peaksPerSec = safeRate / samplesPerPeak;
    if (peaksPerSec / safePps >= 1) {
      return samplesPerPeak;
    }
  }
  return 64;
}

export function quantizeTimestampBucket(
  sourceTimeSec: number,
  intervalSec: number,
): number {
  const safeTime = Math.max(0, Number.isFinite(sourceTimeSec) ? sourceTimeSec : 0);
  const safeInterval = intervalSec > 0 ? intervalSec : 1;
  const bucketIndex = Math.floor((safeTime + 1e-6) / safeInterval);
  return Number((bucketIndex * safeInterval).toFixed(3));
}

export function formatFilmstripTileKey(
  assetId: string,
  intervalSec: FilmstripLodInterval,
  timestampBucket: number,
): string {
  return `${assetId}::${intervalSec.toFixed(1)}::${timestampBucket.toFixed(3)}`;
}

export function formatWaveformCacheKey(
  assetId: string,
  streamIndex: number,
  samplesPerPeak: WaveformLodSamplesPerPeak,
): string {
  return `${assetId}::s${streamIndex}::w${samplesPerPeak}`;
}

/**
 * Decodes interleaved little-endian i16 [min, max] waveform peaks into an Int16Array.
 */
export function parseWaveformPeaks(
  input: ArrayBuffer | Uint8Array | Int16Array | string,
): Int16Array {
  if (input instanceof Int16Array) {
    const evenLen = input.length - (input.length % 2);
    return evenLen === input.length ? input : input.subarray(0, evenLen);
  }

  let bytes: Uint8Array;
  if (typeof input === "string") {
    const clean = input.trim();
    if (clean.length === 0) return new Int16Array(0);
    if (typeof atob === "function") {
      const bin = atob(clean);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
    } else if (typeof Buffer !== "undefined") {
      bytes = new Uint8Array(Buffer.from(clean, "base64"));
    } else {
      throw new Error("Base64 decoding is unavailable in this runtime");
    }
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else {
    bytes = new Uint8Array(input);
  }

  const pairCount = Math.floor(bytes.byteLength / 4);
  const out = new Int16Array(pairCount * 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, pairCount * 4);
  for (let i = 0; i < pairCount * 2; i++) {
    out[i] = view.getInt16(i * 2, true);
  }
  return out;
}

/**
 * Downsamples interleaved Int16 [min, max] peaks for a visible clip slice into
 * O(targetBins) normalized Float32 [min0, max0, min1, max1, ...] values in [-1, 1].
 */
export function downsampleWaveformPeaks(
  peaks: Int16Array,
  totalDurationSec: number,
  sliceStartSec: number,
  sliceEndSec: number,
  targetBins: number,
): Float32Array {
  const bins = Math.max(0, Math.floor(targetBins));
  if (bins === 0 || peaks.length < 2 || totalDurationSec <= 0) {
    return new Float32Array(0);
  }

  const totalPairs = Math.floor(peaks.length / 2);
  const clampedStart = Math.max(0, Math.min(totalDurationSec, sliceStartSec));
  const clampedEnd = Math.max(clampedStart, Math.min(totalDurationSec, sliceEndSec));
  if (clampedEnd <= clampedStart) {
    return new Float32Array(bins * 2);
  }

  const out = new Float32Array(bins * 2);
  const startPairFloat = (clampedStart / totalDurationSec) * totalPairs;
  const endPairFloat = (clampedEnd / totalDurationSec) * totalPairs;
  const spanPairs = endPairFloat - startPairFloat;
  const invScale = 1 / 32768;

  for (let b = 0; b < bins; b++) {
    const p0 = Math.max(
      0,
      Math.min(totalPairs - 1, Math.floor(startPairFloat + (b / bins) * spanPairs)),
    );
    const p1 = Math.max(
      p0 + 1,
      Math.min(totalPairs, Math.ceil(startPairFloat + ((b + 1) / bins) * spanPairs)),
    );

    let minVal = 32767;
    let maxVal = -32768;
    for (let p = p0; p < p1; p++) {
      const idx = p * 2;
      const lo = peaks[idx];
      const hi = peaks[idx + 1];
      if (lo < minVal) minVal = lo;
      if (hi > maxVal) maxVal = hi;
    }

    if (minVal > maxVal) {
      minVal = 0;
      maxVal = 0;
    }

    out[b * 2] = Math.max(-1, minVal * invScale);
    out[b * 2 + 1] = Math.min(1, maxVal * invScale);
  }

  return out;
}

export class FilmstripTileCache<T extends ClosableBitmap = ImageBitmap> {
  private readonly maxTiles: number;
  private readonly map = new Map<string, T>();

  constructor(maxTiles = DEFAULT_MAX_FILMSTRIP_TILES) {
    this.maxTiles = Math.max(1, Math.floor(maxTiles));
  }

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    return entry;
  }

  peek(key: string): T | undefined {
    return this.map.get(key);
  }

  set(key: string, bitmap: T): void {
    const existing = this.map.get(key);
    if (existing) {
      if (existing !== bitmap) {
        try {
          existing.close();
        } catch {
          // Ignore already-closed bitmap
        }
      }
      this.map.delete(key);
    }

    this.map.set(key, bitmap);

    while (this.map.size > this.maxTiles) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (evicted) {
        try {
          evicted.close();
        } catch {
          // Ignore already-closed bitmap
        }
      }
    }
  }

  delete(key: string): boolean {
    const existing = this.map.get(key);
    if (!existing) return false;
    this.map.delete(key);
    try {
      existing.close();
    } catch {
      // Ignore already-closed bitmap
    }
    return true;
  }

  invalidateAsset(assetId: string): number {
    const prefix = `${assetId}::`;
    let removed = 0;
    for (const [key, bitmap] of this.map.entries()) {
      if (key.startsWith(prefix)) {
        this.map.delete(key);
        try {
          bitmap.close();
        } catch {
          // Ignore
        }
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    for (const bitmap of this.map.values()) {
      try {
        bitmap.close();
      } catch {
        // Ignore already-closed bitmap
      }
    }
    this.map.clear();
  }

  /**
   * Finds the exact tile or nearest already-cached LOD fallback for immediate synchronous draw.
   */
  findBestAvailable(
    assetId: string,
    sourceTimeSec: number,
    preferredInterval: FilmstripLodInterval,
  ): { key: string; bitmap: T; intervalSec: FilmstripLodInterval } | undefined {
    const exactBucket = quantizeTimestampBucket(sourceTimeSec, preferredInterval);
    const exactKey = formatFilmstripTileKey(assetId, preferredInterval, exactBucket);
    const exact = this.get(exactKey);
    if (exact) {
      return { key: exactKey, bitmap: exact, intervalSec: preferredInterval };
    }

    // Fall back from coarsest to finest existing cached tiers
    for (const tier of FILMSTRIP_LOD_TIERS) {
      if (tier === preferredInterval) continue;
      const bucket = quantizeTimestampBucket(sourceTimeSec, tier);
      const fallbackKey = formatFilmstripTileKey(assetId, tier, bucket);
      const fallback = this.peek(fallbackKey);
      if (fallback) {
        return { key: fallbackKey, bitmap: fallback, intervalSec: tier };
      }
    }
    return undefined;
  }
}

export interface WaveformEntry {
  assetId: string;
  streamIndex: number;
  samplesPerPeak: WaveformLodSamplesPerPeak;
  peaks: Int16Array;
}

export class MediaCache<TBitmap extends ClosableBitmap = ImageBitmap> {
  readonly tiles: FilmstripTileCache<TBitmap>;
  private readonly waveforms = new Map<string, WaveformEntry>();
  private readonly inFlightTiles = new Map<string, Promise<TBitmap | undefined>>();
  private readonly inFlightWaveforms = new Map<string, Promise<Int16Array | undefined>>();
  private readonly tileControllers = new Map<string, AbortController>();

  constructor(maxTiles = DEFAULT_MAX_FILMSTRIP_TILES) {
    this.tiles = new FilmstripTileCache<TBitmap>(maxTiles);
  }

  getTile(
    assetId: string,
    intervalSec: FilmstripLodInterval,
    sourceTimeSec: number,
  ): TBitmap | undefined {
    const bucket = quantizeTimestampBucket(sourceTimeSec, intervalSec);
    return this.tiles.get(formatFilmstripTileKey(assetId, intervalSec, bucket));
  }

  getBestAvailableTile(
    assetId: string,
    sourceTimeSec: number,
    preferredInterval: FilmstripLodInterval,
  ): { key: string; bitmap: TBitmap; intervalSec: FilmstripLodInterval } | undefined {
    return this.tiles.findBestAvailable(assetId, sourceTimeSec, preferredInterval);
  }

  requestTile(
    assetId: string,
    intervalSec: FilmstripLodInterval,
    sourceTimeSec: number,
    fetcher: (signal: AbortSignal, timestampBucket: number) => Promise<TBitmap | undefined>,
  ): Promise<TBitmap | undefined> {
    const bucket = quantizeTimestampBucket(sourceTimeSec, intervalSec);
    const key = formatFilmstripTileKey(assetId, intervalSec, bucket);

    const cached = this.tiles.get(key);
    if (cached) {
      return Promise.resolve(cached);
    }

    const existing = this.inFlightTiles.get(key);
    if (existing) {
      return existing;
    }

    const controller = new AbortController();
    this.tileControllers.set(key, controller);

    const promise = fetcher(controller.signal, bucket)
      .then((bitmap) => {
        if (bitmap && !controller.signal.aborted) {
          this.tiles.set(key, bitmap);
          return bitmap;
        }
        if (bitmap && controller.signal.aborted) {
          try {
            bitmap.close();
          } catch {
            // Ignore
          }
        }
        return undefined;
      })
      .catch(() => undefined)
      .finally(() => {
        this.inFlightTiles.delete(key);
        this.tileControllers.delete(key);
      });

    this.inFlightTiles.set(key, promise);
    return promise;
  }

  /**
   * Cancels in-flight tile fetches that are no longer inside the active overscan viewport.
   */
  cancelStaleTileRequests(activeKeys: ReadonlySet<string>): void {
    for (const [key, controller] of this.tileControllers.entries()) {
      if (!activeKeys.has(key)) {
        controller.abort();
        this.tileControllers.delete(key);
        this.inFlightTiles.delete(key);
      }
    }
  }

  getWaveform(
    assetId: string,
    streamIndex: number,
    samplesPerPeak: WaveformLodSamplesPerPeak,
  ): Int16Array | undefined {
    const key = formatWaveformCacheKey(assetId, streamIndex, samplesPerPeak);
    return this.waveforms.get(key)?.peaks;
  }

  getBestAvailableWaveform(
    assetId: string,
    streamIndex: number,
    preferredSamplesPerPeak: WaveformLodSamplesPerPeak,
  ): WaveformEntry | undefined {
    const exactKey = formatWaveformCacheKey(assetId, streamIndex, preferredSamplesPerPeak);
    const exact = this.waveforms.get(exactKey);
    if (exact) return exact;

    for (const tier of WAVEFORM_LOD_TIERS) {
      const candidate = this.waveforms.get(
        formatWaveformCacheKey(assetId, streamIndex, tier),
      );
      if (candidate) return candidate;
    }
    return undefined;
  }

  requestWaveform(
    assetId: string,
    streamIndex: number,
    samplesPerPeak: WaveformLodSamplesPerPeak,
    fetcher: () => Promise<ArrayBuffer | Uint8Array | Int16Array | string | undefined>,
  ): Promise<Int16Array | undefined> {
    const key = formatWaveformCacheKey(assetId, streamIndex, samplesPerPeak);
    const cached = this.waveforms.get(key);
    if (cached) {
      return Promise.resolve(cached.peaks);
    }

    const existing = this.inFlightWaveforms.get(key);
    if (existing) {
      return existing;
    }

    const promise = fetcher()
      .then((raw) => {
        if (!raw) return undefined;
        const peaks = parseWaveformPeaks(raw);
        this.waveforms.set(key, {
          assetId,
          streamIndex,
          samplesPerPeak,
          peaks,
        });
        return peaks;
      })
      .catch(() => undefined)
      .finally(() => {
        this.inFlightWaveforms.delete(key);
      });

    this.inFlightWaveforms.set(key, promise);
    return promise;
  }

  invalidateAsset(assetId: string): void {
    this.tiles.invalidateAsset(assetId);
    const prefix = `${assetId}::`;
    for (const key of Array.from(this.waveforms.keys())) {
      if (key.startsWith(prefix)) {
        this.waveforms.delete(key);
      }
    }
    for (const [key, controller] of this.tileControllers.entries()) {
      if (key.startsWith(prefix)) {
        controller.abort();
        this.tileControllers.delete(key);
        this.inFlightTiles.delete(key);
      }
    }
  }

  clear(): void {
    for (const controller of this.tileControllers.values()) {
      controller.abort();
    }
    this.tileControllers.clear();
    this.inFlightTiles.clear();
    this.inFlightWaveforms.clear();
    this.waveforms.clear();
    this.tiles.clear();
  }
}

export const sharedMediaCache = new MediaCache();
