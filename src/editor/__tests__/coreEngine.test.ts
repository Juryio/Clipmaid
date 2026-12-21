import { describe, expect, it } from "vitest";
import type { ClipItem } from "../../types/clipmaid";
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
  deleteMarker,
  deleteTransition,
  duplicateClips,
  enforceNonOverlap,
  extractAudio,
  groupClips,
  insertFreezeFrame,
  moveClips,
  pasteClips,
  rippleTrimLeft,
  rippleTrimRight,
  setAssetReversedProxy,
  setTransition,
  slipClip,
  splitAllAtTime,
  splitClip,
  toggleReverse,
  trimClipEdge,
  ungroupClips,
  updateCanvasSettings,
  updateClipProperties,
  updateMarker,
  updateTrackState,
  updateTransitionDuration,
} from "../commands";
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
  hasKeyframeAt,
  removeKeyframe,
  upsertKeyframe,
} from "../keyframes";
import {
  clampTransitionDuration,
  computeEdgeTrim,
  computeMinZoomPps,
  computeProjectDuration,
  computeSlipEdit,
  computeSnappingCandidates,
  computeZoomScrollLeft,
  dbToLinearGain,
  formatSmpteTimecode,
  linearGainToDb,
  parseSmpteTimecode,
  pxToTime,
  resolveAspectDimensions,
  snapTimeToCandidates,
  snapToFrame,
  timeToPx,
} from "../math";
import {
  clipItemToInitialProject,
  importedMediaToAsset,
  projectToMetadataPatch,
} from "../projectAdapter";
import { resolveShortcutAction } from "../shortcuts";
import {
  createDefaultViewportState,
  type MediaAsset,
  type ProjectState,
  type VideoClip,
} from "../types";

function makeVideoAsset(id = "asset-v1", durationSec = 20): MediaAsset {
  return {
    id,
    kind: "video",
    name: "clip.mp4",
    filePath: "C:/clips/clip.mp4",
    assetUrl: "asset://clip.mp4",
    durationSec,
    fps: 60,
    width: 1920,
    height: 1080,
    hasVideo: true,
    audioStreams: [
      { index: 0, role: "game", channels: 2, sampleRate: 48000 },
      { index: 1, role: "mic", channels: 1, sampleRate: 48000 },
    ],
  };
}

function makeAudioAsset(id = "asset-a1", durationSec = 10): MediaAsset {
  return {
    id,
    kind: "audio",
    name: "bgm.mp3",
    filePath: "C:/clips/bgm.mp3",
    assetUrl: "asset://bgm.mp3",
    durationSec,
    fps: 60,
    width: 0,
    height: 0,
    hasVideo: false,
    audioStreams: [{ index: 0, role: "audio", channels: 2, sampleRate: 48000 }],
  };
}

function makeImageAsset(id = "asset-img1"): MediaAsset {
  return {
    id,
    kind: "image",
    name: "overlay.png",
    filePath: "C:/clips/overlay.png",
    assetUrl: "asset://overlay.png",
    durationSec: 5,
    fps: 60,
    width: 1280,
    height: 720,
    hasVideo: false,
    audioStreams: [],
  };
}

function setupTwoClipProject(): {
  project: ProjectState;
  clip1Id: string;
  clip2Id: string;
} {
  let p = createInitialProject({ canvas: { fps: 60 } });
  const a1 = makeVideoAsset("v1-a", 10);
  const a2 = makeVideoAsset("v1-b", 10);
  p = addMediaAsset(p, a1);
  p = addMediaAsset(p, a2);
  p = addClipFromAsset(p, a1.id);
  p = addClipFromAsset(p, a2.id);
  const [clip1Id, clip2Id] = p.tracks["V1"].clipIds;
  return { project: p, clip1Id, clip2Id };
}

