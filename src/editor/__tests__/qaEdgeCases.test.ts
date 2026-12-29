import { describe, expect, it } from "vitest";
import {
  addAdjustmentClip,
  addClipFromAsset,
  addMarker,
  addMediaAsset,
  addTextClip,
  addTrack,
  applyMainTrackMagnet,
  applyTransitionToAll,
  createInitialProject,
  deleteClips,
  deleteTransition,
  extractAudio,
  insertFreezeFrame,
  moveClips,
  pasteClips,
  rippleTrimLeft,
  rippleTrimRight,
  setTransition,
  slipClip,
  splitAllAtTime,
  splitClip,
  toggleReverse,
  trimClipEdge,
  updateClipProperties,
  updateTrackState,
  updateTransitionDuration,
} from "../commands";
import { buildTimelineExportPayload } from "../exportBuilder";
import {
  beginTransaction,
  cancelTransaction,
  commitTransaction,
  createHistoryState,
  pushHistory,
  redoHistory,
  undoHistory,
} from "../history";
import {
  compileKeyframeFfmpegExpr,
  evaluateClipTransform,
  evaluateClipVolumeDb,
  evaluateEasing,
  evaluateKeyframeChannel,
} from "../keyframes";
import {
  computeEdgeTrim,
  computeProjectDuration,
  computeSnappingCandidates,
  computeSplitClip,
  formatSmpteTimecode,
  parseSmpteTimecode,
  snapTimeToCandidates,
  snapToFrame,
} from "../math";
import {
  createDefaultViewportState,
  type AdjustmentClip,
  type AudioClip,
  type EasingMode,
  type FreezeClip,
  type MediaAsset,
  type ProjectState,
  type SnapGuide,
  type TextClip,
  type VideoClip,
} from "../types";

const FPS = 60;
const MIN_FRAME_DUR = 1 / FPS;

function makeVideoAsset(id = "asset-v", durationSec = 20): MediaAsset {
  return {
    id,
    kind: "video",
    name: `${id}.mp4`,
    filePath: `C:/clips/${id}.mp4`,
    assetUrl: `asset://${id}.mp4`,
    durationSec,
    fps: FPS,
    width: 1920,
    height: 1080,
    hasVideo: true,
    audioStreams: [
      { index: 0, role: "game", channels: 2, sampleRate: 48000 },
      { index: 1, role: "mic", channels: 1, sampleRate: 48000 },
    ],
  };
}

function makeAudioAsset(id = "asset-a", durationSec = 20): MediaAsset {
  return {
    id,
    kind: "audio",
    name: `${id}.mp3`,
    filePath: `C:/clips/${id}.mp3`,
    assetUrl: `asset://${id}.mp3`,
    durationSec,
    fps: FPS,
    width: 0,
    height: 0,
    hasVideo: false,
    audioStreams: [{ index: 0, role: "music", channels: 2, sampleRate: 48000 }],
  };
}

function setupMainTrackClips(durations: number[]): {
  project: ProjectState;
  clipIds: string[];
} {
  let p = createInitialProject({ canvas: { fps: FPS } });
  durations.forEach((dur, idx) => {
    const asset = makeVideoAsset(`v_${idx}`, dur);
    p = addMediaAsset(p, asset);
    p = addClipFromAsset(p, asset.id);
  });
  return { project: p, clipIds: [...p.tracks["V1"].clipIds] };
}

