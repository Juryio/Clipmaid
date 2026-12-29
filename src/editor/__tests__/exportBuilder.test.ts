import { describe, expect, it, vi } from "vitest";
import {
  computeClipBoundingBox,
  renderTextLayerToContext,
} from "../../components/editor/CanvasCompositor";
import { buildTimelineExportPayload } from "../exportBuilder";
import {
  downsampleWaveformPeaks,
  FilmstripTileCache,
  MediaCache,
  parseWaveformPeaks,
  selectFilmstripLodInterval,
  selectWaveformLodLevel,
  type ClosableBitmap,
} from "../mediaCache";
import type {
  AdjustmentClip,
  AudioClip,
  ClipAdjustments,
  ClipAudioSettings,
  ClipTransform,
  FreezeClip,
  ImageClip,
  ProjectState,
  TextClip,
  VideoClip,
} from "../types";

function makeTransform(partial: Partial<ClipTransform> = {}): ClipTransform {
  return {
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
    ...partial,
  };
}

function makeAdjustments(partial: Partial<ClipAdjustments> = {}): ClipAdjustments {
  return {
    filterPreset: "none",
    filterIntensity: 100,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    temperature: 0,
    vignette: 0,
    ...partial,
  };
}

function makeAudio(partial: Partial<ClipAudioSettings> = {}): ClipAudioSettings {
  return {
    volumeDb: 0,
    muted: false,
    fadeInSec: 0,
    fadeOutSec: 0,
    trackVolumesPct: { game: 100, mic: 100 },
    trackMutes: { game: false, mic: false },
    ...partial,
  };
}