describe("math.ts", () => {
  it("snaps cleanly to frame boundaries and handles pixel/zoom math", () => {
    expect(snapToFrame(1 / 60 + 0.002, 60)).toBeCloseTo(1 / 60, 6);
    expect(snapToFrame(-0, 60)).toBe(0);
    expect(timeToPx(2.5, 80)).toBe(200);
    expect(pxToTime(200, 80)).toBe(2.5);
    expect(pxToTime(200, 0)).toBe(0);
    expect(computeZoomScrollLeft(10, 100, 250)).toBe(750);
    expect(computeZoomScrollLeft(1, 50, 200)).toBe(0);
    expect(computeMinZoomPps(60, 1000)).toBeGreaterThanOrEqual(2);
    expect(computeMinZoomPps(0, 0)).toBeGreaterThanOrEqual(2);
  });

  it("formats and parses SMPTE timecodes", () => {
    expect(formatSmpteTimecode(0, 60)).toBe("00:00:00:00");
    expect(formatSmpteTimecode(3661.5, 60)).toBe("01:01:01:30");
    expect(formatSmpteTimecode(-5, 60)).toBe("00:00:00:00");

    expect(parseSmpteTimecode("01:01:01:30", 60)).toBeCloseTo(3661.5, 6);
    expect(parseSmpteTimecode("00:10:15", 60)).toBeCloseTo(10.25, 6);
    expect(parseSmpteTimecode("12.5", 60)).toBe(12.5);
    expect(parseSmpteTimecode("00:00:00:60", 60)).toBeNull();
    expect(parseSmpteTimecode("invalid", 60)).toBeNull();
  });

  it("converts dB and linear gain symmetrically", () => {
    expect(dbToLinearGain(0)).toBe(1);
    expect(dbToLinearGain(-60)).toBe(0);
    expect(dbToLinearGain(-80)).toBe(0);
    expect(dbToLinearGain(20)).toBeCloseTo(10, 6);
    expect(linearGainToDb(1)).toBe(0);
    expect(linearGainToDb(0)).toBe(-60);
    expect(linearGainToDb(10)).toBeCloseTo(20, 6);
  });

  it("computes edge trim bounds respecting sourceIn/sourceOut, speed, and minDuration", () => {
    const { project, clip1Id } = setupTwoClipProject();
    const clip = project.clips[clip1Id] as VideoClip;
    // Left trim inward by 2s
    const leftTrim = computeEdgeTrim(clip, "left", 2, 60, 10);
    expect(leftTrim.startTime).toBeCloseTo(2, 4);
    expect(leftTrim.sourceIn).toBeCloseTo(2, 4);
    expect(leftTrim.sourceOut).toBeCloseTo(10, 4);
    expect(leftTrim.duration).toBeCloseTo(8, 4);

    // Left trim past 0 clamps at 0
    const clampLeft = computeEdgeTrim(clip, "left", -5, 60, 10);
    expect(clampLeft.startTime).toBe(0);
    expect(clampLeft.sourceIn).toBe(0);

    // Right trim past asset duration clamps at asset.durationSec
    const clampRight = computeEdgeTrim(clip, "right", 25, 60, 10);
    expect(clampRight.sourceOut).toBe(10);
    expect(clampRight.duration).toBe(10);

    // Right trim below minDuration clamps at 1/fps
    const minTrim = computeEdgeTrim(clip, "right", 0, 60, 10);
    expect(minTrim.duration).toBeCloseTo(1 / 60, 6);

    // Speed coupling check (speed = 2x => 5s asset = 2.5s timeline)
    const fastClip: VideoClip = {
      ...clip,
      speed: 2,
      sourceIn: 2,
      sourceOut: 8,
      duration: 3,
    };
    const fastRight = computeEdgeTrim(fastClip, "right", 10, 60, 10);
    expect(fastRight.sourceOut).toBe(10);
    expect(fastRight.duration).toBeCloseTo(4, 4);
  });

  it("computes slip edit, snapping candidates, transition clamping, and aspect dimensions", () => {
    const { project, clip1Id } = setupTwoClipProject();
    const clip = project.clips[clip1Id] as VideoClip;
    const trimmed: VideoClip = { ...clip, sourceIn: 2, sourceOut: 6, duration: 4 };

    expect(computeSlipEdit(trimmed, 3, 10)).toEqual({ sourceIn: 5, sourceOut: 9 });
    expect(computeSlipEdit(trimmed, 10, 10)).toEqual({ sourceIn: 6, sourceOut: 10 });
    expect(computeSlipEdit(trimmed, -5, 10)).toEqual({ sourceIn: 0, sourceOut: 4 });

    const vp = createDefaultViewportState({ playheadSec: 4.5, pixelsPerSecond: 100 });
    const cands = computeSnappingCandidates(project, vp, [clip1Id]);
    expect(cands).toContain(0);
    expect(cands).toContain(4.5);
    expect(cands).toContain(10);

    const snapHit = snapTimeToCandidates(10.05, cands, 100, 8);
    expect(snapHit).toEqual({ snappedTime: 10, snapped: true, guideSec: 10 });

    const left = project.clips[clip1Id];
    const right = { ...left, id: "r", duration: 1 };
    expect(clampTransitionDuration(2.0, left, right)).toBeCloseTo(0.45, 6);

    expect(resolveAspectDimensions("9:16", 1920, 1080)).toEqual({ width: 1080, height: 1920 });
    expect(resolveAspectDimensions("original", 1921, 1081)).toEqual({ width: 1920, height: 1080 });
  });

  it("handles empty timeline duration cleanly", () => {
    const empty = createInitialProject();
    expect(computeProjectDuration(empty)).toBe(0);
  });
});