describe("QA Edge Cases: Split strictly at playhead", () => {
  it("splits VideoClip, AudioClip, TextClip, FreezeClip, and AdjustmentClip via splitClip with conservation", () => {
    let p = createInitialProject({ canvas: { fps: FPS } });
    const vAsset = makeVideoAsset("v1", 12);
    const aAsset = makeAudioAsset("a1", 12);
    p = addMediaAsset(p, vAsset);
    p = addMediaAsset(p, aAsset);
    p = addClipFromAsset(p, vAsset.id); // 0..12
    p = addClipFromAsset(p, aAsset.id, { startTime: 0 }); // 0..12
    p = addTextClip(p, 0, { duration: 12, style: { content: "QA Text" } });
    p = addAdjustmentClip(p, 0, {
      duration: 12,
      label: "Warm Grade",
      adjustments: { temperature: 25 },
    });

    const vId = p.tracks["V1"].clipIds[0];
    // Insert a 4s FreezeClip inside V1 at 4s (splits V1 into [0..4], Freeze[4..8], [8..16])
    p = insertFreezeFrame(p, vId, 4, 4);
    const freezeId = p.tracks["V1"].clipIds[1];
    const audioId = p.tracks["A1"].clipIds[0];
    const textId = p.tracks["T1"].clipIds[0];
    const adjId = p.tracks["ADJ1"].clipIds[0];

    expect((p.clips[freezeId] as FreezeClip).kind).toBe("freeze");

    // Split each clip type individually via splitClip
    const vLeftId = p.tracks["V1"].clipIds[0];
    const vLeftBefore = p.clips[vLeftId] as VideoClip;
    p = splitClip(p, vLeftId, 1.5);
    const [vL, vR] = [
      p.clips[p.tracks["V1"].clipIds[0]] as VideoClip,
      p.clips[p.tracks["V1"].clipIds[1]] as VideoClip,
    ];
    expect(vL.duration + vR.duration).toBeCloseTo(vLeftBefore.duration, 5);
    expect(vL.sourceOut - vL.sourceIn + (vR.sourceOut - vR.sourceIn)).toBeCloseTo(
      vLeftBefore.sourceOut - vLeftBefore.sourceIn,
      5,
    );
    expect(vL.sourceOut).toBeCloseTo(vR.sourceIn, 5);

    const freezeBefore = p.clips[freezeId] as FreezeClip;
    p = splitClip(p, freezeId, 6);
    const freezeSplitIds = p.tracks["V1"].clipIds.filter(
      (id) => p.clips[id].kind === "freeze",
    );
    expect(freezeSplitIds).toHaveLength(2);
    const fL = p.clips[freezeSplitIds[0]] as FreezeClip;
    const fR = p.clips[freezeSplitIds[1]] as FreezeClip;
    expect(fL.duration).toBeCloseTo(2, 5);
    expect(fR.duration).toBeCloseTo(2, 5);
    expect(fR.startTime).toBeCloseTo(6, 5);
    expect(fL.freezeSourceTime).toBe(freezeBefore.freezeSourceTime);
    expect(fR.freezeSourceTime).toBe(freezeBefore.freezeSourceTime);

    p = splitClip(p, audioId, 5);
    const [aL, aR] = p.tracks["A1"].clipIds.map((id) => p.clips[id] as AudioClip);
    expect(aL.duration + aR.duration).toBeCloseTo(12, 5);
    expect(aL.sourceOut).toBeCloseTo(aR.sourceIn, 5);
    expect(aR.audioStreamIndex).toBe(aL.audioStreamIndex);
    expect(aR.audioRole).toBe(aL.audioRole);

    p = splitClip(p, textId, 5);
    const [tL, tR] = p.tracks["T1"].clipIds.map((id) => p.clips[id] as TextClip);
    expect(tL.duration).toBeCloseTo(5, 5);
    expect(tR.duration).toBeCloseTo(7, 5);
    expect(tR.style.content).toBe("QA Text");

    p = splitClip(p, adjId, 7);
    const [adjL, adjR] = p.tracks["ADJ1"].clipIds.map((id) => p.clips[id] as AdjustmentClip);
    expect(adjL.duration).toBeCloseTo(7, 5);
    expect(adjR.duration).toBeCloseTo(5, 5);
    expect(adjR.label).toBe("Warm Grade");
    expect(adjR.adjustments.temperature).toBe(25);
  });

  it("conserves sourceIn/sourceOut/duration when splitting speed-adjusted and reversed clips", () => {
    const cases = [
      { speed: 0.25, reversed: false, splitAt: 4 },
      { speed: 2, reversed: false, splitAt: 1.5 },
      { speed: 4, reversed: false, splitAt: 1 },
      { speed: 2, reversed: true, splitAt: 1.5 },
      { speed: 0.25, reversed: true, splitAt: 8 },
    ];

    for (const tc of cases) {
      const asset = makeVideoAsset("spd", 20);
      const baseClip: VideoClip = {
        id: "vc",
        kind: "video",
        trackId: "V1",
        assetId: asset.id,
        startTime: 0,
        duration: 8 / tc.speed,
        sourceIn: 4,
        sourceOut: 12,
        speed: tc.speed,
        keepPitch: true,
        reversed: tc.reversed,
        audioDetached: false,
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
        adjustments: {
          filterPreset: "none",
          filterIntensity: 100,
          brightness: 0,
          contrast: 0,
          saturation: 0,
          temperature: 0,
          vignette: 0,
        },
        audio: {
          volumeDb: 0,
          muted: false,
          fadeInSec: 0,
          fadeOutSec: 0,
          trackVolumesPct: {},
          trackMutes: {},
        },
        keyframes: {},
      };

      const res = computeSplitClip(baseClip, tc.splitAt, FPS, "vc_r");
      expect(res).not.toBeNull();
      const { left, right } = res!;

      expect(left.duration + right.duration).toBeCloseTo(baseClip.duration, 5);
      expect(right.startTime).toBeCloseTo(snapToFrame(tc.splitAt, FPS), 5);
      expect(left.speed).toBe(tc.speed);
      expect(right.speed).toBe(tc.speed);
      expect(left.reversed).toBe(tc.reversed);
      expect(right.reversed).toBe(tc.reversed);

      const leftSpan = left.sourceOut - left.sourceIn;
      const rightSpan = right.sourceOut - right.sourceIn;
      expect(leftSpan).toBeCloseTo(left.duration * tc.speed, 4);
      expect(rightSpan).toBeCloseTo(right.duration * tc.speed, 4);
      expect(leftSpan + rightSpan).toBeCloseTo(baseClip.sourceOut - baseClip.sourceIn, 4);
    }
  });

  it("treats splits at exact boundaries, sub-frame margins, or outside clip bounds as no-ops", () => {
    const { project: p, clipIds } = setupMainTrackClips([5, 5]);
    const [c1, c2] = clipIds;

    // Exact start & end boundaries on c1 [0..5]
    expect(splitClip(p, c1, 0)).toBe(p);
    expect(splitClip(p, c1, 5)).toBe(p);
    // Out of bounds
    expect(splitClip(p, c1, -2)).toBe(p);
    expect(splitClip(p, c1, 8)).toBe(p);
    // Less than 1 frame away from start/end
    expect(splitClip(p, c1, MIN_FRAME_DUR * 0.4)).toBe(p);
    expect(splitClip(p, c1, 5 - MIN_FRAME_DUR * 0.4)).toBe(p);

    // splitAllAtTime at exact V1 boundary t=5 only splits overlapping T1/ADJ1/A1/Freeze, not c1/c2
    let multi = addTextClip(p, 2, { duration: 6 }); // 2..8
    multi = addAdjustmentClip(multi, 2, { duration: 6 }); // 2..8
    multi = addTrack(multi, "video"); // V2
    const freeze: FreezeClip = {
      id: "frz-span",
      kind: "freeze",
      trackId: "V2",
      assetId: "v_0",
      startTime: 3,
      duration: 4,
      freezeSourceTime: 1,
      transform: (multi.clips[c1] as VideoClip).transform,
      adjustments: (multi.clips[c1] as VideoClip).adjustments,
      keyframes: {},
    };
    multi = {
      ...multi,
      clips: { ...multi.clips, [freeze.id]: freeze },
      tracks: {
        ...multi.tracks,
        V2: { ...multi.tracks["V2"], clipIds: [freeze.id] },
      },
    };

    const afterSplitAll = splitAllAtTime(multi, 5);
    expect(afterSplitAll.tracks["V1"].clipIds).toEqual([c1, c2]);
    expect(afterSplitAll.tracks["T1"].clipIds).toHaveLength(2);
    expect(afterSplitAll.tracks["ADJ1"].clipIds).toHaveLength(2);
    expect(afterSplitAll.tracks["V2"].clipIds).toHaveLength(2);
  });
});

