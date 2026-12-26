import { describe, expect, it } from "vitest";
import {
  clipItemToInitialProject,
  projectToMetadataPatch,
} from "../projectAdapter";
import type { ClipItem } from "../../types/clipmaid";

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
    expect(patch.bookmarks).toEqual([15, 32.5]);
  });

  it("returns empty bookmarks when project has no markers", () => {
    const clip = makeClip({ bookmarks: [] });
    const project = clipItemToInitialProject(clip);
    expect(project.markers).toHaveLength(0);

    const patch = projectToMetadataPatch(project, clip);
    expect(patch.bookmarks).toEqual([]);
  });
});