describe("keyframes.ts", () => {
  it("evaluates all easing modes and channels", () => {
    expect(evaluateEasing(0, "linear")).toBe(0);
    expect(evaluateEasing(0.5, "linear")).toBe(0.5);
    expect(evaluateEasing(1, "linear")).toBe(1);
    expect(evaluateEasing(0.5, "ease-in")).toBe(0.25);
    expect(evaluateEasing(0.5, "ease-out")).toBe(0.75);
    expect(evaluateEasing(0.5, "ease-in-out")).toBe(0.5);
    expect(evaluateEasing(0.99, "step")).toBe(0);
    expect(evaluateEasing(1, "step")).toBe(1);

    expect(evaluateKeyframeChannel(undefined, 1, 42)).toBe(42);
  });

  it("upserts, detects, removes keyframes and evaluates clip transform/volume", () => {
    const { project, clip1Id } = setupTwoClipProject();
    let clip = project.clips[clip1Id] as VideoClip;

    clip = upsertKeyframe(clip, "opacity", 0, 0, "linear");
    clip = upsertKeyframe(clip, "opacity", 2, 100, "linear");
    clip = upsertKeyframe(clip, "volumeDb", 0, -20, "linear");
    clip = upsertKeyframe(clip, "volumeDb", 4, 0, "linear");

    expect(hasKeyframeAt(clip, "opacity", 0.01)).toBe(true);
    expect(hasKeyframeAt(clip, "opacity", 1.0)).toBe(false);

    const tfMid = evaluateClipTransform(clip, 1);
    expect(tfMid.opacity).toBeCloseTo(50, 4);
    expect(evaluateClipVolumeDb(clip, 2)).toBeCloseTo(-10, 4);

    clip = removeKeyframe(clip, "opacity", 0);
    expect(clip.keyframes.opacity).toHaveLength(1);
  });

  it("compiles valid FFmpeg expressions with if(between(t,t0,t1),...)", () => {
    const staticExpr = compileKeyframeFfmpegExpr(undefined, 100, 10);
    expect(staticExpr).toBe("100");

    const expr = compileKeyframeFfmpegExpr(
      [
        { id: "k1", localTime: 1, value: 0, easing: "linear" },
        { id: "k2", localTime: 3, value: 100, easing: "ease-in-out" },
      ],
      50,
      5,
    );
    expect(expr).toContain("if(lt(t,1),0,");
    expect(expr).toContain("if(between(t,1,3),");
    expect(expr).toContain(",100)");
  });
});