function makeTestProject(): ProjectState {
  const v1a: VideoClip = {
    id: "v1-a",
    kind: "video",
    trackId: "track-v1",
    assetId: "asset-main",
    startTime: 0,
    duration: 4,
    sourceIn: 2,
    sourceOut: 10,
    speed: 2,
    keepPitch: true,
    reversed: false,
    audioDetached: false,
    transform: makeTransform(),
    adjustments: makeAdjustments({ contrast: 15 }),
    audio: makeAudio({ fadeInSec: 1, fadeOutSec: 1 }),
    keyframes: {
      opacity: [
        { id: "k1", localTime: 0, value: 0, easing: "linear" },
        { id: "k2", localTime: 4, value: 100, easing: "linear" },
      ],
    },
  };

  const v1b: VideoClip = {
    id: "v1-b",
    kind: "video",
    trackId: "track-v1",
    assetId: "asset-main",
    startTime: 4,
    duration: 2,
    sourceIn: 10,
    sourceOut: 12,
    speed: 1,
    keepPitch: true,
    reversed: true,
    audioDetached: true,
    transform: makeTransform({ flipH: true }),
    adjustments: makeAdjustments(),
    audio: makeAudio(),
    keyframes: {},
  };

  const freezeClip: FreezeClip = {
    id: "freeze-1",
    kind: "freeze",
    trackId: "track-v1",
    assetId: "asset-main",
    startTime: 6,
    duration: 3,
    freezeSourceTime: 12.5,
    transform: makeTransform(),
    adjustments: makeAdjustments(),
    keyframes: {},
  };

  const imgClip: ImageClip = {
    id: "img-1",
    kind: "image",
    trackId: "track-v2",
    assetId: "asset-logo",
    startTime: 1,
    duration: 4,
    transform: makeTransform({ positionX: 120, positionY: -80, scaleX: 50, scaleY: 50 }),
    adjustments: makeAdjustments(),
    keyframes: {},
  };

  const textClip: TextClip = {
    id: "txt-1",
    kind: "text",
    trackId: "track-text",
    startTime: 1,
    duration: 5,
    style: {
      content: "CLUTCH!",
      fontFamily: "Impact",
      fontSize: 64,
      bold: true,
      italic: false,
      align: "center",
      color: "#FFFFFF",
      outlineColor: "#000000",
      outlineWidth: 4,
      bgColor: "#A855F7",
      bgOpacity: 0.8,
      bgPadding: 12,
      bgRadius: 8,
      shadowColor: "rgba(0,0,0,0.5)",
      shadowBlur: 6,
      shadowOffsetX: 2,
      shadowOffsetY: 2,
      inAnimation: "fade",
      inDurationSec: 0.3,
      outAnimation: "slide-up",
      outDurationSec: 0.3,
    },
    transform: makeTransform({ positionY: -200 }),
    keyframes: {},
  };

  const adjClip: AdjustmentClip = {
    id: "adj-1",
    kind: "adjustment",
    trackId: "track-adj",
    label: "Kino",
    startTime: 0,
    duration: 9,
    adjustments: makeAdjustments({ filterPreset: "cinematic", filterIntensity: 75 }),
    keyframes: {},
  };

  const audioClip: AudioClip = {
    id: "aud-1",
    kind: "audio",
    trackId: "track-a1",
    assetId: "asset-main",
    audioStreamIndex: 1,
    audioRole: "mic",
    startTime: 4,
    duration: 2,
    sourceIn: 10,
    sourceOut: 12,
    speed: 1,
    keepPitch: true,
    reversed: false,
    audio: makeAudio({ volumeDb: 3 }),
    keyframes: {
      volumeDb: [
        { id: "av1", localTime: 0, value: -6, easing: "linear" },
        { id: "av2", localTime: 2, value: 3, easing: "linear" },
      ],
    },
  };

  return {
    id: "proj-1",
    version: 1,
    name: "Test Montage",
    canvas: {
      aspectRatio: "16:9",
      width: 1920,
      height: 1080,
      fps: 60,
      backgroundMode: "black",
      backgroundColor: "#000000",
    },
    assets: {
      "asset-main": {
        id: "asset-main",
        kind: "video",
        name: "clip.mp4",
        filePath: "C:\\Clips\\clip.mp4",
        assetUrl: "asset://clip.mp4",
        durationSec: 20,
        fps: 60,
        width: 1920,
        height: 1080,
        hasVideo: true,
        audioStreams: [
          { index: 0, role: "game", channels: 2, sampleRate: 48000 },
          { index: 1, role: "mic", channels: 1, sampleRate: 48000 },
        ],
      },
      "asset-logo": {
        id: "asset-logo",
        kind: "image",
        name: "logo.png",
        filePath: "C:\\Clips\\logo.png",
        assetUrl: "asset://logo.png",
        durationSec: 5,
        fps: 60,
        width: 512,
        height: 512,
        hasVideo: true,
        audioStreams: [],
      },
    },
    tracks: {
      "track-v1": {
        id: "track-v1",
        kind: "video",
        role: "main",
        name: "V1",
        zIndex: 0,
        visible: true,
        muted: false,
        solo: false,
        locked: false,
        clipIds: ["v1-a", "v1-b", "freeze-1"],
      },
      "track-v2": {
        id: "track-v2",
        kind: "video",
        role: "overlay",
        name: "V2",
        zIndex: 1,
        visible: true,
        muted: false,
        solo: false,
        locked: false,
        clipIds: ["img-1"],
      },
      "track-adj": {
        id: "track-adj",
        kind: "adjustment",
        role: "adjustment",
        name: "Adj",
        zIndex: 2,
        visible: true,
        muted: false,
        solo: false,
        locked: false,
        clipIds: ["adj-1"],
      },
      "track-text": {
        id: "track-text",
        kind: "text",
        role: "text",
        name: "Text",
        zIndex: 3,
        visible: true,
        muted: false,
        solo: false,
        locked: false,
        clipIds: ["txt-1"],
      },
      "track-a1": {
        id: "track-a1",
        kind: "audio",
        role: "audio",
        name: "A1",
        zIndex: -1,
        visible: true,
        muted: false,
        solo: false,
        locked: false,
        clipIds: ["aud-1"],
      },
    },
    trackOrder: ["track-text", "track-adj", "track-v2", "track-v1", "track-a1"],
    clips: {
      "v1-a": v1a,
      "v1-b": v1b,
      "freeze-1": freezeClip,
      "img-1": imgClip,
      "txt-1": textClip,
      "adj-1": adjClip,
      "aud-1": audioClip,
    },
    transitions: {
      "tr-1": {
        id: "tr-1",
        trackId: "track-v1",
        leftClipId: "v1-a",
        rightClipId: "v1-b",
        type: "dissolve",
        durationSec: 5.0, // Should clamp to 0.45 * min(4, 2) = 0.9
      },
    },
    markers: [],
  };
}