describe("QA Edge Cases: Edge-trim (left & right)", () => {
  it.each([
    { speed: 0.25, reversed: false },
    { speed: 1, reversed: false },
    { speed: 2, reversed: false },
    { speed: 4, reversed: false },
    { speed: 1, reversed: true },
    { speed: 2, reversed: true },
  ])(
    "updates sourceIn/sourceOut/startTime/duration and clamps at 0, asset.durationSec, and 1/fps (speed=$speed, reversed=$reversed)",
    ({ speed, reversed }) => {
      const assetDuration = 20;
      const sourceIn = 4;
      const sourceOut = 12;
      const duration = (sourceOut - sourceIn) / speed;
      const startTime = 10;

      const clip: VideoClip = {
        id: "trim-c",
        kind: "video",
        trackId: "V2",
        assetId: "a",
        startTime,
        duration,
        sourceIn,
        sourceOut,
        speed,
        keepPitch: true,
        reversed,
        audioDetached: false,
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
        adjustments: {
          filterPreset: "none",
          filterIntensity: 100,
          brightness: 0,
          contrast: 0,
          saturation: 0,
          temperature: 0,
          vignette: 0,
        },
        audio: {
          volumeDb: 0,
          muted: false,
          fadeInSec: 0,
          fadeOutSec: 0,
          trackVolumesPct: {},
          trackMutes: {},
        },
        keyframes: {},
      };

      // Left inward by 1s
      const leftIn = computeEdgeTrim(clip, "left", startTime + 1, FPS, assetDuration);
      expect(leftIn.startTime).toBeCloseTo(startTime + 1, 4);
      expect(leftIn.duration).toBeCloseTo(duration - 1, 4);
      expect((leftIn.sourceOut! - leftIn.sourceIn!) / speed).toBeCloseTo(leftIn.duration, 4);
      if (!reversed) {
        expect(leftIn.sourceIn).toBeCloseTo(sourceIn + speed, 4);
        expect(leftIn.sourceOut).toBeCloseTo(sourceOut, 4);
      } else {
        expect(leftIn.sourceOut).toBeCloseTo(sourceOut - speed, 4);
        expect(leftIn.sourceIn).toBeCloseTo(sourceIn, 4);
      }

      // Left outward past source bound clamps against 0 (forward) or assetDuration (reversed) and timeline >= 0
      const leftOut = computeEdgeTrim(clip, "left", -50, FPS, assetDuration);
      expect(leftOut.startTime).toBeGreaterThanOrEqual(0);
      expect(leftOut.sourceIn!).toBeGreaterThanOrEqual(0);
      expect(leftOut.sourceOut!).toBeLessThanOrEqual(assetDuration);
      expect((leftOut.sourceOut! - leftOut.sourceIn!) / speed).toBeCloseTo(leftOut.duration, 4);

      // Right outward past asset bound clamps against assetDuration (forward) or 0 (reversed)
      const rightOut = computeEdgeTrim(clip, "right", 500, FPS, assetDuration);
      expect(rightOut.startTime).toBe(startTime);
      expect(rightOut.sourceIn!).toBeGreaterThanOrEqual(0);
      expect(rightOut.sourceOut!).toBeLessThanOrEqual(assetDuration);
      if (!reversed) {
        expect(rightOut.sourceOut).toBeCloseTo(assetDuration, 4);
      } else {
        expect(rightOut.sourceIn).toBeCloseTo(0, 4);
      }

      // Left/Right trim below 1/fps clamps to 1/fps minDuration
      const leftMin = computeEdgeTrim(clip, "left", startTime + duration, FPS, assetDuration);
      expect(leftMin.duration).toBeCloseTo(MIN_FRAME_DUR, 5);
      const rightMin = computeEdgeTrim(clip, "right", startTime, FPS, assetDuration);
      expect(rightMin.duration).toBeCloseTo(MIN_FRAME_DUR, 5);
    },
  );

  it("enforces non-overlap on trimClipEdge when magnet is off and clamps non-AV clips", () => {
    let p = createInitialProject({ canvas: { fps: FPS } });
    const asset = makeVideoAsset("v", 20);
    p = addMediaAsset(p, asset);
    p = addClipFromAsset(p, asset.id, { sourceIn: 2, sourceOut: 6 }); // 0..4
    p = addClipFromAsset(p, asset.id, { sourceIn: 2, sourceOut: 6 }); // 4..8
    const [, c2] = p.tracks["V1"].clipIds;

    // With magnet=false, c2 left trim cannot cross c1's end (4s)
    const trimmed = trimClipEdge(p, c2, "left", 2, { magnet: false, linkage: true });
    expect(trimmed.clips[c2].startTime).toBeCloseTo(4, 5);
    expect(trimmed.clips[c2].duration).toBeCloseTo(4, 5);

    // Non-AV (TextClip) clamping
    let pText = addTextClip(p, 5, { duration: 4 });
    const tId = pText.tracks["T1"].clipIds[0];
    pText = trimClipEdge(pText, tId, "left", -3, { magnet: false, linkage: false });
    expect(pText.clips[tId].startTime).toBe(0);
    expect(pText.clips[tId].duration).toBeCloseTo(9, 5);

    pText = trimClipEdge(pText, tId, "right", 0, { magnet: false, linkage: false });
    expect(pText.clips[tId].duration).toBeCloseTo(MIN_FRAME_DUR, 5);
  });
});

describe("QA Edge Cases: Q/W ripple trim and Ripple Delete with linkage", () => {
  it("Q/W ripple trim shifts linked clips only when linkage=true and handles reversed clips & no-op bounds", () => {
    const { project: p0, clipIds } = setupMainTrackClips([10, 10]);
    const [c1, c2] = clipIds;
    let p = extractAudio(p0, c2);
    const linkedAudioId = (p.clips[c2] as VideoClip).linkedClipId!;

    // Invalid boundary playhead -> no-op
    expect(rippleTrimLeft(p, c1, 0)).toBe(p);
    expect(rippleTrimLeft(p, c1, 10)).toBe(p);
    expect(rippleTrimRight(p, c1, 0)).toBe(p);
    expect(rippleTrimRight(p, c1, 10)).toBe(p);

    // With linkage=false: c2 moves left by 2s, linkedAudio stays at 10s
    const noLink = rippleTrimLeft(p, c1, 2, { linkage: false });
    expect(noLink.clips[c1].duration).toBeCloseTo(8, 5);
    expect(noLink.clips[c2].startTime).toBeCloseTo(8, 5);
    expect(noLink.clips[linkedAudioId].startTime).toBeCloseTo(10, 5);

    // With linkage=true: c2 and linkedAudio both shift left by 2s -> 8s
    p = rippleTrimLeft(p, c1, 2, { linkage: true });
    expect(p.clips[c2].startTime).toBeCloseTo(8, 5);
    expect(p.clips[linkedAudioId].startTime).toBeCloseTo(8, 5);

    // W (rippleTrimRight) with linkage=true trims c1 at 5s -> removes 3s -> c2 and linkedAudio at 5s
    p = rippleTrimRight(p, c1, 5, { linkage: true });
    expect(p.clips[c1].duration).toBeCloseTo(5, 5);
    expect(p.clips[c2].startTime).toBeCloseTo(5, 5);
    expect(p.clips[linkedAudioId].startTime).toBeCloseTo(5, 5);

    // Reversed clip Q/W trim adjusts sourceOut (left) and sourceIn (right)
    p = toggleReverse(p, c1);
    const beforeRev = p.clips[c1] as VideoClip;
    p = rippleTrimLeft(p, c1, 1, { linkage: true });
    const afterRevLeft = p.clips[c1] as VideoClip;
    expect(afterRevLeft.sourceIn).toBeCloseTo(beforeRev.sourceIn, 5);
    expect(afterRevLeft.sourceOut).toBeCloseTo(beforeRev.sourceOut - 1, 5);
  });

  it("ripple delete closes gaps on V1, respects linkage toggle, and clears dangling linkedClipId", () => {
    const { project: p0, clipIds } = setupMainTrackClips([5, 5, 5]);
    const [c1, c2, c3] = clipIds;
    let p = extractAudio(p0, c2);
    p = extractAudio(p, c3);
    const c2AudioId = (p.clips[c2] as VideoClip).linkedClipId!;
    const c3AudioId = (p.clips[c3] as VideoClip).linkedClipId!;

    // Ripple delete c2 with linkage=false -> c3 moves to 5, c3Audio stays at 10, c2Audio link cleared
    const resNoLink = deleteClips(p, [c2], { ripple: true, magnet: false, linkage: false });
    expect(resNoLink.clips[c3].startTime).toBeCloseTo(5, 5);
    expect(resNoLink.clips[c3AudioId].startTime).toBeCloseTo(10, 5);
    expect(resNoLink.clips[c2AudioId].linkedClipId).toBeUndefined();

    // Ripple delete c2 with linkage=true -> c3 and c3Audio both shift to 5
    const resLink = deleteClips(p, [c2], { ripple: true, magnet: false, linkage: true });
    expect(resLink.clips[c3].startTime).toBeCloseTo(5, 5);
    expect(resLink.clips[c3AudioId].startTime).toBeCloseTo(5, 5);
    expect(resLink.clips[c1].startTime).toBe(0);
  });
});