describe("commands.ts", () => {
  it("splits all clip types, preserves keyframes across boundary, and updates transitions/links", () => {
    let p = createInitialProject({ canvas: { fps: 60 } });
    const vAsset = makeVideoAsset("v", 10);
    const aAsset = makeAudioAsset("a", 10);
    const iAsset = makeImageAsset("i");
    p = addMediaAsset(p, vAsset);
    p = addMediaAsset(p, aAsset);
    p = addMediaAsset(p, iAsset);

    p = addClipFromAsset(p, vAsset.id);
    const vId = p.tracks["V1"].clipIds[0];
    // Add keyframes straddling 5s
    let vClip = p.clips[vId] as VideoClip;
    vClip = upsertKeyframe(vClip, "positionX", 0, 0, "linear");
    vClip = upsertKeyframe(vClip, "positionX", 10, 100, "linear");
    p = { ...p, clips: { ...p.clips, [vId]: vClip } };

    // Add second video clip + transition + text + adjustment + image + audio
    p = addClipFromAsset(p, vAsset.id);
    const v2Id = p.tracks["V1"].clipIds[1];
    p = setTransition(p, "V1", vId, v2Id, "dissolve", 0.5);

    p = addTextClip(p, 2, { duration: 6 });
    p = addAdjustmentClip(p, 2, { duration: 6 });
    p = addClipFromAsset(p, iAsset.id, { startTime: 2, duration: 6 });
    p = addClipFromAsset(p, aAsset.id, { startTime: 2 });

    // Split all at 5s
    p = splitAllAtTime(p, 5);

    expect(p.tracks["V1"].clipIds).toHaveLength(3);
    const [leftVId, rightVId] = p.tracks["V1"].clipIds;
    const leftV = p.clips[leftVId] as VideoClip;
    const rightV = p.clips[rightVId] as VideoClip;

    expect(leftV.duration).toBeCloseTo(5, 4);
    expect(leftV.sourceOut).toBeCloseTo(5, 4);
    expect(rightV.startTime).toBeCloseTo(5, 4);
    expect(rightV.sourceIn).toBeCloseTo(5, 4);

    // Keyframe split cleanly with interpolated 50 at boundary
    expect(evaluateClipTransform(leftV, 5).positionX).toBeCloseTo(50, 4);
    expect(evaluateClipTransform(rightV, 0).positionX).toBeCloseTo(50, 4);
    expect(evaluateClipTransform(rightV, 5).positionX).toBeCloseTo(100, 4);

    // Transition between original vId and v2Id re-attached to rightVId
    const tr = Object.values(p.transitions)[0];
    expect(tr.leftClipId).toBe(rightVId);
    expect(tr.rightClipId).toBe(v2Id);

    // Text, Adjustment, Image, Audio also split into 2 each
    expect(p.tracks["T1"].clipIds).toHaveLength(2);
    expect(p.tracks["ADJ1"].clipIds).toHaveLength(2);
    expect(p.tracks["V2"].clipIds).toHaveLength(2);
    expect(p.tracks["A1"].clipIds).toHaveLength(2);

    // Guard invalid edge split
    const unchanged = splitClip(p, leftVId, 0);
    expect(unchanged).toBe(p);
  });

  it("handles ripple delete, magnet mode, linkage, and overlap prevention", () => {
    let p = createInitialProject({ canvas: { fps: 60 } });
    const vAsset = makeVideoAsset("v", 5);
    p = addMediaAsset(p, vAsset);
    p = addClipFromAsset(p, vAsset.id);
    p = addClipFromAsset(p, vAsset.id);
    p = addClipFromAsset(p, vAsset.id);
    const [c1, c2, c3] = p.tracks["V1"].clipIds;

    // Extract audio from c3 -> linked AudioClip on A1/A2 at t=10
    p = extractAudio(p, c3);
    const linkedAudioId = (p.clips[c3] as VideoClip).linkedClipId!;
    expect(p.clips[linkedAudioId].startTime).toBeCloseTo(10, 4);
    expect((p.clips[c3] as VideoClip).audioDetached).toBe(true);

    // Ripple delete c2 -> c3 moves to 5, linked audio moves to 5
    p = deleteClips(p, [c2], { ripple: true, magnet: true, linkage: true });
    expect(p.tracks["V1"].clipIds).toEqual([c1, c3]);
    expect(p.clips[c3].startTime).toBeCloseTo(5, 4);
    expect(p.clips[linkedAudioId].startTime).toBeCloseTo(5, 4);

    // Overlap prevention on non-V1 track (T1)
    p = addTextClip(p, 0, { duration: 4 });
    p = addTextClip(p, 6, { duration: 4 });
    const [t1, t2] = p.tracks["T1"].clipIds;
    p = moveClips(p, [t2], -5, undefined, {
      magnet: false,
      linkage: false,
      preventOverlap: true,
    });
    // t2 cannot overlap t1 (0..4)
    expect(p.clips[t2].startTime).toBeGreaterThanOrEqual(4);
    expect(p.clips[t1].startTime).toBe(0);
  });

  it("handles Q/W ripple trim, edge trim with V1 magnet, slip, freeze frame, and reverse guard", () => {
    const { project: initProject, clip1Id, clip2Id } = setupTwoClipProject();
    let p = initProject;

    // Q (rippleTrimLeft) on clip1 at playhead 3s -> trims first 3s and pulls clip2 left to 7s
    p = rippleTrimLeft(p, clip1Id, 3);
    expect(p.clips[clip1Id].startTime).toBe(0);
    expect(p.clips[clip1Id].duration).toBeCloseTo(7, 4);
    expect((p.clips[clip1Id] as VideoClip).sourceIn).toBeCloseTo(3, 4);
    expect(p.clips[clip2Id].startTime).toBeCloseTo(7, 4);

    // W (rippleTrimRight) on clip1 at playhead 5s -> trims 2s off right, pulls clip2 left to 5s
    p = rippleTrimRight(p, clip1Id, 5);
    expect(p.clips[clip1Id].duration).toBeCloseTo(5, 4);
    expect(p.clips[clip2Id].startTime).toBeCloseTo(5, 4);

    // Edge trim right on clip1 with magnet ON extends clip1 back to 6s and pushes clip2 to 6s
    p = trimClipEdge(p, clip1Id, "right", 6, { magnet: true, linkage: true });
    expect(p.clips[clip1Id].duration).toBeCloseTo(6, 4);
    expect(p.clips[clip2Id].startTime).toBeCloseTo(6, 4);

    // Slip clip1 by +1s -> sourceIn 4, sourceOut 10, startTime & duration unchanged
    p = slipClip(p, clip1Id, 1);
    expect((p.clips[clip1Id] as VideoClip).sourceIn).toBeCloseTo(4, 4);
    expect((p.clips[clip1Id] as VideoClip).sourceOut).toBeCloseTo(10, 4);
    expect(p.clips[clip1Id].duration).toBeCloseTo(6, 4);

    // Insert freeze frame at 2s for 2s duration
    p = insertFreezeFrame(p, clip1Id, 2, 2);
    expect(p.tracks["V1"].clipIds).toHaveLength(4);
    const freezeId = p.tracks["V1"].clipIds[1];
    expect(p.clips[freezeId].kind).toBe("freeze");
    expect(p.clips[freezeId].startTime).toBeCloseTo(2, 4);
    expect(p.clips[freezeId].duration).toBeCloseTo(2, 4);
    expect(p.clips[clip2Id].startTime).toBeCloseTo(8, 4);

    // Reverse allowed <= 120s, rejected > 120s
    p = toggleReverse(p, clip1Id);
    expect((p.clips[clip1Id] as VideoClip).reversed).toBe(true);
    p = setAssetReversedProxy(p, "v1-a", "C:/cache/rev.mp4", "asset://rev.mp4");
    expect(p.assets["v1-a"].reversedProxyPath).toBe("C:/cache/rev.mp4");

    const longAsset = makeVideoAsset("long", 180);
    p = addMediaAsset(p, longAsset);
    p = addClipFromAsset(p, longAsset.id);
    const longId = p.tracks["V1"].clipIds[p.tracks["V1"].clipIds.length - 1];
    const beforeLongRev = p;
    p = toggleReverse(p, longId);
    expect(p).toBe(beforeLongRev);
  });

  it("handles speed duration coupling, grouping, duplicate/paste, markers, tracks, transitions & canvas", () => {
    const { project: initProject, clip1Id, clip2Id } = setupTwoClipProject();
    let p = initProject;

    // Speed 2x on clip1 (duration 10 -> 5), ripples clip2 to 5
    p = updateClipProperties(p, clip1Id, { speed: 2 }, { magnet: true, linkage: true });
    expect(p.clips[clip1Id].duration).toBeCloseTo(5, 4);
    expect(p.clips[clip2Id].startTime).toBeCloseTo(5, 4);

    // Apply transition to all on V1
    p = applyTransitionToAll(p, "V1", "fadeblack", 0.5);
    const tr = Object.values(p.transitions)[0];
    expect(tr.type).toBe("fadeblack");
    p = updateTransitionDuration(p, tr.id, 0.25);
    expect(p.transitions[tr.id].durationSec).toBeCloseTo(0.25, 4);
    p = deleteTransition(p, tr.id);
    expect(Object.keys(p.transitions)).toHaveLength(0);

    // Group & Ungroup & Duplicate & Paste
    p = groupClips(p, [clip1Id, clip2Id]);
    expect(p.clips[clip1Id].groupId).toBeTruthy();
    expect(p.clips[clip1Id].groupId).toBe(p.clips[clip2Id].groupId);
    p = duplicateClips(p, [clip1Id]);
    expect(p.tracks["V1"].clipIds).toHaveLength(3);
    p = ungroupClips(p, [clip1Id]);
    expect(p.clips[clip1Id].groupId).toBeUndefined();
    expect(p.clips[clip2Id].groupId).toBeUndefined();

    // Markers
    p = addMarker(p, { timeSec: 3, label: "Kill", color: "magenta" });
    expect(p.markers).toHaveLength(1);
    p = updateMarker(p, p.markers[0].id, { label: "Double Kill" });
    expect(p.markers[0].label).toBe("Double Kill");
    p = deleteMarker(p, p.markers[0].id);
    expect(p.markers).toHaveLength(0);

    // Track state & locked guard
    p = addTrack(p, "text");
    p = updateTrackState(p, "V1", { locked: true });
    const lockedAttempt = moveClips(p, [clip1Id], 2, undefined, {
      magnet: true,
      linkage: true,
      preventOverlap: true,
    });
    expect(lockedAttempt).toBe(p);

    // Canvas aspect ratio update
    p = updateCanvasSettings(p, { aspectRatio: "9:16" });
    expect(p.canvas.width).toBe(1080);
    expect(p.canvas.height).toBe(1920);

    // Enforce non-overlap helper & magnet
    p = updateTrackState(p, "V1", { locked: false });
    p = pasteClips(p, [p.clips[clip1Id]], 0);
    p = enforceNonOverlap(p.tracks["V1"], p);
    p = applyMainTrackMagnet(p);
    const v1Clips = p.tracks["V1"].clipIds.map((id) => p.clips[id]);
    for (let i = 1; i < v1Clips.length; i++) {
      expect(v1Clips[i].startTime).toBeCloseTo(
        v1Clips[i - 1].startTime + v1Clips[i - 1].duration,
        4,
      );
    }
  });
});