describe("buildTimelineExportPayload", () => {
  it("maps multi-track clips, unique inputs, transitions clamping, keyframes, and text rasterization", async () => {
    const project = makeTestProject();
    const rasterCalls: string[] = [];

    const payload = await buildTimelineExportPayload(project, {
      preset: "high_quality",
      outputDirHint: "C:\\Clips\\exports",
      rasterizeTextClip: async (bytes, clipId) => {
        expect(bytes.byteLength).toBeGreaterThan(0);
        rasterCalls.push(clipId);
        return `C:\\Cache\\tmp_txt_${clipId}.png`;
      },
    });

    expect(payload.project_name).toBe("Test Montage");
    expect(payload.preset).toBe("high_quality");
    expect(payload.inputs).toHaveLength(2);

    const mainInput = payload.inputs.find((i) => i.id === "asset-main");
    expect(mainInput).toEqual({
      id: "asset-main",
      file_path: "C:\\Clips\\clip.mp4",
      kind: "video",
      audio_streams: 2,
      audio_track_roles: ["game", "mic"],
    });

    // Transitions clamped <= 0.45 * min(4, 2) = 0.9
    expect(payload.transitions).toHaveLength(1);
    expect(payload.transitions[0].duration_sec).toBeCloseTo(0.9, 5);
    expect(payload.transitions[0].transition_type).toBe("dissolve");

    // Text rasterization & cleanup
    expect(rasterCalls).toEqual(["txt-1"]);
    expect(payload.temp_files_to_cleanup).toEqual(["C:\\Cache\\tmp_txt_txt-1.png"]);
    const txtOut = payload.clips.find((c) => c.id === "txt-1");
    expect(txtOut?.raster_png_path).toBe("C:\\Cache\\tmp_txt_txt-1.png");
    expect(txtOut?.text_anim?.in_animation).toBe("fade");

    // Freeze frame, adjustment layer, audioDetached, reversed
    const v1bOut = payload.clips.find((c) => c.id === "v1-b");
    expect(v1bOut?.reversed).toBe(true);
    expect(v1bOut?.audio_detached).toBe(true);
    expect(v1bOut?.transform?.flip_h).toBe(true);

    const freezeOut = payload.clips.find((c) => c.id === "freeze-1");
    expect(freezeOut?.kind).toBe("freeze");
    expect(freezeOut?.source_in_sec).toBe(12.5);

    const adjOut = payload.clips.find((c) => c.id === "adj-1");
    expect(adjOut?.kind).toBe("adjustment");
    expect(adjOut?.adjustments?.filter_preset).toBe("cinematic");
    expect(adjOut?.adjustments?.filter_intensity).toBe(75);

    const audOut = payload.clips.find((c) => c.id === "aud-1");
    expect(audOut?.audio_stream_index).toBe(1);
    expect(audOut?.keyframes.volume_db).toHaveLength(2);
  });

  it("slices timeline cleanly for inPointSec / outPointSec including speed, reversed source bounds, and keyframes", async () => {
    const project = makeTestProject();

    // Slice [2, 5.5]:
    // v1-a (0..4, speed=2, source 2..10) -> overlaps 2..4 -> out start=0, dur=2, sourceIn=2+2*2=6, sourceOut=10
    // v1-b (4..6, reversed=true, speed=1, source 10..12) -> overlaps 4..5.5 -> trimRight=0.5 -> sourceIn=10.5, sourceOut=12
    const payload = await buildTimelineExportPayload(project, {
      preset: "discord_10mb",
      inPointSec: 2,
      outPointSec: 5.5,
      rasterizeTextClip: async (_b, id) => `C:\\Cache\\${id}.png`,
    });

    // Clips are pre-trimmed and rebased to 0, so in_point_sec / out_point_sec must be omitted
    expect(payload.in_point_sec).toBeUndefined();
    expect(payload.out_point_sec).toBeUndefined();

    const v1a = payload.clips.find((c) => c.id === "v1-a")!;
    expect(v1a.start_sec).toBeCloseTo(0, 5);
    expect(v1a.duration_sec).toBeCloseTo(2, 5);
    expect(v1a.source_in_sec).toBeCloseTo(6, 5);
    expect(v1a.source_out_sec).toBeCloseTo(10, 5);
    // Boundary opacity at t=2s on 0..4s 0->100 linear curve should be anchored at 50
    expect(v1a.keyframes.opacity?.[0].time_sec).toBeCloseTo(0, 5);
    expect(v1a.keyframes.opacity?.[0].value).toBeCloseTo(50, 5);
    // Fade in of 1s was fully before rangeStart=2s, so fade_in_sec becomes 0
    expect(v1a.audio?.fade_in_sec).toBe(0);
    expect(v1a.audio?.fade_out_sec).toBe(1);

    const v1b = payload.clips.find((c) => c.id === "v1-b")!;
    expect(v1b.start_sec).toBeCloseTo(2, 5);
    expect(v1b.duration_sec).toBeCloseTo(1.5, 5);
    expect(v1b.source_in_sec).toBeCloseTo(10.5, 5);
    expect(v1b.source_out_sec).toBeCloseTo(12, 5);

    // Freeze clip (6..9) is outside [2, 5.5]
    expect(payload.clips.find((c) => c.id === "freeze-1")).toBeUndefined();

    // Transition clamped to new sliced duration 0.45 * min(2, 1.5) = 0.675
    expect(payload.transitions[0].duration_sec).toBeCloseTo(0.675, 5);
  });

  it("omits hidden tracks and muted audio tracks and rejects invalid ranges or missing paths", async () => {
    const project = makeTestProject();
    project.tracks["track-text"].visible = false;
    project.tracks["track-a1"].muted = true;

    const payload = await buildTimelineExportPayload(project, {
      preset: "lossless",
    });

    expect(payload.clips.find((c) => c.id === "txt-1")).toBeUndefined();
    expect(payload.clips.find((c) => c.id === "aud-1")).toBeUndefined();
    expect(payload.temp_files_to_cleanup).toEqual([]);

    await expect(
      buildTimelineExportPayload(project, {
        preset: "lossless",
        inPointSec: 5,
        outPointSec: 3,
      }),
    ).rejects.toThrow(/outPointSec/);

    project.assets["asset-main"].filePath = undefined;
    await expect(
      buildTimelineExportPayload(project, { preset: "lossless" }),
    ).rejects.toThrow(/no local file path/);
  });
});

