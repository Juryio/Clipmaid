import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MediaCache,
  type ClosableBitmap,
} from "../mediaCache";

function makeBitmap(id = 0): ClosableBitmap & { closed: boolean; id: number } {
  return {
    id,
    width: 160,
    height: 90,
    closed: false,
    close() {
      this.closed = true;
    },
  };
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("MediaCache", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("evicts least-recently-used waveforms when exceeding maxWaveforms", async () => {
    const cache = new MediaCache(16, 2, 10_000);
    const p1 = new Int16Array([-10, 10]);
    const p2 = new Int16Array([-20, 20]);
    const p3 = new Int16Array([-30, 30]);

    await cache.requestWaveform("a1", 0, 64, async () => p1);
    await cache.requestWaveform("a2", 0, 64, async () => p2);

    // Refresh a1 via getWaveform so a2 becomes the LRU entry
    expect(cache.getWaveform("a1", 0, 64)).toEqual(p1);

    await cache.requestWaveform("a3", 0, 64, async () => p3);

    expect(cache.getWaveform("a1", 0, 64)).toEqual(p1);
    expect(cache.getWaveform("a2", 0, 64)).toBeUndefined();
    expect(cache.getWaveform("a3", 0, 64)).toEqual(p3);
  });

  it("refreshes waveform LRU order on getBestAvailableWaveform exact hit", async () => {
    const cache = new MediaCache(16, 2, 10_000);
    const p1 = new Int16Array([-1, 1]);
    const p2 = new Int16Array([-2, 2]);
    const p3 = new Int16Array([-3, 3]);

    await cache.requestWaveform("a1", 0, 256, async () => p1);
    await cache.requestWaveform("a2", 0, 256, async () => p2);

    expect(cache.getBestAvailableWaveform("a1", 0, 256)?.peaks).toEqual(p1);

    await cache.requestWaveform("a3", 0, 256, async () => p3);

    expect(cache.getWaveform("a1", 0, 256)).toEqual(p1);
    expect(cache.getWaveform("a2", 0, 256)).toBeUndefined();
    expect(cache.getWaveform("a3", 0, 256)).toEqual(p3);
  });

  it("records negative-cache failure backoff for tiles and waveforms and expires after backoff", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-10T12:00:00Z"));

    const cache = new MediaCache(16, 8, 5_000);
    const tileFetcher = vi.fn(async () => {
      throw new Error("decode failed");
    });
    const waveFetcher = vi.fn(async () => undefined);

    expect(cache.isTileFailed("clip-1", 2.0, 4.0)).toBe(false);
    expect(cache.isWaveformFailed("clip-1", 0, 256)).toBe(false);

    expect(await cache.requestTile("clip-1", 2.0, 4.0, tileFetcher)).toBeUndefined();
    expect(await cache.requestWaveform("clip-1", 0, 256, waveFetcher)).toBeUndefined();

    expect(cache.isTileFailed("clip-1", 2.0, 4.0)).toBe(true);
    expect(cache.isWaveformFailed("clip-1", 0, 256)).toBe(true);

    // During backoff, fetchers must not be called again
    expect(await cache.requestTile("clip-1", 2.0, 4.0, tileFetcher)).toBeUndefined();
    expect(await cache.requestWaveform("clip-1", 0, 256, waveFetcher)).toBeUndefined();
    expect(tileFetcher).toHaveBeenCalledTimes(1);
    expect(waveFetcher).toHaveBeenCalledTimes(1);

    // After backoff expires, entries clear and retries proceed
    vi.advanceTimersByTime(5_000);
    expect(cache.isTileFailed("clip-1", 2.0, 4.0)).toBe(false);
    expect(cache.isWaveformFailed("clip-1", 0, 256)).toBe(false);

    const recoveredBitmap = makeBitmap(99);
    const recoveredPeaks = new Int16Array([-500, 500]);
    expect(
      await cache.requestTile("clip-1", 2.0, 4.0, async () => recoveredBitmap),
    ).toBe(recoveredBitmap);
    expect(
      await cache.requestWaveform("clip-1", 0, 256, async () => recoveredPeaks),
    ).toEqual(recoveredPeaks);
  });

  it("clears failure backoff when invalidateAsset is called", async () => {
    const cache = new MediaCache(16, 8, 60_000);
    await cache.requestTile("clip-1", 2.0, 0, async () => undefined);
    await cache.requestWaveform("clip-1", 0, 256, async () => undefined);

    expect(cache.isTileFailed("clip-1", 2.0, 0)).toBe(true);
    expect(cache.isWaveformFailed("clip-1", 0, 256)).toBe(true);

    cache.invalidateAsset("clip-1");

    expect(cache.isTileFailed("clip-1", 2.0, 0)).toBe(false);
    expect(cache.isWaveformFailed("clip-1", 0, 256)).toBe(false);
  });

  it("prevents :: delimiter collisions during invalidateAsset", async () => {
    const cache = new MediaCache(16, 16, 10_000);

    const bBase = makeBitmap(1);
    const bNested = makeBitmap(2);
    const bEncoded = makeBitmap(3);

    await cache.requestTile("a", 2.0, 0, async () => bBase);
    await cache.requestTile("a::b", 2.0, 0, async () => bNested);
    await cache.requestTile("a%3A%3Ab", 2.0, 0, async () => bEncoded);

    await cache.requestWaveform("a", 0, 256, async () => new Int16Array([-1, 1]));
    await cache.requestWaveform("a::b", 0, 256, async () => new Int16Array([-2, 2]));
    await cache.requestWaveform("a%3A%3Ab", 0, 256, async () => new Int16Array([-3, 3]));

    cache.invalidateAsset("a");

    expect(cache.getTile("a", 2.0, 0)).toBeUndefined();
    expect(bBase.closed).toBe(true);
    expect(cache.getTile("a::b", 2.0, 0)).toBe(bNested);
    expect(bNested.closed).toBe(false);
    expect(cache.getTile("a%3A%3Ab", 2.0, 0)).toBe(bEncoded);
    expect(bEncoded.closed).toBe(false);

    expect(cache.getWaveform("a", 0, 256)).toBeUndefined();
    expect(cache.getWaveform("a::b", 0, 256)).toEqual(new Int16Array([-2, 2]));
    expect(cache.getWaveform("a%3A%3Ab", 0, 256)).toEqual(new Int16Array([-3, 3]));

    cache.invalidateAsset("a::b");

    expect(cache.getTile("a::b", 2.0, 0)).toBeUndefined();
    expect(bNested.closed).toBe(true);
    expect(cache.getTile("a%3A%3Ab", 2.0, 0)).toBe(bEncoded);
    expect(bEncoded.closed).toBe(false);
    expect(cache.getWaveform("a::b", 0, 256)).toBeUndefined();
    expect(cache.getWaveform("a%3A%3Ab", 0, 256)).toEqual(new Int16Array([-3, 3]));
  });

  it("selects the nearest LOD tier in getBestAvailableWaveform", async () => {
    const cache = new MediaCache(16, 16, 10_000);
    const p64 = new Int16Array([-64, 64]);
    const p256 = new Int16Array([-256, 256]);
    const p4096 = new Int16Array([-4096, 4096]);

    await cache.requestWaveform("clip", 0, 256, async () => p256);
    await cache.requestWaveform("clip", 0, 4096, async () => p4096);

    // Preferred 1024: |256 - 1024| = 768 < |4096 - 1024| = 3072 -> picks 256
    expect(cache.getBestAvailableWaveform("clip", 0, 1024)?.samplesPerPeak).toBe(256);
    // Preferred 64: |256 - 64| = 192 < |4096 - 64| = 4032 -> picks 256
    expect(cache.getBestAvailableWaveform("clip", 0, 64)?.samplesPerPeak).toBe(256);
    // Exact hit
    expect(cache.getBestAvailableWaveform("clip", 0, 4096)?.samplesPerPeak).toBe(4096);

    // Add 64: for preferred 256 it's exact; remove 256 to test tie/nearest
    await cache.requestWaveform("clip", 0, 64, async () => p64);
    expect(cache.getBestAvailableWaveform("clip", 0, 64)?.samplesPerPeak).toBe(64);
  });

  it("does not clobber replacement in-flight requests in .finally() after invalidateAsset", async () => {
    const cache = new MediaCache<ReturnType<typeof makeBitmap>>(16, 16, 10_000);

    // --- Tile identity check ---
    const oldTileDef = makeDeferred<ReturnType<typeof makeBitmap> | undefined>();
    const newTileDef = makeDeferred<ReturnType<typeof makeBitmap> | undefined>();
    const oldTileFetcher = vi.fn(() => oldTileDef.promise);
    const newTileFetcher = vi.fn(() => newTileDef.promise);
    const dupTileFetcher = vi.fn(async () => makeBitmap(999));

    const oldTileReq = cache.requestTile("clip", 2.0, 0, oldTileFetcher);
    cache.invalidateAsset("clip");
    const newTileReq = cache.requestTile("clip", 2.0, 0, newTileFetcher);

    // Old request settles while replacement is still in flight
    const staleBitmap = makeBitmap(1);
    oldTileDef.resolve(staleBitmap);
    expect(await oldTileReq).toBeUndefined();
    expect(staleBitmap.closed).toBe(true);

    // A 3rd request for the same key must deduplicate onto newTileReq, not start dupTileFetcher
    const dedupTileReq = cache.requestTile("clip", 2.0, 0, dupTileFetcher);
    expect(dedupTileReq).toBe(newTileReq);
    expect(dupTileFetcher).not.toHaveBeenCalled();

    const freshBitmap = makeBitmap(2);
    newTileDef.resolve(freshBitmap);
    expect(await newTileReq).toBe(freshBitmap);
    expect(freshBitmap.closed).toBe(false);
    expect(cache.getTile("clip", 2.0, 0)).toBe(freshBitmap);

    // --- Waveform identity check ---
    const oldWaveDef = makeDeferred<Int16Array | undefined>();
    const newWaveDef = makeDeferred<Int16Array | undefined>();
    const oldWaveFetcher = vi.fn(() => oldWaveDef.promise);
    const newWaveFetcher = vi.fn(() => newWaveDef.promise);
    const dupWaveFetcher = vi.fn(async () => new Int16Array([-999, 999]));

    const oldWaveReq = cache.requestWaveform("clip", 0, 256, oldWaveFetcher);
    cache.invalidateAsset("clip");
    const newWaveReq = cache.requestWaveform("clip", 0, 256, newWaveFetcher);

    oldWaveDef.resolve(new Int16Array([-1, 1]));
    expect(await oldWaveReq).toBeUndefined();

    const dedupWaveReq = cache.requestWaveform("clip", 0, 256, dupWaveFetcher);
    expect(dedupWaveReq).toBe(newWaveReq);
    expect(dupWaveFetcher).not.toHaveBeenCalled();

    const freshPeaks = new Int16Array([-42, 42]);
    newWaveDef.resolve(freshPeaks);
    expect(await newWaveReq).toEqual(freshPeaks);
    expect(cache.getWaveform("clip", 0, 256)).toEqual(freshPeaks);
  });
});