describe("history.ts", () => {
  it("commits drag transactions on pointerup, ignores no-ops, and cancels cleanly", () => {
    const { project: p0, clip1Id } = setupTwoClipProject();
    let hist = createHistoryState();

    // No-op transaction
    hist = beginTransaction(hist, "Move", p0);
    hist = commitTransaction(hist, p0);
    expect(hist.past).toHaveLength(0);

    // Cancelled transaction
    hist = beginTransaction(hist, "Move", p0);
    hist = cancelTransaction(hist);
    expect(hist.transactionBaseline).toBeNull();

    // Valid transaction
    const p1 = moveClips(p0, [clip1Id], 12, undefined, {
      magnet: true,
      linkage: true,
      preventOverlap: true,
    });
    hist = beginTransaction(hist, "Move Clip", p0);
    hist = commitTransaction(hist, p1, 1000);
    expect(hist.past).toHaveLength(1);

    const undone = undoHistory(hist, p1);
    expect(undone.project).toBe(p0);
    const redone = redoHistory(undone.history, undone.project);
    expect(redone.project).toBe(p1);
  });

  it("coalesces nudges within 400ms and caps history at 100 entries", () => {
    const { project: p0, clip1Id } = setupTwoClipProject();
    let hist = createHistoryState();

    const p1 = updateClipProperties(p0, clip1Id, { adjustments: { brightness: 10 } });
    const p2 = updateClipProperties(p1, clip1Id, { adjustments: { brightness: 20 } });
    const p3 = updateClipProperties(p2, clip1Id, { adjustments: { brightness: 30 } });

    hist = pushHistory(hist, "Brightness", p0, p1, "slider:c1:brightness", 1000);
    hist = pushHistory(hist, "Brightness", p1, p2, "slider:c1:brightness", 1200);
    expect(hist.past).toHaveLength(1);
    expect(hist.past[0].before).toBe(p0);
    expect(hist.past[0].after).toBe(p2);

    // Outside 400ms window -> new entry
    hist = pushHistory(hist, "Brightness", p2, p3, "slider:c1:brightness", 1700);
    expect(hist.past).toHaveLength(2);

    // Cap at 100 entries
    let cur = p3;
    for (let i = 0; i < 110; i++) {
      const next = updateClipProperties(cur, clip1Id, {
        adjustments: { contrast: i - 50 },
      });
      hist = pushHistory(hist, `Contrast ${i}`, cur, next, undefined, 2000 + i * 500);
      cur = next;
    }
    expect(hist.past).toHaveLength(100);
  });
});