describe("mediaCache LOD & LRU", () => {
  it("selects discrete filmstrip and waveform LOD tiers", () => {
    expect(selectFilmstripLodInterval(10)).toBe(5.0);
    expect(selectFilmstripLodInterval(40)).toBe(2.0);
    expect(selectFilmstripLodInterval(150)).toBe(0.5);
    expect(selectFilmstripLodInterval(700)).toBe(0.1);

    expect(selectWaveformLodLevel(1)).toBe(4096);
    expect(selectWaveformLodLevel(5)).toBe(1024);
    expect(selectWaveformLodLevel(20)).toBe(256);
    expect(selectWaveformLodLevel(100)).toBe(64);
    expect(selectWaveformLodLevel(500)).toBe(64);
  });

  it("parses little-endian Int16 waveform peaks and downsamples in O(targetBins)", () => {
    const raw = new Int16Array([-16384, 16384, -32768, 32767, -8192, 8192, 0, 16384]);
    const bytes = new Uint8Array(raw.buffer.slice(0));
    const parsedFromBytes = parseWaveformPeaks(bytes);
    expect(Array.from(parsedFromBytes)).toEqual(Array.from(raw));

    const b64 = Buffer.from(bytes).toString("base64");
    const parsedFromBase64 = parseWaveformPeaks(b64);
    expect(Array.from(parsedFromBase64)).toEqual(Array.from(raw));

    const bins = downsampleWaveformPeaks(parsedFromBytes, 4, 0, 4, 2);
    expect(bins.length).toBe(4); // 2 bins * [min, max]
    expect(bins[0]).toBeCloseTo(-1, 3);
    expect(bins[1]).toBeCloseTo(32767 / 32768, 3);
    expect(bins[2]).toBeCloseTo(-0.25, 3);
    expect(bins[3]).toBeCloseTo(0.5, 3);
  });

  it("evicts LRU tiles and calls bitmap.close() on eviction and clear", () => {
    const closed: string[] = [];
    const makeBitmap = (id: string): ClosableBitmap => ({
      width: 160,
      height: 90,
      close: () => closed.push(id),
    });

    const cache = new FilmstripTileCache<ClosableBitmap>(2);
    cache.set("t1", makeBitmap("t1"));
    cache.set("t2", makeBitmap("t2"));
    // Touch t1 so t2 becomes LRU
    expect(cache.get("t1")).toBeDefined();
    cache.set("t3", makeBitmap("t3"));

    expect(closed).toEqual(["t2"]);
    expect(cache.has("t1")).toBe(true);
    expect(cache.has("t3")).toBe(true);

    cache.clear();
    expect(closed).toEqual(["t2", "t1", "t3"]);
    expect(cache.size).toBe(0);
  });

  it("deduplicates concurrent filmstrip tile requests", async () => {
    const mediaCache = new MediaCache<ClosableBitmap>(16);
    const fetcher = vi.fn(async () => ({
      width: 160,
      height: 90,
      close: () => {},
    }));

    const [a, b] = await Promise.all([
      mediaCache.requestTile("asset-1", 0.5, 1.1, fetcher),
      mediaCache.requestTile("asset-1", 0.5, 1.2, fetcher),
    ]);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });
});

