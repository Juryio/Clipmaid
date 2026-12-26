import { describe, expect, it } from "vitest";
import {
  clipItemToInitialProject,
  importedMediaToAsset,
  projectToMetadataPatch,
} from "../projectAdapter";
import type { ClipItem } from "../../types/clipmaid";
import type { ImportedMediaInfo, VideoClip } from "../types";

function makeClip(overrides: Partial<ClipItem> = {}): ClipItem {
  return {
    id: "clip-1",
    title: "Test Clip",
    game: "CS2",
    gameColor: "#38bdf8",
    category: "gaming",
    durationSec: 60,
    resolution: "1920x1080",
    fps: 60,
    sizeMb: 100,
    createdAtMs: Date.now(),
    isFavorite: false,
    badges: [],
    trimStartSec: 10,
    trimEndSec: 50,
    filePath: "C:\\Clips\\test.mp4",
    audioTrackRoles: ["game"],
    description: "",
    aspectRatio: "original",
    gameVolumePct: 100,
    chatVolumePct: 100,
    micVolumePct: 100,
    gameMuted: false,
    chatMuted: false,
    micMuted: false,
    trackVolumes: {},
    trackMutes: {},
    bookmarks: [5, 15, 32.5, 55],
    ...overrides,
  };
}

describe("clip bookmark markers", () => {
  it("converts in-range bookmarks into editor timeline markers and round-trips them", () => {
    const clip = makeClip();
    const project = clipItemToInitialProject(clip);

    expect(project.markers).toHaveLength(2);
    expect(project.markers[0].timeSec).toBeCloseTo(5, 2);
    expect(project.markers[0].label).toBe("Highlight");
    expect(project.markers[0].color).toBe("cyan");
    expect(project.markers[1].timeSec).toBeCloseTo(22.5, 2);

    const patch = projectToMetadataPatch(project, clip);
    expect(patch.bookmarks).toEqual([5, 15, 32.5, 55]);
  });

  it("preserves out-of-range bookmarks when user removes in-range markers", () => {
    const clip = makeClip({ bookmarks: [5, 15, 55] });
    const project = clipItemToInitialProject(clip);
    const updated = { ...project, markers: [] };

    const patch = projectToMetadataPatch(updated, clip);
    expect(patch.bookmarks).toEqual([5, 55]);
  });

  it("maps bookmarks accurately across offset, speed, and reversed clips", () => {
    const clip = makeClip({ trimStartSec: 10, trimEndSec: 50, bookmarks: [5, 55] });
    const project = clipItemToInitialProject(clip);
    const clipId = project.tracks["V1"].clipIds[0];
    const baseVideo = project.clips[clipId] as VideoClip;

    // Offset clip (startTime > 0)
    const offsetProject = {
      ...project,
      clips: {
        ...project.clips,
        [clipId]: { ...baseVideo, startTime: 8, duration: 40 },
      },
      markers: [{ id: "m1", timeSec: 13, label: "Offset", color: "cyan" as const }],
    };
    expect(projectToMetadataPatch(offsetProject, clip).bookmarks).toEqual([5, 15, 55]);

    // Speed clip (2x)
    const speedProject = {
      ...project,
      clips: {
        ...project.clips,
        [clipId]: { ...baseVideo, startTime: 2, speed: 2, duration: 20 },
      },
      markers: [{ id: "m1", timeSec: 7, label: "Fast", color: "cyan" as const }],
    };
    expect(projectToMetadataPatch(speedProject, clip).bookmarks).toEqual([5, 20, 55]);

    // Reversed + speed + offset clip
    const reversedProject = {
      ...project,
      clips: {
        ...project.clips,
        [clipId]: { ...baseVideo, startTime: 4, speed: 2, reversed: true, duration: 20 },
      },
      markers: [{ id: "m1", timeSec: 9, label: "Rev", color: "cyan" as const }],
    };
    expect(projectToMetadataPatch(reversedProject, clip).bookmarks).toEqual([5, 40, 55]);
  });

  it("sorts V1 clips by startTime when mapping bookmarks and trim bounds", () => {
    const clip = makeClip({ trimStartSec: 10, trimEndSec: 50, bookmarks: [] });
    const project = clipItemToInitialProject(clip);
    const firstId = project.tracks["V1"].clipIds[0];
    const firstClip = project.clips[firstId] as VideoClip;
    const secondId = `${firstId}_b`;
    const secondClip: VideoClip = {
      ...firstClip,
      id: secondId,
      startTime: 20,
      duration: 20,
      sourceIn: 30,
      sourceOut: 50,
    };
    const updated = {
      ...project,
      tracks: {
        ...project.tracks,
        V1: { ...project.tracks["V1"], clipIds: [secondId, firstId] },
      },
      clips: {
        ...project.clips,
        [firstId]: { ...firstClip, startTime: 0, duration: 20, sourceIn: 10, sourceOut: 30 },
        [secondId]: secondClip,
      },
      markers: [
        { id: "m1", timeSec: 5, label: "A", color: "cyan" as const },
        { id: "m2", timeSec: 25, label: "B", color: "cyan" as const },
      ],
    };

    const patch = projectToMetadataPatch(updated, clip);
    expect(patch.trim_start_sec).toBe(10);
    expect(patch.trim_end_sec).toBe(50);
    expect(patch.bookmarks).toEqual([15, 35]);
  });

  it("preserves all supported aspect ratios in projectToMetadataPatch", () => {
    const clip = makeClip({ bookmarks: [] });
    const project = clipItemToInitialProject(clip);

    for (const ratio of ["original", "16:9", "4:3", "9:16", "1:1", "4:5"] as const) {
      const patch = projectToMetadataPatch(
        { ...project, canvas: { ...project.canvas, aspectRatio: ratio } },
        clip,
      );
      expect(patch.aspect_ratio).toBe(ratio);
    }
  });

  it("sanitizes non-finite durations/fps and clamps trimStart below duration", () => {
    const clip = makeClip({
      durationSec: 60,
      fps: Number.NaN,
      trimStartSec: 120,
      trimEndSec: Number.POSITIVE_INFINITY,
      bookmarks: [],
    });
    const project = clipItemToInitialProject(clip);
    const clipId = project.tracks["V1"].clipIds[0];
    const video = project.clips[clipId] as VideoClip;

    expect(project.canvas.fps).toBe(60);
    expect(video.sourceIn).toBeLessThan(video.sourceOut);
    expect(video.sourceOut).toBeLessThanOrEqual(60);

    const badMedia: ImportedMediaInfo = {
      file_path: "C:\\Clips\\bad.mp4",
      file_name: "bad.mp4",
      kind: "video",
      duration_sec: Number.POSITIVE_INFINITY,
      width: Number.NaN,
      height: -10,
      fps: Number.NaN,
      audio_tracks: 1,
    };
    const asset = importedMediaToAsset(badMedia);
    expect(asset.durationSec).toBe(0.1);
    expect(asset.fps).toBe(60);
    expect(asset.width).toBe(1920);
    expect(asset.height).toBe(1080);

    const nanImage = importedMediaToAsset({
      ...badMedia,
      kind: "image",
      duration_sec: Number.NaN,
    });
    expect(nanImage.durationSec).toBe(5.0);
  });

  it("returns empty bookmarks when project has no markers", () => {
    const clip = makeClip({ bookmarks: [] });
    const project = clipItemToInitialProject(clip);
    expect(project.markers).toHaveLength(0);

    const patch = projectToMetadataPatch(project, clip);
    expect(patch.bookmarks).toEqual([]);
  });
});