describe("QA Edge Cases: Main Track Magnet (P)", () => {
  it("closes gaps automatically when magnet is enabled vs allows free placement when disabled", () => {
    const { project: p0, clipIds } = setupMainTrackClips([5, 5]);
    const [c1, c2] = clipIds;

    // Free placement with magnet=false leaves gap [5..12]
    const withGap = moveClips(p0, [c2], 7, undefined, {
      magnet: false,
      linkage: false,
      preventOverlap: true,
    });
    expect(withGap.clips[c1].startTime).toBe(0);
    expect(withGap.clips[c2].startTime).toBeCloseTo(12, 5);

    // Non-ripple delete with magnet=false leaves gap [0..5] empty
    const gapAtZero = deleteClips(withGap, [c1], {
      ripple: false,
      magnet: false,
      linkage: false,
    });
    expect(gapAtZero.clips[c2].startTime).toBeCloseTo(12, 5);

    // Magnet ON via moveClips or applyMainTrackMagnet closes gaps from t=0
    const closed = applyMainTrackMagnet(gapAtZero, { linkage: true });
    expect(closed.clips[c2].startTime).toBe(0);

    // Verify linkage shift during applyMainTrackMagnet
    let pLinked = extractAudio(withGap, c2);
    const audioId = (pLinked.clips[c2] as VideoClip).linkedClipId!;
    expect(pLinked.clips[audioId].startTime).toBeCloseTo(12, 5);
    pLinked = applyMainTrackMagnet(pLinked, { linkage: true });
    expect(pLinked.clips[c2].startTime).toBeCloseTo(5, 5);
    expect(pLinked.clips[audioId].startTime).toBeCloseTo(5, 5);
  });
});

describe("QA Edge Cases: Auto Snapping (N) and SnapGuide", () => {
  it("collects playhead, clip edges, and markers while excluding dragged clips and respecting pixel tolerance", () => {
    const { project: p, clipIds } = setupMainTrackClips([5, 5]);
    const [, c2] = clipIds;
    const pWithMarker = addMarker(p, { timeSec: 7.5, label: "Peak" });

    const vp = createDefaultViewportState({
      playheadSec: 3.2,
      inPointSec: 1.0,
      outPointSec: 9.0,
      pixelsPerSecond: 100,
    });

    // Exclude c2 (5..10): c2's 10s end is excluded, c1's 0 and 5 remain, plus playhead 3.2, in 1.0, out 9.0, marker 7.5
    const cands = computeSnappingCandidates(pWithMarker, vp, [c2]);
    expect(cands).toEqual([0, 1, 3.2, 5, 7.5, 9]);

    // Within 8px at 100 pps => tolerance is 0.08s
    const snapPlayhead = snapTimeToCandidates(3.26, cands, 100, 8);
    expect(snapPlayhead).toEqual({ snappedTime: 3.2, snapped: true, guideSec: 3.2 });
    const guide: SnapGuide | null =
      snapPlayhead.snapped && snapPlayhead.guideSec !== null
        ? { axis: "timeline", position: snapPlayhead.guideSec }
        : null;
    expect(guide).toEqual({ axis: "timeline", position: 3.2 });

    const snapMarker = snapTimeToCandidates(7.44, cands, 100, 8);
    expect(snapMarker).toEqual({ snappedTime: 7.5, snapped: true, guideSec: 7.5 });

    // Outside 8px at 100 pps (0.09s > 0.08s) -> no snap
    const miss = snapTimeToCandidates(7.59, cands, 100, 8);
    expect(miss).toEqual({ snappedTime: 7.59, snapped: false, guideSec: null });

    // Zoom-dependent pixel tolerance: 0.06s snaps at 100 pps (6px <= 8px) but misses at 200 pps (12px > 8px)
    expect(snapTimeToCandidates(5.06, cands, 100, 8).snapped).toBe(true);
    expect(snapTimeToCandidates(5.06, cands, 200, 8).snapped).toBe(false);

    // Closest candidate wins when two candidates are within tolerance
    const tightCands = [5.0, 5.05];
    expect(snapTimeToCandidates(5.04, tightCands, 100, 8).snappedTime).toBe(5.05);
  });
});