describe("CanvasCompositor geometry & text rendering", () => {
  it("computes oriented bounding box corners for transformed clips", () => {
    const imgClip: ImageClip = {
      id: "img",
      kind: "image",
      trackId: "v2",
      assetId: "a1",
      startTime: 0,
      duration: 5,
      transform: makeTransform({
        positionX: 100,
        positionY: -50,
        scaleX: 50,
        scaleY: 50,
        rotation: 90,
      }),
      adjustments: makeAdjustments(),
      keyframes: {},
    };

    const bbox = computeClipBoundingBox(imgClip, 0, 1920, 1080, 1920, 1080);
    expect(bbox.centerX).toBe(1060);
    expect(bbox.centerY).toBe(490);
    expect(bbox.width).toBe(960);
    expect(bbox.height).toBe(540);
    // Top-left corner (-480, -270) rotated 90 deg -> (+270, -480) from center
    expect(bbox.corners[0].x).toBeCloseTo(1060 + 270, 3);
    expect(bbox.corners[0].y).toBeCloseTo(490 - 480, 3);
  });

  it("renders styled TextClip cleanly via renderTextLayerToContext", () => {
    const project = makeTestProject();
    const textClip = project.clips["txt-1"] as TextClip;
    const ops: string[] = [];

    const mockCtx = {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 0,
      lineJoin: "miter",
      miterLimit: 10,
      globalAlpha: 1,
      textBaseline: "alphabetic",
      textAlign: "start",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      save: () => ops.push("save"),
      restore: () => ops.push("restore"),
      translate: () => ops.push("translate"),
      rotate: () => ops.push("rotate"),
      scale: () => ops.push("scale"),
      beginPath: () => ops.push("beginPath"),
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      closePath: () => {},
      roundRect: () => ops.push("roundRect"),
      fill: () => ops.push("fill"),
      measureText: (t: string) => ({ width: t.length * 30 }) as TextMetrics,
      strokeText: (t: string) => ops.push(`strokeText:${t}`),
      fillText: (t: string) => ops.push(`fillText:${t}`),
    } as unknown as CanvasRenderingContext2D;

    renderTextLayerToContext(mockCtx, textClip, 1.0, 1920, 1080);

    expect(ops).toContain("roundRect");
    expect(ops).toContain("fill");
    expect(ops).toContain("strokeText:CLUTCH!");
    expect(ops).toContain("fillText:CLUTCH!");
  });

  it("forwards video_format and audio_format and skips text rasterization for audio-only", async () => {
    const project = makeTestProject();
    const rasterize = vi.fn(async (_bytes: Uint8Array, id: string) => `/tmp/${id}.png`);

    const videoPayload = await buildTimelineExportPayload(project, {
      preset: "high_quality",
      videoFormat: "mkv",
      audioFormat: "flac",
      rasterizeTextClip: rasterize,
    });
    expect(videoPayload.video_format).toBe("mkv");
    expect(videoPayload.audio_format).toBe("flac");
    expect(rasterize).toHaveBeenCalled();

    rasterize.mockClear();
    const audioPayload = await buildTimelineExportPayload(project, {
      preset: "high_quality",
      videoFormat: "none",
      audioFormat: "mp3",
      rasterizeTextClip: rasterize,
    });
    expect(audioPayload.video_format).toBe("none");
    expect(audioPayload.audio_format).toBe("mp3");
    expect(audioPayload.clips.some((c) => c.kind === "text")).toBe(false);
    expect(audioPayload.clips.some((c) => c.kind === "image")).toBe(false);
    expect(audioPayload.clips.some((c) => c.kind === "freeze")).toBe(false);
    expect(audioPayload.clips.some((c) => c.kind === "adjustment")).toBe(false);
    expect(rasterize).not.toHaveBeenCalled();
  });

  it("preserves outgoing segment easing on synthetic left-boundary keyframes and trims text_anim", async () => {
    const project = makeTestProject();
    const v1a = project.clips["v1-a"] as VideoClip;
    v1a.keyframes.opacity = [
      { id: "k1", localTime: 0, value: 0, easing: "ease-in-out" },
      { id: "k2", localTime: 4, value: 100, easing: "linear" },
    ];
    const txt = project.clips["txt-1"] as TextClip;
    // txt-1 spans 1..6, inDuration=0.3, outDuration=0.3
    // With range [1.1, 5.9], trimLeft=0.1 -> in=0.2, trimRight=0.1 -> out=0.2
    txt.style.inAnimation = "fade";
    txt.style.inDurationSec = 0.3;
    txt.style.outAnimation = "slide-up";
    txt.style.outDurationSec = 0.3;

    const payload = await buildTimelineExportPayload(project, {
      preset: "high_quality",
      inPointSec: 1.1,
      outPointSec: 5.9,
      rasterizeTextClip: async (_b, id) => `C:\\Cache\\${id}.png`,
    });

    const v1aOut = payload.clips.find((c) => c.id === "v1-a")!;
    expect(v1aOut.keyframes.opacity?.[0].time_sec).toBeCloseTo(0, 5);
    expect(v1aOut.keyframes.opacity?.[0].easing).toBe("ease-in-out");

    const txtOut = payload.clips.find((c) => c.id === "txt-1")!;
    expect(txtOut.text_anim?.in_animation).toBe("fade");
    expect(txtOut.text_anim?.in_duration_sec).toBeCloseTo(0.2, 5);
    expect(txtOut.text_anim?.out_animation).toBe("slide-up");
    expect(txtOut.text_anim?.out_duration_sec).toBeCloseTo(0.2, 5);

    // When fully trimmed past in/out animation durations, animations become "none" with 0 duration
    const heavyTrimPayload = await buildTimelineExportPayload(project, {
      preset: "high_quality",
      inPointSec: 2,
      outPointSec: 5,
      rasterizeTextClip: async (_b, id) => `C:\\Cache\\${id}.png`,
    });
    const heavyTxt = heavyTrimPayload.clips.find((c) => c.id === "txt-1")!;
    expect(heavyTxt.text_anim).toEqual({
      in_animation: "none",
      in_duration_sec: 0,
      out_animation: "none",
      out_duration_sec: 0,
    });
  });

  it("sanitizes track_volumes_pct to non-negative ints, keeps hidden video track audio, and cleans up temp PNGs on throw", async () => {
    const project = makeTestProject();
    const v1a = project.clips["v1-a"] as VideoClip;
    v1a.audio.trackVolumesPct = {
      game: 125.6,
      mic: -15,
      discord: Number.NaN,
    };
    // Hide V1 while keeping it unmuted: v1-a audio should survive as kind="audio",
    // v1-b (audioDetached=true) and freeze-1 (no audio) should be omitted.
    project.tracks["track-v1"].visible = false;

    const payload = await buildTimelineExportPayload(project, {
      preset: "high_quality",
      rasterizeTextClip: async (_b, id) => `C:\\Cache\\${id}.png`,
    });

    const v1aOut = payload.clips.find((c) => c.id === "v1-a");
    expect(v1aOut?.kind).toBe("audio");
    expect(v1aOut?.audio?.track_volumes_pct).toEqual({
      game: 126,
      mic: 0,
      discord: 0,
    });
    expect(payload.clips.find((c) => c.id === "v1-b")).toBeUndefined();
    expect(payload.clips.find((c) => c.id === "freeze-1")).toBeUndefined();

    // Temp PNG cleanup on throw
    const cleanupMock = vi.fn(async () => {});
    const failingProject = makeTestProject();
    // Place txt-1 on a lower zIndex so it rasterizes BEFORE a later missing-path failure
    failingProject.tracks["track-text"].zIndex = -10;
    failingProject.assets["asset-logo"].filePath = undefined;

    await expect(
      buildTimelineExportPayload(failingProject, {
        preset: "high_quality",
        rasterizeTextClip: async (_b, id) => `C:\\Cache\\tmp_${id}.png`,
        cleanupTempFiles: cleanupMock,
      }),
    ).rejects.toThrow(/no local file path/);

    expect(cleanupMock).toHaveBeenCalledTimes(1);
    expect(cleanupMock).toHaveBeenCalledWith(["C:\\Cache\\tmp_txt-1.png"]);
  });
});