describe("shortcuts.ts", () => {
  it("resolves NLE shortcuts and ignores editable targets except Escape / Ctrl+Enter", () => {
    expect(resolveShortcutAction({ key: " " })).toBe("toggle-play");
    expect(resolveShortcutAction({ key: "b", ctrlKey: true })).toBe("split-selected");
    expect(resolveShortcutAction({ key: "B", ctrlKey: true, shiftKey: true })).toBe("split-all");
    expect(resolveShortcutAction({ key: "q" })).toBe("ripple-trim-left");
    expect(resolveShortcutAction({ key: "w" })).toBe("ripple-trim-right");
    expect(resolveShortcutAction({ key: "~", shiftKey: true })).toBe("toggle-linkage");
    expect(resolveShortcutAction({ key: "S", shiftKey: true })).toBe("extract-audio");

    const inputTarget = { tagName: "INPUT" };
    expect(resolveShortcutAction({ key: " ", target: inputTarget })).toBeNull();
    expect(resolveShortcutAction({ key: "b", ctrlKey: true, target: inputTarget })).toBeNull();
    expect(resolveShortcutAction({ key: "Escape", target: inputTarget })).toBe("escape");
    expect(
      resolveShortcutAction({ key: "Enter", ctrlKey: true, target: inputTarget }),
    ).toBe("confirm-inline");
  });
});