describe("QA Edge Cases: Keyframe interpolation & FFmpeg expr", () => {
  it.each<{
    easing: EasingMode;
    samples: Array<[number, number]>;
  }>([
    {
      easing: "linear",
      samples: [
        [-0.5, 0],
        [0, 0],
        [0.25, 0.25],
        [0.5, 0.5],
        [0.75, 0.75],
        [1, 1],
        [1.5, 1],
      ],
    },
    {
      easing: "ease-in",
      samples: [
        [0, 0],
        [0.25, 0.0625],
        [0.5, 0.25],
        [0.75, 0.5625],
        [1, 1],
      ],
    },
    {
      easing: "ease-out",
      samples: [
        [0, 0],
        [0.25, 0.4375],
        [0.5, 0.75],
        [0.75, 0.9375],
        [1, 1],
      ],
    },
    {
      easing: "ease-in-out",
      samples: [
        [0, 0],
        [0.25, 0.15625],
        [0.5, 0.5],
        [0.75, 0.84375],
        [1, 1],
      ],
    },
    {
      easing: "step",
      samples: [
        [0, 0],
        [0.5, 0],
        [0.9999, 0],
        [1, 1],
      ],
    },
  ])("interpolates $easing easing accurately and clamps boundaries", ({ easing, samples }) => {
    for (const [t, expected] of samples) {
      expect(evaluateEasing(t, easing)).toBeCloseTo(expected, 6);
    }
    expect(evaluateEasing(Number.NaN, easing)).toBe(0);
  });

  it("handles unsorted keyframes, boundary clamping, and transform/volume range clamping", () => {
    const kfs = [
      { id: "k2", localTime: 4, value: 200, easing: "linear" as const },
      { id: "k1", localTime: 1, value: -50, easing: "ease-in" as const },
    ];
    // Boundary clamping outside [1, 4]
    expect(evaluateKeyframeChannel(kfs, -2, 0)).toBe(-50);
    expect(evaluateKeyframeChannel(kfs, 1, 0)).toBe(-50);
    expect(evaluateKeyframeChannel(kfs, 4, 0)).toBe(200);
    expect(evaluateKeyframeChannel(kfs, 10, 0)).toBe(200);

    // Midpoint at t=2.5 (u=0.5, ease-in => 0.25): -50 + 250 * 0.25 = 12.5
    expect(evaluateKeyframeChannel(kfs, 2.5, 0)).toBeCloseTo(12.5, 5);

    // Transform opacity clamped to [0..100], volumeDb clamped to [-60..20]
    const { project: pK, clipIds: kIds } = setupMainTrackClips([5]);
    const vClip = pK.clips[kIds[0]] as VideoClip;
    const clampedClip: VideoClip = {
      ...vClip,
      keyframes: {
        opacity: kfs,
        volumeDb: [
          { id: "v1", localTime: 0, value: -120, easing: "linear" },
          { id: "v2", localTime: 5, value: 50, easing: "linear" },
        ],
      },
    };
    expect(evaluateClipTransform(clampedClip, 1).opacity).toBe(0);
    expect(evaluateClipTransform(clampedClip, 4).opacity).toBe(100);
    expect(evaluateClipVolumeDb(clampedClip, 0)).toBe(-60);
    expect(evaluateClipVolumeDb(clampedClip, 5)).toBe(20);
  });

  it("compiles compileKeyframeFfmpegExpr for all 5 easing modes, single/duplicate points, and clamps to clipDuration", () => {
    // Empty & single
    expect(compileKeyframeFfmpegExpr([], 42, 5)).toBe("42");
    expect(
      compileKeyframeFfmpegExpr(
        [{ id: "s", localTime: 2, value: 75, easing: "linear" }],
        0,
        5,
      ),
    ).toBe("75");

    // Duplicate timestamps (dt <= 1e-6) should not emit division by zero
    const dupExpr = compileKeyframeFfmpegExpr(
      [
        { id: "d1", localTime: 2, value: 10, easing: "linear" },
        { id: "d2", localTime: 2, value: 90, easing: "linear" },
      ],
      0,
      5,
    );
    expect(dupExpr).not.toContain("/0");

    // All 5 easings + clamping outside [0, 5]
    const multiExpr = compileKeyframeFfmpegExpr(
      [
        { id: "k0", localTime: -2, value: 0, easing: "linear" },
        { id: "k1", localTime: 1, value: 10, easing: "ease-in" },
        { id: "k2", localTime: 2, value: 30, easing: "ease-out" },
        { id: "k3", localTime: 3, value: 60, easing: "ease-in-out" },
        { id: "k4", localTime: 4, value: 80, easing: "step" },
        { id: "k5", localTime: 10, value: 100, easing: "linear" },
      ],
      0,
      5,
    );
    expect(multiExpr).toContain("if(lt(t,0),0,");
    expect(multiExpr).toContain("between(t,0,1)");
    expect(multiExpr).toContain("pow(((t-1)/1),2)");
    expect(multiExpr).toContain("1-pow(1-((t-2)/1),2)");
    expect(multiExpr).toContain("pow(((t-3)/1),2)*(3-2*((t-3)/1))");
    expect(multiExpr).toContain("if(lt(t,5),80,100)");
  });
});

describe("QA Edge Cases: Undo/Redo history & transactions", () => {
  it("groups drags into a single transaction, ignores empty/cancel, and handles empty undo/redo safely", () => {
    const { project: p0, clipIds } = setupMainTrackClips([5]);
    const [c1] = clipIds;
    let hist = createHistoryState();

    // Empty undo/redo safety
    expect(undoHistory(hist, p0)).toEqual({ history: hist, project: p0 });
    expect(redoHistory(hist, p0)).toEqual({ history: hist, project: p0 });

    // Commit without begin -> no-op
    expect(commitTransaction(hist, p0)).toBe(hist);

    // Commit with cloned-but-equal state -> no-op and clears baseline
    const p0Clone: ProjectState = JSON.parse(JSON.stringify(p0));
    hist = beginTransaction(hist, "NoOp", p0);
    hist = commitTransaction(hist, p0Clone, 100);
    expect(hist.past).toHaveLength(0);
    expect(hist.transactionBaseline).toBeNull();

    // Begin -> cancel discards baseline
    hist = beginTransaction(hist, "Cancelled", p0);
    hist = cancelTransaction(hist);
    expect(hist.transactionBaseline).toBeNull();
    expect(hist.past).toHaveLength(0);

    // Multi-step drag committed as 1 undo step
    const pDraft1 = updateClipProperties(p0, c1, { transform: { positionX: 25 } });
    const pFinal = updateClipProperties(pDraft1, c1, { transform: { positionX: 120 } });
    hist = beginTransaction(hist, "Drag Position", p0);
    hist = commitTransaction(hist, pFinal, 200);
    expect(hist.past).toHaveLength(1);
    expect(hist.past[0].before).toBe(p0);
    expect(hist.past[0].after).toBe(pFinal);

    // Undo then new push clears future
    const afterUndo = undoHistory(hist, pFinal);
    expect(afterUndo.project).toBe(p0);
    expect(afterUndo.history.future).toHaveLength(1);

    const pBranch = updateClipProperties(p0, c1, { transform: { opacity: 50 } });
    const branchedHist = pushHistory(afterUndo.history, "Opacity", p0, pBranch, undefined, 500);
    expect(branchedHist.future).toHaveLength(0);
    expect(branchedHist.past).toHaveLength(1);
  });

  it("coalesces at exact 400ms boundary, splits at 401ms, and caps past at 100 entries", () => {
    const { project: p0, clipIds } = setupMainTrackClips([5]);
    const [c1] = clipIds;
    let hist = createHistoryState();

    const p1 = updateClipProperties(p0, c1, { adjustments: { brightness: 5 } });
    const p2 = updateClipProperties(p1, c1, { adjustments: { brightness: 10 } });
    const p3 = updateClipProperties(p2, c1, { adjustments: { brightness: 15 } });
    const p4 = updateClipProperties(p3, c1, { adjustments: { contrast: 10 } });

    hist = pushHistory(hist, "B1", p0, p1, "slider:b", 1000);
    // Exact 400ms boundary coalesces
    hist = pushHistory(hist, "B2", p1, p2, "slider:b", 1400);
    expect(hist.past).toHaveLength(1);
    expect(hist.past[0].after).toBe(p2);

    // 401ms starts a new entry
    hist = pushHistory(hist, "B3", p2, p3, "slider:b", 1801);
    expect(hist.past).toHaveLength(2);

    // Different coalesceKey within 400ms does not coalesce
    hist = pushHistory(hist, "C1", p3, p4, "slider:c", 1900);
    expect(hist.past).toHaveLength(3);

    // Cap at 100 entries and verify oldest evicted
    let cur = p4;
    for (let i = 0; i < 105; i++) {
      const next = updateClipProperties(cur, c1, { adjustments: { saturation: i - 50 } });
      hist = pushHistory(hist, `Sat ${i}`, cur, next, undefined, 3000 + i * 500);
      cur = next;
    }
    expect(hist.past).toHaveLength(100);
    expect(hist.past[0].label).toBe("Sat 5");
    expect(hist.past[99].label).toBe("Sat 104");
  });
});

describe("QA Edge Cases: Empty timeline, clamping, reverse >120s, and locked tracks", () => {
  it("handles empty timeline across duration, splitAllAtTime, magnet, and exportBuilder", async () => {
    const empty = createInitialProject({ name: "Empty" });
    expect(computeProjectDuration(empty)).toBe(0);
    expect(splitAllAtTime(empty, 2)).toBe(empty);
    expect(applyMainTrackMagnet(empty)).toBe(empty);

    const payload = await buildTimelineExportPayload(empty, { preset: "high_quality" });
    expect(payload.project_name).toBe("Empty");
    expect(payload.inputs).toEqual([]);
    expect(payload.clips).toEqual([]);
    expect(payload.transitions).toEqual([]);
    expect(payload.temp_files_to_cleanup).toEqual([]);
  });

  it("clamps negative times and 0-frame durations across math and commands", () => {
    expect(Object.is(snapToFrame(-0, FPS), 0)).toBe(true);
    expect(snapToFrame(Number.NaN, FPS)).toBe(0);
    expect(formatSmpteTimecode(-10, FPS)).toBe("00:00:00:00");
    expect(parseSmpteTimecode("-00:00:01:00", FPS)).toBeNull();

    let p = createInitialProject({ canvas: { fps: FPS } });
    const vAsset = makeVideoAsset("v", 10);
    p = addMediaAsset(p, vAsset);
    p = addClipFromAsset(p, vAsset.id, { startTime: -5 });
    p = addTextClip(p, -3, { duration: 0 });
    p = addAdjustmentClip(p, -2, { duration: -1 });
    p = addMarker(p, { timeSec: -4, label: "Neg" });

    const vId = p.tracks["V1"].clipIds[0];
    const tId = p.tracks["T1"].clipIds[0];
    const adjId = p.tracks["ADJ1"].clipIds[0];

    expect(p.clips[vId].startTime).toBe(0);
    expect(p.clips[tId].startTime).toBe(0);
    expect(p.clips[tId].duration).toBeCloseTo(MIN_FRAME_DUR, 5);
    expect(p.clips[adjId].startTime).toBe(0);
    expect(p.clips[adjId].duration).toBeCloseTo(MIN_FRAME_DUR, 5);
    expect(p.markers[0].timeSec).toBe(0);

    // Moving or pasting at negative time clamps to >= 0
    const moved = moveClips(p, [vId], -50, undefined, {
      magnet: false,
      linkage: false,
      preventOverlap: false,
    });
    expect(moved.clips[vId].startTime).toBe(0);

    const pasted = pasteClips(p, [p.clips[tId]], -10);
    const newTextClip = Object.values(pasted.clips).find(
      (c) => c.kind === "text" && c.id !== tId,
    )!;
    expect(newTextClip.startTime).toBe(0);
  });

  it("enforces exact 120s reverse boundary and rejects >120s or non-AV clips", () => {
    let p = createInitialProject({ canvas: { fps: FPS } });
    const exact120 = makeVideoAsset("v120", 120);
    const over120 = makeVideoAsset("v121", 121);
    const longAudio = makeAudioAsset("a121", 125);
    p = addMediaAsset(p, exact120);
    p = addMediaAsset(p, over120);
    p = addMediaAsset(p, longAudio);
    p = addClipFromAsset(p, exact120.id);
    p = addClipFromAsset(p, over120.id);
    p = addClipFromAsset(p, longAudio.id);
    p = addTextClip(p, 0, { duration: 5 });

    const [id120, id121] = p.tracks["V1"].clipIds;
    const audioId = p.tracks["A1"].clipIds[0];
    const textId = p.tracks["T1"].clipIds[0];

    // 120.0s is allowed
    const pRev120 = toggleReverse(p, id120);
    expect((pRev120.clips[id120] as VideoClip).reversed).toBe(true);

    // >120s video, >120s audio, and TextClip are rejected (no-op)
    expect(toggleReverse(pRev120, id121)).toBe(pRev120);
    expect(toggleReverse(pRev120, audioId)).toBe(pRev120);
    expect(toggleReverse(pRev120, textId)).toBe(pRev120);
  });

  it("blocks all mutations on locked tracks and prevents ripple/magnet from shifting locked linked clips", () => {
    const { project: p0, clipIds } = setupMainTrackClips([6, 6]);
    const [c1, c2] = clipIds;
    let p = extractAudio(p0, c2);
    const linkedAudioId = (p.clips[c2] as VideoClip).linkedClipId!;
    p = setTransition(p, "V1", c1, c2, "dissolve", 0.5);
    const trId = Object.keys(p.transitions)[0];

    // Lock V1 and verify every mutation on V1 is a no-op
    const lockedV1 = updateTrackState(p, "V1", { locked: true });
    expect(splitClip(lockedV1, c1, 3)).toBe(lockedV1);
    expect(splitAllAtTime(lockedV1, 3).tracks["V1"].clipIds).toEqual([c1, c2]);
    expect(trimClipEdge(lockedV1, c1, "right", 4)).toBe(lockedV1);
    expect(rippleTrimLeft(lockedV1, c1, 2)).toBe(lockedV1);
    expect(rippleTrimRight(lockedV1, c1, 4)).toBe(lockedV1);
    expect(deleteClips(lockedV1, [c1], { ripple: true, magnet: true, linkage: true })).toBe(
      lockedV1,
    );
    expect(slipClip(lockedV1, c1, 1)).toBe(lockedV1);
    expect(insertFreezeFrame(lockedV1, c1, 3, 2)).toBe(lockedV1);
    expect(extractAudio(lockedV1, c1)).toBe(lockedV1);
    expect(toggleReverse(lockedV1, c1)).toBe(lockedV1);
    expect(updateClipProperties(lockedV1, c1, { speed: 2 })).toBe(lockedV1);
    expect(updateTransitionDuration(lockedV1, trId, 0.25)).toBe(lockedV1);
    expect(deleteTransition(lockedV1, trId)).toBe(lockedV1);
    expect(applyTransitionToAll(lockedV1, "V1", "fadeblack", 0.5)).toBe(lockedV1);
    expect(applyMainTrackMagnet(lockedV1)).toBe(lockedV1);
    expect(addClipFromAsset(lockedV1, "v_0", { trackId: "V1" })).toBe(lockedV1);

    // Moving an unlocked clip ONTO a locked track must not place it on the locked track
    const withV2 = addTrack(p, "video");
    const lockedV2 = updateTrackState(withV2, "V2", { locked: true });
    const movedAttempt = moveClips(lockedV2, [c1], 0, "V2", {
      magnet: false,
      linkage: false,
      preventOverlap: true,
    });
    expect(movedAttempt.clips[c1].trackId).toBe("V1");
    expect(movedAttempt.tracks["V2"].clipIds).toEqual([]);

    // Unlock V1, lock A1 -> V1 rippleTrimLeft moves c2, but locked A1 linkedAudio stays put
    const lockedA1 = updateTrackState(p, "A1", { locked: true });
    const rippled = rippleTrimLeft(lockedA1, c1, 2, { linkage: true });
    expect(rippled.clips[c2].startTime).toBeCloseTo(4, 5);
    expect(rippled.clips[linkedAudioId].startTime).toBeCloseTo(6, 5);
  });
});