describe("projectAdapter.ts", () => {
  it("adapts ClipItem <-> ProjectState <-> UpdateClipMetadataRequest and ImportedMediaInfo", () => {
    const clip: ClipItem = {
      id: "clip-1",
      game: "Valorant",
      gameColor: "#fff",
      title: "Ace Clutch",
      category: "gaming",
      durationSec: 30,
      trimStartSec: 2,
      trimEndSec: 22,
      resolution: "2560x1440",
      fps: 60,
      sizeMb: 40,
      createdAtMs: 1000,
      isFavorite: true,
      badges: [],
      filePath: "C:/clips/ace.mp4",
      videoUrl: "asset://ace.mp4",
      audioTracks: 3,
      audioTrackRoles: ["game", "chat", "mic"],
      description: "Nice ace",
      aspectRatio: "9:16",
      gameVolumePct: 100,
      chatVolumePct: 80,
      micVolumePct: 90,
      gameMuted: false,
      chatMuted: true,
      micMuted: false,
      trackVolumes: { game: 100, chat: 80, mic: 90 },
      trackMutes: { game: false, chat: true, mic: false },
    };

    const project = clipItemToInitialProject(clip);
    expect(project.canvas.aspectRatio).toBe("9:16");
    expect(project.canvas.width).toBe(1080);
    expect(project.canvas.height).toBe(1920);
    expect(project.tracks["V1"].clipIds).toHaveLength(1);

    const vClip = project.clips[project.tracks["V1"].clipIds[0]] as VideoClip;
    expect(vClip.sourceIn).toBe(2);
    expect(vClip.sourceOut).toBe(22);
    expect(vClip.duration).toBe(20);
    expect(vClip.audio.trackVolumesPct).toEqual({ game: 100, chat: 80, mic: 90 });
    expect(vClip.audio.trackMutes).toEqual({ game: false, chat: true, mic: false });

    const patch = projectToMetadataPatch(project, clip);
    expect(patch.trim_start_sec).toBe(2);
    expect(patch.trim_end_sec).toBe(22);
    expect(patch.aspect_ratio).toBe("9:16");
    expect(patch.chat_muted).toBe(true);

    const imported = importedMediaToAsset(
      {
        file_path: "C:/img/logo.png",
        file_name: "logo.png",
        kind: "image",
        duration_sec: 0,
        width: 512,
        height: 512,
        fps: 0,
        audio_tracks: 0,
      },
      "asset://logo.png",
    );
    expect(imported.kind).toBe("image");
    expect(imported.durationSec).toBe(5);
    expect(imported.hasVideo).toBe(false);
  });
});