describe("QA Edge Cases: Wave 3 commands.ts regression tests (CM-0038..0041, CM-0081)", () => {
  it("CM-0038: keeps ALL extracted audio tracks (A1 and A2+) synced across magnet, trim, ripple, delete, and speed edits", () => {
    const { project: p0, clipIds } = setupMainTrackClips([5, 5, 5]);
    const [c1, c2, c3] = clipIds;
    let p = extractAudio(p0, c2);
    p = extractAudio(p, c3);

    const c2A1 = p.tracks["A1"].clipIds.find((id) => p.clips[id].startTime === 5)!;
    const c2A2 = p.tracks["A2"].clipIds.find((id) => p.clips[id].startTime === 5)!;
    const c3A1 = p.tracks["A1"].clipIds.find((id) => p.clips[id].startTime === 10)!;
    const c3A2 = p.tracks["A2"].clipIds.find((id) => p.clips[id].startTime === 10)!;

    expect(p.clips[c2A1].linkedClipId).toBe(c2);
    expect(p.clips[c2A2].linkedClipId).toBe(c2);
    expect(p.clips[c3A1].linkedClipId).toBe(c3);
    expect(p.clips[c3A2].linkedClipId).toBe(c3);

    // 1. rippleTrimLeft on c1 shifts c2/c3 and ALL of their A1/A2 audio
    p = rippleTrimLeft(p, c1, 1, { linkage: true });
    expect(p.clips[c2].startTime).toBeCloseTo(4, 5);
    expect(p.clips[c2A1].startTime).toBeCloseTo(4, 5);
    expect(p.clips[c2A2].startTime).toBeCloseTo(4, 5);
    expect(p.clips[c3A1].startTime).toBeCloseTo(9, 5);
    expect(p.clips[c3A2].startTime).toBeCloseTo(9, 5);

    // 2. rippleTrimRight on c1 shifts c2/c3 and ALL of their A1/A2 audio
    p = rippleTrimRight(p, c1, 2, { linkage: true });
    expect(p.clips[c2].startTime).toBeCloseTo(2, 5);
    expect(p.clips[c2A1].startTime).toBeCloseTo(2, 5);
    expect(p.clips[c2A2].startTime).toBeCloseTo(2, 5);
    expect(p.clips[c3A1].startTime).toBeCloseTo(7, 5);
    expect(p.clips[c3A2].startTime).toBeCloseTo(7, 5);

    // 3. trimClipEdge on c2 trims its own A1/A2 AND shifts c3's A1/A2
    p = trimClipEdge(p, c2, "right", 6, { magnet: true, linkage: true });
    expect(p.clips[c2].duration).toBeCloseTo(4, 5);
    expect(p.clips[c2A1].duration).toBeCloseTo(4, 5);
    expect(p.clips[c2A2].duration).toBeCloseTo(4, 5);
    expect(p.clips[c3].startTime).toBeCloseTo(6, 5);
    expect(p.clips[c3A1].startTime).toBeCloseTo(6, 5);
    expect(p.clips[c3A2].startTime).toBeCloseTo(6, 5);

    // 4. Speed change on c2 updates its own A1/A2 speed/duration AND shifts c3's A1/A2
    p = updateClipProperties(p, c2, { speed: 2 }, { magnet: true, linkage: true });
    expect(p.clips[c2].duration).toBeCloseTo(2, 5);
    expect((p.clips[c2A1] as AudioClip).speed).toBe(2);
    expect((p.clips[c2A2] as AudioClip).speed).toBe(2);
    expect(p.clips[c2A1].duration).toBeCloseTo(2, 5);
    expect(p.clips[c2A2].duration).toBeCloseTo(2, 5);
    expect(p.clips[c3].startTime).toBeCloseTo(4, 5);
    expect(p.clips[c3A1].startTime).toBeCloseTo(4, 5);
    expect(p.clips[c3A2].startTime).toBeCloseTo(4, 5);

    // 5. applyMainTrackMagnet with gap shifts BOTH A1 and A2
    const gapped = moveClips(p, [c3], 3, undefined, {
      magnet: false,
      linkage: true,
      preventOverlap: true,
    });
    expect(gapped.clips[c3].startTime).toBeCloseTo(7, 5);
    expect(gapped.clips[c3A1].startTime).toBeCloseTo(7, 5);
    expect(gapped.clips[c3A2].startTime).toBeCloseTo(7, 5);
    const magnetized = applyMainTrackMagnet(gapped, { linkage: true });
    expect(magnetized.clips[c3].startTime).toBeCloseTo(4, 5);
    expect(magnetized.clips[c3A1].startTime).toBeCloseTo(4, 5);
    expect(magnetized.clips[c3A2].startTime).toBeCloseTo(4, 5);

    // 6. deleteClips ripple on c2 shifts c3 and BOTH A1 and A2
    const deleted = deleteClips(magnetized, [c2], {
      ripple: true,
      magnet: false,
      linkage: true,
    });
    expect(deleted.clips[c3].startTime).toBeCloseTo(2, 5);
    expect(deleted.clips[c3A1].startTime).toBeCloseTo(2, 5);
    expect(deleted.clips[c3A2].startTime).toBeCloseTo(2, 5);
  });

  it("CM-0039: assigns a fresh shared groupId to right-hand halves when splitting grouped clips", () => {
    let p = createInitialProject({ canvas: { fps: FPS } });
    const vAsset = makeVideoAsset("grp-v", 10);
    p = addMediaAsset(p, vAsset);
    p = addClipFromAsset(p, vAsset.id);
    p = extractAudio(p, p.tracks["V1"].clipIds[0]);

    const a1Id = p.tracks["A1"].clipIds[0];
    const a2Id = p.tracks["A2"].clipIds[0];
    const originalGroupId = p.clips[a1Id].groupId;
    expect(originalGroupId).toBeTruthy();
    expect(p.clips[a2Id].groupId).toBe(originalGroupId);

    // Single clip split gives right half a different groupId
    const singleSplit = splitClip(p, a1Id, 4);
    const [sLeftId, sRightId] = singleSplit.tracks["A1"].clipIds;
    expect(singleSplit.clips[sLeftId].groupId).toBe(originalGroupId);
    expect(singleSplit.clips[sRightId].groupId).toBeTruthy();
    expect(singleSplit.clips[sRightId].groupId).not.toBe(originalGroupId);

    // splitAllAtTime remaps both right halves from the same original groupId to a shared new groupId
    const allSplit = splitAllAtTime(p, 4);
    const [a1L, a1R] = allSplit.tracks["A1"].clipIds;
    const [a2L, a2R] = allSplit.tracks["A2"].clipIds;
    expect(allSplit.clips[a1L].groupId).toBe(originalGroupId);
    expect(allSplit.clips[a2L].groupId).toBe(originalGroupId);
    expect(allSplit.clips[a1R].groupId).toBeTruthy();
    expect(allSplit.clips[a1R].groupId).not.toBe(originalGroupId);
    expect(allSplit.clips[a1R].groupId).toBe(allSplit.clips[a2R].groupId);
  });

  it("CM-0040: never double-shifts surviving linked audio clips when ripple-deleting V1 and A1 together", () => {
    const { project: p0, clipIds } = setupMainTrackClips([5, 5, 5]);
    const [c1, c2, c3] = clipIds;
    let p = extractAudio(p0, c2);
    p = extractAudio(p, c3);

    const c2A1 = p.tracks["A1"].clipIds.find((id) => p.clips[id].startTime === 5)!;
    const c2A2 = p.tracks["A2"].clipIds.find((id) => p.clips[id].startTime === 5)!;
    const c3A1 = p.tracks["A1"].clipIds.find((id) => p.clips[id].startTime === 10)!;
    const c3A2 = p.tracks["A2"].clipIds.find((id) => p.clips[id].startTime === 10)!;

    // Delete c2 + c2A1 (and c2A2 via group) with ripple + linkage
    const res = deleteClips(p, [c2, c2A1], {
      ripple: true,
      magnet: false,
      linkage: true,
    });
    expect(res.clips[c2A1]).toBeUndefined();
    expect(res.clips[c2A2]).toBeUndefined();
    expect(res.clips[c1].startTime).toBe(0);
    expect(res.clips[c3].startTime).toBeCloseTo(5, 5);
    expect(res.clips[c3A1].startTime).toBeCloseTo(5, 5);
    expect(res.clips[c3A2].startTime).toBeCloseTo(5, 5);
  });

  it("CM-0041: shifts linked audio clips in insertFreezeFrame for both inside-clip (Case 1) and edge (Case 2)", () => {
    const { project: p0, clipIds } = setupMainTrackClips([6, 6]);
    const [c1, c2] = clipIds;
    const p = extractAudio(p0, c2);
    const c2A1 = p.tracks["A1"].clipIds[0];
    const c2A2 = p.tracks["A2"].clipIds[0];

    // Case 1: freeze inside c1 at t=3 for 2s -> c2 and its linked A1/A2 shift 6 -> 8
    const case1 = insertFreezeFrame(p, c1, 3, 2);
    expect(case1.clips[c2].startTime).toBeCloseTo(8, 5);
    expect(case1.clips[c2A1].startTime).toBeCloseTo(8, 5);
    expect(case1.clips[c2A2].startTime).toBeCloseTo(8, 5);

    // Case 2: freeze at c1 end edge t=6 for 1.5s -> c2 and its linked A1/A2 shift 6 -> 7.5
    const case2 = insertFreezeFrame(p, c1, 6, 1.5);
    expect(case2.clips[c2].startTime).toBeCloseTo(7.5, 5);
    expect(case2.clips[c2A1].startTime).toBeCloseTo(7.5, 5);
    expect(case2.clips[c2A2].startTime).toBeCloseTo(7.5, 5);
  });

  it("CM-0081: clamps sourceOut > sourceIn, resolves moveClips overlaps incrementally, guards NaN speed, and shifts linked audio on V1 insert", () => {
    let p = createInitialProject({ canvas: { fps: FPS } });
    const vAsset = makeVideoAsset("v-edge", 10);
    const aAsset = makeAudioAsset("a-edge", 10);
    p = addMediaAsset(p, vAsset);
    p = addMediaAsset(p, aAsset);

    // sourceIn >= asset.durationSec still produces valid sourceOut > sourceIn
    p = addClipFromAsset(p, vAsset.id, { sourceIn: 20, sourceOut: 20 });
    const vEdgeId = p.tracks["V1"].clipIds[0];
    const vEdge = p.clips[vEdgeId] as VideoClip;
    expect(vEdge.sourceOut).toBeGreaterThan(vEdge.sourceIn);
    expect(vEdge.duration).toBeGreaterThan(0);

    p = addClipFromAsset(p, aAsset.id, { sourceIn: 15, sourceOut: 15 });
    const aEdgeId = p.tracks["A1"].clipIds[0];
    const aEdge = p.clips[aEdgeId] as AudioClip;
    expect(aEdge.sourceOut).toBeGreaterThan(aEdge.sourceIn);
    expect(aEdge.duration).toBeGreaterThan(0);

    // NaN / Infinity speed is ignored cleanly
    const beforeDur = p.clips[vEdgeId].duration;
    const afterNaN = updateClipProperties(p, vEdgeId, { speed: Number.NaN });
    expect(afterNaN.clips[vEdgeId].duration).toBe(beforeDur);
    const afterInf = updateClipProperties(p, vEdgeId, { speed: Number.POSITIVE_INFINITY });
    expect(afterInf.clips[vEdgeId].duration).toBe(beforeDur);

    // Inserting onto V1 shifts linked audio of displaced clips
    let pIns = createInitialProject({ canvas: { fps: FPS } });
    const v5 = makeVideoAsset("v5", 5);
    pIns = addMediaAsset(pIns, v5);
    pIns = addClipFromAsset(pIns, v5.id);
    const origId = pIns.tracks["V1"].clipIds[0];
    pIns = extractAudio(pIns, origId);
    const origA1 = pIns.tracks["A1"].clipIds[0];
    const origA2 = pIns.tracks["A2"].clipIds[0];
    pIns = addClipFromAsset(pIns, v5.id, { startTime: 0, magnet: false });
    expect(pIns.clips[origId].startTime).toBeCloseTo(5, 5);
    expect(pIns.clips[origA1].startTime).toBeCloseTo(5, 5);
    expect(pIns.clips[origA2].startTime).toBeCloseTo(5, 5);

    // Multi-clip moveClips overlap resolution does not stack two moved clips on the same slot
    let pMov = createInitialProject({ canvas: { fps: FPS } });
    pMov = addTextClip(pMov, 0, { duration: 4 });
    pMov = addTextClip(pMov, 5, { duration: 2 });
    pMov = addTextClip(pMov, 8, { duration: 2 });
    const [tStatic, tMove1, tMove2] = pMov.tracks["T1"].clipIds;
    pMov = moveClips(pMov, [tMove1, tMove2], -5, undefined, {
      magnet: false,
      linkage: false,
      preventOverlap: true,
    });
    const m1 = pMov.clips[tMove1];
    const m2 = pMov.clips[tMove2];
    const st = pMov.clips[tStatic];
    const overlapsM1M2 =
      m1.startTime < m2.startTime + m2.duration - 1e-5 &&
      m1.startTime + m1.duration > m2.startTime + 1e-5;
    expect(overlapsM1M2).toBe(false);
    expect(m1.startTime).toBeGreaterThanOrEqual(st.startTime + st.duration - 1e-5);
  });
});
