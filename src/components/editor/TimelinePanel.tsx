import {
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AudioLines,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  Lock,
  Plus,
  Repeat,
  Unlock,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  moveClips,
  slipClip,
  trimClipEdge,
} from "../../editor/commands";
import {
  computeProjectDuration,
  computeSnappingCandidates,
  computeZoomScrollLeft,
  pxToTime,
  snapTimeToCandidates,
  snapToFrame,
  timeToPx,
} from "../../editor/math";
import { MediaCache, sharedMediaCache } from "../../editor/mediaCache";
import type {
  Clip,
  ProjectState,
  Seconds,
  SnapGuide,
  TimelineViewportState,
  Track,
  TrackKind,
  Transition,
} from "../../editor/types";
import {
  TimelineCanvas,
  type TrackLayoutRow,
} from "./TimelineCanvas";
import {
  TimelineToolbar,
  type TimelineToolbarProps,
} from "./TimelineToolbar";

const TIMELINE_RULER_HEIGHT = 28;
const TIMELINE_TRACK_TOP_PAD = 6;
const TIMELINE_TRACK_GAP = 4;

function getTrackRowHeight(track: Track): number {
  if (track.role === "main") return 64;
  if (track.kind === "video") return 54;
  if (track.kind === "audio") return 48;
  return 34;
}

function computeTrackLayout(project: ProjectState): {
  rows: TrackLayoutRow[];
  totalHeightPx: number;
} {
  const rows: TrackLayoutRow[] = [];
  let y = TIMELINE_TRACK_TOP_PAD;
  for (const tid of project.trackOrder) {
    const track = project.tracks[tid];
    if (!track) continue;
    const h = getTrackRowHeight(track);
    rows.push({ track, topPx: y, heightPx: h });
    y += h + TIMELINE_TRACK_GAP;
  }
  return { rows, totalHeightPx: y + 16 };
}

export interface TimelineDropContext {
  trackId?: string;
  timeSec: Seconds;
  seam?: {
    trackId: string;
    leftClipId: string;
    rightClipId: string;
  };
}

export interface TimelinePanelProps {
  project: ProjectState;
  displayProject: ProjectState;
  viewport: TimelineViewportState;
  toolbarProps: TimelineToolbarProps;
  reversingClipIds: ReadonlySet<string>;
  canPaste: boolean;
  mediaCache?: MediaCache;

  onUpdateViewport: (patch: Partial<TimelineViewportState>) => void;
  onBeginScrub: () => void;
  onScrubTo: (timeSec: Seconds) => void;
  onEndScrub: (timeSec: Seconds) => void;

  onBeginTransaction: (label: string) => void;
  onCommitTransaction: (finalProject: ProjectState) => void;
  onCancelTransaction: () => void;

  onSelectClips: (clipIds: string[]) => void;
  onSelectTransition: (transitionId: string | null) => void;
  onSelectMarker: (markerId: string | null) => void;
  onSplitClipAt: (clipId: string, timeSec: Seconds) => void;

  onAddTrack: (kind: TrackKind) => void;
  onToggleTrackProp: (
    trackId: string,
    prop: "visible" | "muted" | "solo" | "locked",
  ) => void;

  onContextAction: (
    action:
      | "split"
      | "copy"
      | "cut"
      | "paste"
      | "duplicate"
      | "delete"
      | "ripple-delete"
      | "extract-audio"
      | "freeze"
      | "reverse"
      | "group"
      | "ungroup"
      | "add-marker"
      | "delete-marker",
    contextTimeSec: Seconds,
    targetClipId?: string,
    targetMarkerId?: string,
  ) => void;

  onDropAssetPayload: (rawJson: string, ctx: TimelineDropContext) => void;
  onDropExternalFiles: (files: FileList, ctx: TimelineDropContext) => void;
}

interface ClipVisualColors {
  bg: string;
  border: string;
}

function getClipColors(clip: Clip): ClipVisualColors {
  switch (clip.kind) {
    case "audio":
      return {
        bg: "var(--color-editor-clip-audio, var(--color-track-chat-bg))",
        border: "var(--color-editor-clip-audio-border, var(--color-track-chat))",
      };
    case "text":
      return {
        bg: "var(--color-editor-clip-text, var(--color-accent-soft))",
        border: "var(--color-editor-clip-text-border, var(--color-editor-accent))",
      };
    case "adjustment":
      return {
        bg: "var(--color-editor-clip-adjust, var(--color-accent-soft))",
        border: "var(--color-editor-clip-adjust-border, var(--color-editor-accent-magenta))",
      };
    case "freeze":
      return {
        bg: "var(--color-editor-clip-freeze, var(--color-accent-soft))",
        border: "var(--color-editor-clip-freeze-border, var(--color-editor-accent-blue))",
      };
    case "video":
    case "image":
    default:
      return {
        bg: "var(--color-editor-clip-video, var(--color-track-game-bg))",
        border: "var(--color-editor-clip-video-border, var(--color-editor-accent-blue))",
      };
  }
}

function getClipDisplayTitle(clip: Clip, project: ProjectState): string {
  if (clip.kind === "text") {
    const firstLine = clip.style.content.split(/\r?\n/)[0]?.trim();
    return firstLine || "Text";
  }
  if (clip.kind === "adjustment") {
    return clip.label || "Adjustment";
  }
  if (clip.kind === "freeze") {
    const asset = project.assets[clip.assetId];
    return `Freeze ${asset?.name ?? ""}`.trim();
  }
  const asset = project.assets[clip.assetId];
  if (clip.kind === "audio") {
    const base = asset?.name ?? "Audio";
    return clip.audioRole ? `${base} (${clip.audioRole})` : base;
  }
  return asset?.name ?? "Clip";
}

function collectUniqueKeyframeTimes(clip: Clip): number[] {
  const times: number[] = [];
  for (const arr of Object.values(clip.keyframes)) {
    if (!arr) continue;
    for (const kf of arr) {
      if (!times.some((t) => Math.abs(t - kf.localTime) < 0.015)) {
        times.push(kf.localTime);
      }
    }
  }
  return times;
}

type DragSession =
  | {
      kind: "scrub";
    }
  | {
      kind: "trim";
      clipId: string;
      edge: "left" | "right";
      startClientX: number;
      origBoundarySec: Seconds;
      baseProject: ProjectState;
      candidates: number[];
      latestProject: ProjectState;
    }
  | {
      kind: "move";
      primaryClipId: string;
      movingClipIds: string[];
      startClientX: number;
      startClientY: number;
      origStartSec: Seconds;
      origDurationSec: Seconds;
      baseProject: ProjectState;
      candidates: number[];
      latestProject: ProjectState;
      hasMoved: boolean;
    }
  | {
      kind: "slip";
      clipId: string;
      startClientX: number;
      baseProject: ProjectState;
      latestProject: ProjectState;
    }
  | {
      kind: "marquee";
      startLocalX: number;
      startLocalY: number;
      curLocalX: number;
      curLocalY: number;
      additive: boolean;
      initialSelectedIds: string[];
    };

interface SeamItem {
  key: string;
  trackId: string;
  leftClip: Clip;
  rightClip: Clip;
  seamSec: Seconds;
  transition?: Transition;
}

function safeSetPointerCapture(
  target: Element | null | undefined,
  pointerId: number,
): void {
  if (!target) return;
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // Ignore synthetic or detached pointers that cannot be captured
  }
}

interface ContextMenuState {
  x: number;
  y: number;
  timeSec: Seconds;
  clipId?: string;
  markerId?: string;
}

export function TimelinePanel({
  project,
  displayProject,
  viewport,
  toolbarProps,
  reversingClipIds,
  canPaste,
  mediaCache = sharedMediaCache,
  onUpdateViewport,
  onBeginScrub,
  onScrubTo,
  onEndScrub,
  onBeginTransaction,
  onCommitTransaction,
  onCancelTransaction,
  onSelectClips,
  onSelectTransition,
  onSelectMarker,
  onSplitClipAt,
  onAddTrack,
  onToggleTrackProp,
  onContextAction,
  onDropAssetPayload,
  onDropExternalFiles,
}: TimelinePanelProps) {
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const pendingZoomScrollLeftRef = useRef<number | null>(null);
  const playheadSecRef = useRef(viewport.playheadSec);
  playheadSecRef.current = viewport.playheadSec;
  const onEndScrubRef = useRef(onEndScrub);
  onEndScrubRef.current = onEndScrub;
  const onCancelTransactionRef = useRef(onCancelTransaction);
  onCancelTransactionRef.current = onCancelTransaction;
  const onUpdateViewportRef = useRef(onUpdateViewport);
  onUpdateViewportRef.current = onUpdateViewport;
  const [marqueeRect, setMarqueeRect] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dropHint, setDropHint] = useState<{
    xPx: number;
    trackId?: string;
    seamKey?: string;
  } | null>(null);

  const { rows, totalHeightPx } = useMemo(
    () => computeTrackLayout(displayProject),
    [displayProject],
  );

  const projectDurationSec = useMemo(
    () => computeProjectDuration(displayProject),
    [displayProject],
  );

  const pps = Math.max(1, viewport.pixelsPerSecond);
  const totalWidthPx = Math.max(
    viewport.viewportWidthPx + 120,
    timeToPx(Math.max(projectDurationSec + 15, 30), pps),
  );

  // Measure timeline scroll viewport
  useEffect(() => {
    const el = scrollBodyRef.current;
    if (!el) return;

    const updateSize = () => {
      onUpdateViewport({
        viewportWidthPx: Math.max(200, el.clientWidth),
        viewportHeightPx: Math.max(120, el.clientHeight),
      });
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onUpdateViewport]);

  // Sync programmatic scrollLeftPx changes (e.g. anchored zoom / Zoom to Fit)
  useLayoutEffect(() => {
    const el = scrollBodyRef.current;
    if (!el) return;
    if (pendingZoomScrollLeftRef.current !== null) {
      const targetScroll = pendingZoomScrollLeftRef.current;
      pendingZoomScrollLeftRef.current = null;
      el.scrollLeft = targetScroll;
      return;
    }
    if (Math.abs(el.scrollLeft - viewport.scrollLeftPx) > 1.5) {
      el.scrollLeft = viewport.scrollLeftPx;
    }
  }, [viewport.scrollLeftPx, totalWidthPx]);

  // Cancel/end any active drag or scrub transaction if unmounted mid-interaction
  useEffect(() => {
    return () => {
      const activeDrag = dragRef.current;
      if (!activeDrag) return;
      dragRef.current = null;
      if (activeDrag.kind === "scrub") {
        onEndScrubRef.current(playheadSecRef.current);
      } else if (
        activeDrag.kind === "trim" ||
        activeDrag.kind === "move" ||
        activeDrag.kind === "slip"
      ) {
        onCancelTransactionRef.current();
        onUpdateViewportRef.current({ activeDragDraft: null, snapGuides: [] });
      }
    };
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setContextMenu(null);
      }
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [contextMenu]);

  const handleScroll = useCallback(() => {
    const el = scrollBodyRef.current;
    if (!el) return;
    onUpdateViewport({
      scrollLeftPx: el.scrollLeft,
      scrollTopPx: el.scrollTop,
    });
  }, [onUpdateViewport]);

  const rowAtLocalY = useCallback(
    (localY: number): TrackLayoutRow | undefined => {
      const trackY = localY - TIMELINE_RULER_HEIGHT;
      return rows.find(
        (r) => trackY >= r.topPx && trackY <= r.topPx + r.heightPx + TIMELINE_TRACK_GAP,
      );
    },
    [rows],
  );

  const clientToTimelineCoords = useCallback(
    (clientX: number, clientY: number) => {
      const el = scrollBodyRef.current;
      if (!el) {
        return { localX: 0, localY: 0, viewportX: 0, viewportY: 0, timeSec: 0 };
      }
      const rect = el.getBoundingClientRect();
      const viewportX = clientX - rect.left;
      const viewportY = clientY - rect.top;
      const localX = viewportX + el.scrollLeft;
      const localY = viewportY + el.scrollTop;
      const timeSec = Math.max(0, pxToTime(localX, pps));
      return { localX, localY, viewportX, viewportY, timeSec };
    },
    [pps],
  );

  // Adjacent seams for bow-tie transition badges (O(N+T) via Map index)
  const seamsByTrack = useMemo(() => {
    const transitionsBySeam = new Map<string, Transition>();
    for (const t of Object.values(displayProject.transitions)) {
      transitionsBySeam.set(`${t.trackId}__${t.leftClipId}__${t.rightClipId}`, t);
    }

    const map = new Map<string, SeamItem[]>();
    for (const row of rows) {
      const track = row.track;
      const items: SeamItem[] = [];
      for (let i = 0; i < track.clipIds.length - 1; i++) {
        const left = displayProject.clips[track.clipIds[i]];
        const right = displayProject.clips[track.clipIds[i + 1]];
        if (!left || !right) continue;
        const leftEnd = left.startTime + left.duration;
        if (Math.abs(leftEnd - right.startTime) <= 0.05) {
          const transition = transitionsBySeam.get(
            `${track.id}__${left.id}__${right.id}`,
          );
          items.push({
            key: `${left.id}__${right.id}`,
            trackId: track.id,
            leftClip: left,
            rightClip: right,
            seamSec: leftEnd,
            transition,
          });
        }
      }
      if (items.length > 0) {
        map.set(track.id, items);
      }
    }
    return map;
  }, [displayProject.clips, displayProject.transitions, rows]);

  // Visible virtualized clips within horizontal & vertical overscan
  const overscanPx = Math.max(200, viewport.viewportWidthPx * 0.5);
  const visStartSec = Math.max(0, pxToTime(viewport.scrollLeftPx - overscanPx, pps));
  const visEndSec = pxToTime(
    viewport.scrollLeftPx + viewport.viewportWidthPx + overscanPx,
    pps,
  );

  const visibleRows = useMemo(() => {
    const minY = viewport.scrollTopPx - 80;
    const maxY = viewport.scrollTopPx + viewport.viewportHeightPx + 80;
    return rows.filter(
      (r) => r.topPx + r.heightPx >= minY && r.topPx <= maxY,
    );
  }, [rows, viewport.scrollTopPx, viewport.viewportHeightPx]);

  // Pointer interactions on background / ruler
  const handleBodyPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    setContextMenu(null);

    const { localX, localY, viewportY, timeSec } = clientToTimelineCoords(
      e.clientX,
      e.clientY,
    );

    // Clicked inside sticky Time Ruler
    if (viewportY <= TIMELINE_RULER_HEIGHT) {
      // Check marker hit first
      const hitMarker = displayProject.markers.find((m) => {
        const mx = timeToPx(m.timeSec, pps);
        return Math.abs(mx - localX) <= 8;
      });
      if (hitMarker) {
        onSelectMarker(hitMarker.id);
        onScrubTo(hitMarker.timeSec);
        return;
      }

      safeSetPointerCapture(e.currentTarget, e.pointerId);
      dragRef.current = { kind: "scrub" };
      onBeginScrub();
      const snapped = snapToFrame(timeSec, displayProject.canvas.fps);
      onScrubTo(snapped);
      return;
    }

    // Clicked empty track lane -> start marquee selection
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!additive) {
      onSelectClips([]);
      onSelectTransition(null);
      onSelectMarker(null);
    }

    safeSetPointerCapture(e.currentTarget, e.pointerId);
    dragRef.current = {
      kind: "marquee",
      startLocalX: localX,
      startLocalY: localY,
      curLocalX: localX,
      curLocalY: localY,
      additive,
      initialSelectedIds: viewport.selectedClipIds,
    };
    setMarqueeRect({ x: localX, y: localY, w: 0, h: 0 });
  };

  const handleClipPointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    clip: Clip,
    track: Track,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setContextMenu(null);

    const { timeSec } = clientToTimelineCoords(e.clientX, e.clientY);

    if (viewport.cursorMode === "blade") {
      if (!track.locked) {
        onSplitClipAt(clip.id, snapToFrame(timeSec, displayProject.canvas.fps));
      }
      return;
    }

    if (viewport.cursorMode === "select-left") {
      const ids = Object.values(displayProject.clips)
        .filter((c) => c.startTime + c.duration <= timeSec + 0.01)
        .map((c) => c.id);
      onSelectClips(ids);
      return;
    }

    if (viewport.cursorMode === "select-right") {
      const ids = Object.values(displayProject.clips)
        .filter((c) => c.startTime >= timeSec - 0.01)
        .map((c) => c.id);
      onSelectClips(ids);
      return;
    }

    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    let nextSelected: string[];
    if (additive) {
      if (viewport.selectedClipIds.includes(clip.id)) {
        nextSelected = viewport.selectedClipIds.filter((id) => id !== clip.id);
      } else {
        nextSelected = [...viewport.selectedClipIds, clip.id];
      }
    } else if (viewport.selectedClipIds.includes(clip.id)) {
      nextSelected = [...viewport.selectedClipIds];
    } else {
      nextSelected = [clip.id];
    }

    // Expand selection visually for grouped clips
    if (clip.groupId) {
      const groupMembers = Object.values(displayProject.clips)
        .filter((c) => c.groupId === clip.groupId)
        .map((c) => c.id);
      for (const gid of groupMembers) {
        if (!nextSelected.includes(gid)) nextSelected.push(gid);
      }
    }

    onSelectClips(nextSelected);

    if (track.locked) return;

    safeSetPointerCapture(scrollBodyRef.current, e.pointerId);

    // Alt + Drag => Slip edit on video/audio
    if (e.altKey && (clip.kind === "video" || clip.kind === "audio")) {
      onBeginTransaction("Slip Clip");
      dragRef.current = {
        kind: "slip",
        clipId: clip.id,
        startClientX: e.clientX,
        baseProject: project,
        latestProject: project,
      };
      return;
    }

    const movingIds = nextSelected.includes(clip.id) ? nextSelected : [clip.id];
    const candidates = viewport.snappingEnabled
      ? computeSnappingCandidates(project, viewport, movingIds)
      : [];

    onBeginTransaction("Move Clips");
    dragRef.current = {
      kind: "move",
      primaryClipId: clip.id,
      movingClipIds: movingIds,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origStartSec: clip.startTime,
      origDurationSec: clip.duration,
      baseProject: project,
      candidates,
      latestProject: project,
      hasMoved: false,
    };
  };

  const handleTrimPointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    clip: Clip,
    track: Track,
    edge: "left" | "right",
  ) => {
    if (e.button !== 0 || track.locked) return;
    e.stopPropagation();
    setContextMenu(null);

    onSelectClips([clip.id]);
    safeSetPointerCapture(scrollBodyRef.current, e.pointerId);

    const candidates = viewport.snappingEnabled
      ? computeSnappingCandidates(project, viewport, [clip.id])
      : [];

    onBeginTransaction(edge === "left" ? "Trim Start" : "Trim End");
    dragRef.current = {
      kind: "trim",
      clipId: clip.id,
      edge,
      startClientX: e.clientX,
      origBoundarySec: edge === "left" ? clip.startTime : clip.startTime + clip.duration,
      baseProject: project,
      candidates,
      latestProject: project,
    };
  };

  const handleBodyPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const { localX, localY, viewportY, timeSec } = clientToTimelineCoords(
      e.clientX,
      e.clientY,
    );

    if (viewport.previewAxisEnabled && !dragRef.current) {
      if (viewportY > TIMELINE_RULER_HEIGHT) {
        onUpdateViewport({ previewAxisSec: Math.max(0, timeSec) });
      } else if (viewport.previewAxisSec !== null) {
        onUpdateViewport({ previewAxisSec: null });
      }
    }

    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === "scrub") {
      onScrubTo(snapToFrame(Math.max(0, timeSec), displayProject.canvas.fps));
      return;
    }

    if (drag.kind === "trim") {
      const deltaSec = (e.clientX - drag.startClientX) / pps;
      let targetBoundary = Math.max(0, drag.origBoundarySec + deltaSec);
      const guides: SnapGuide[] = [];

      if (viewport.snappingEnabled) {
        const snap = snapTimeToCandidates(targetBoundary, drag.candidates, pps, 8);
        if (snap.snapped && snap.guideSec !== null) {
          targetBoundary = snap.snappedTime;
          guides.push({ axis: "timeline", position: snap.guideSec });
        }
      }

      const nextDraft = trimClipEdge(
        drag.baseProject,
        drag.clipId,
        drag.edge,
        targetBoundary,
        {
          magnet: viewport.magnetEnabled,
          linkage: viewport.linkageEnabled,
        },
      );
      drag.latestProject = nextDraft;
      onUpdateViewport({
        activeDragDraft: nextDraft,
        snapGuides: guides,
      });
      return;
    }

    if (drag.kind === "slip") {
      const deltaSourceSec = -(e.clientX - drag.startClientX) / pps;
      const nextDraft = slipClip(drag.baseProject, drag.clipId, deltaSourceSec);
      drag.latestProject = nextDraft;
      onUpdateViewport({ activeDragDraft: nextDraft });
      return;
    }

    if (drag.kind === "move") {
      if (
        !drag.hasMoved &&
        Math.abs(e.clientX - drag.startClientX) < 3 &&
        Math.abs(e.clientY - drag.startClientY) < 3
      ) {
        return;
      }
      drag.hasMoved = true;

      let deltaSec = (e.clientX - drag.startClientX) / pps;
      const guides: SnapGuide[] = [];

      if (viewport.snappingEnabled) {
        const candStart = Math.max(0, drag.origStartSec + deltaSec);
        const candEnd = candStart + drag.origDurationSec;
        const snapStart = snapTimeToCandidates(candStart, drag.candidates, pps, 8);
        const snapEnd = snapTimeToCandidates(candEnd, drag.candidates, pps, 8);

        if (
          snapStart.snapped &&
          (!snapEnd.snapped ||
            Math.abs(snapStart.snappedTime - candStart) <=
              Math.abs(snapEnd.snappedTime - candEnd))
        ) {
          deltaSec = snapStart.snappedTime - drag.origStartSec;
          if (snapStart.guideSec !== null) {
            guides.push({ axis: "timeline", position: snapStart.guideSec });
          }
        } else if (snapEnd.snapped) {
          deltaSec = snapEnd.snappedTime - drag.origDurationSec - drag.origStartSec;
          if (snapEnd.guideSec !== null) {
            guides.push({ axis: "timeline", position: snapEnd.guideSec });
          }
        }
      }

      const hoveredRow = rowAtLocalY(localY);
      const orderedMovingIds = [
        drag.primaryClipId,
        ...drag.movingClipIds.filter((id) => id !== drag.primaryClipId),
      ];
      const nextDraft = moveClips(
        drag.baseProject,
        orderedMovingIds,
        deltaSec,
        hoveredRow?.track.id,
        {
          magnet: viewport.magnetEnabled,
          linkage: viewport.linkageEnabled,
          preventOverlap: true,
        },
      );
      drag.latestProject = nextDraft;
      onUpdateViewport({
        activeDragDraft: nextDraft,
        snapGuides: guides,
      });
      return;
    }

    if (drag.kind === "marquee") {
      drag.curLocalX = localX;
      drag.curLocalY = localY;
      const x = Math.min(drag.startLocalX, localX);
      const y = Math.min(drag.startLocalY, localY);
      const w = Math.abs(localX - drag.startLocalX);
      const h = Math.abs(localY - drag.startLocalY);
      setMarqueeRect({ x, y, w, h });

      const tStart = pxToTime(x, pps);
      const tEnd = pxToTime(x + w, pps);
      const hitIds = new Set<string>(drag.additive ? drag.initialSelectedIds : []);

      for (const row of rows) {
        const laneTop = TIMELINE_RULER_HEIGHT + row.topPx;
        const laneBottom = laneTop + row.heightPx;
        if (laneBottom < y || laneTop > y + h) continue;
        for (const cid of row.track.clipIds) {
          const clip = displayProject.clips[cid];
          if (!clip) continue;
          if (clip.startTime <= tEnd && clip.startTime + clip.duration >= tStart) {
            hitIds.add(cid);
          }
        }
      }
      onSelectClips(Array.from(hitIds));
    }
  };

  const handleBodyPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;

    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured
    }

    if (drag.kind === "scrub") {
      const { timeSec } = clientToTimelineCoords(e.clientX, e.clientY);
      onEndScrub(snapToFrame(Math.max(0, timeSec), displayProject.canvas.fps));
      return;
    }

    if (drag.kind === "marquee") {
      setMarqueeRect(null);
      return;
    }

    if (drag.kind === "move" && !drag.hasMoved) {
      onCancelTransaction();
      onUpdateViewport({ activeDragDraft: null, snapGuides: [] });
      return;
    }

    onCommitTransaction(drag.latestProject);
    onUpdateViewport({ activeDragDraft: null, snapGuides: [] });
  };

  const handleBodyPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setMarqueeRect(null);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    if (drag.kind === "trim" || drag.kind === "move" || drag.kind === "slip") {
      onCancelTransaction();
      onUpdateViewport({ activeDragDraft: null, snapGuides: [] });
    }
  };

  const handleBodyPointerLeave = () => {
    if (viewport.previewAxisSec !== null) {
      onUpdateViewport({ previewAxisSec: null });
    }
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    const el = scrollBodyRef.current;
    if (!el) return;

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const pointerViewportX = e.clientX - rect.left;
      const anchorTimeSec = pxToTime(el.scrollLeft + pointerViewportX, pps);
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextPps = Math.max(
        toolbarProps.minPps,
        Math.min(toolbarProps.maxPps, pps * factor),
      );
      const nextScrollLeft = computeZoomScrollLeft(
        anchorTimeSec,
        nextPps,
        pointerViewportX,
      );
      pendingZoomScrollLeftRef.current = nextScrollLeft;
      onUpdateViewport({
        pixelsPerSecond: nextPps,
        scrollLeftPx: nextScrollLeft,
      });
      return;
    }

    if (e.shiftKey && Math.abs(e.deltaY) > 0) {
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    }
  };

  // Drag-and-drop from AssetToolPanel or external OS files
  const resolveDropContext = (
    clientX: number,
    clientY: number,
  ): { ctx: TimelineDropContext; xPx: number; seamKey?: string } => {
    const { localX, localY, timeSec } = clientToTimelineCoords(clientX, clientY);
    const snappedSec = snapToFrame(Math.max(0, timeSec), displayProject.canvas.fps);
    const row = rowAtLocalY(localY);

    let seamTarget: TimelineDropContext["seam"];
    let seamKey: string | undefined;
    if (row) {
      const seams = seamsByTrack.get(row.track.id) ?? [];
      for (const s of seams) {
        const sx = timeToPx(s.seamSec, pps);
        if (Math.abs(sx - localX) <= 18) {
          seamTarget = {
            trackId: s.trackId,
            leftClipId: s.leftClip.id,
            rightClipId: s.rightClip.id,
          };
          seamKey = s.key;
          break;
        }
      }
    }

    return {
      ctx: {
        trackId: row?.track.id,
        timeSec: snappedSec,
        seam: seamTarget,
      },
      xPx: timeToPx(snappedSec, pps),
      seamKey,
    };
  };

  const handleDragOver = (e: ReactDragEvent<HTMLDivElement>) => {
    const types = Array.from(e.dataTransfer.types);
    if (
      types.includes("application/x-clipmaid-asset") ||
      types.includes("Files")
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      const resolved = resolveDropContext(e.clientX, e.clientY);
      setDropHint({
        xPx: resolved.xPx,
        trackId: resolved.ctx.trackId,
        seamKey: resolved.seamKey,
      });
    }
  };

  const handleDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDropHint(null);
    const { ctx } = resolveDropContext(e.clientX, e.clientY);

    const rawAsset = e.dataTransfer.getData("application/x-clipmaid-asset");
    if (rawAsset) {
      onDropAssetPayload(rawAsset, ctx);
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onDropExternalFiles(e.dataTransfer.files, ctx);
    }
  };

  const handleContextMenu = (
    e: ReactMouseEvent<HTMLDivElement>,
    targetClipId?: string,
    targetMarkerId?: string,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const { timeSec } = clientToTimelineCoords(e.clientX, e.clientY);
    if (targetClipId && !viewport.selectedClipIds.includes(targetClipId)) {
      onSelectClips([targetClipId]);
    }
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      timeSec: snapToFrame(Math.max(0, timeSec), displayProject.canvas.fps),
      clipId: targetClipId,
      markerId: targetMarkerId,
    });
  };

  const contextClip = contextMenu?.clipId
    ? displayProject.clips[contextMenu.clipId]
    : undefined;
  const contextClipTrack = contextClip
    ? displayProject.tracks[contextClip.trackId]
    : undefined;
  const isContextTrackLocked = Boolean(contextClipTrack?.locked);

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-editor-bg">
      {/* Top Toolbar */}
      <TimelineToolbar {...toolbarProps} />

      {/* Main Split: Fixed Track Headers (176px) + Scrollable Timeline */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Fixed Track Headers Column */}
        <div className="flex w-44 shrink-0 flex-col border-r border-rule bg-editor-panel">
          {/* Ruler Header Corner with + Video / + Audio */}
          <div
            className="flex shrink-0 items-center justify-between gap-1 border-b border-rule bg-editor-panel-2 px-2"
            style={{ height: `${TIMELINE_RULER_HEIGHT}px` }}
          >
            <button
              type="button"
              onClick={() => onAddTrack("video")}
              className="inline-flex h-5 items-center gap-1 rounded-none border border-rule bg-editor-panel px-1.5 text-[11px] text-ink-2 transition-colors hover:border-rule-2 hover:bg-editor-panel-3 hover:text-ink"
              title="Add Overlay Video Track"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>Video</span>
            </button>
            <button
              type="button"
              onClick={() => onAddTrack("audio")}
              className="inline-flex h-5 items-center gap-1 rounded-none border border-rule bg-editor-panel px-1.5 text-[11px] text-ink-2 transition-colors hover:border-rule-2 hover:bg-editor-panel-3 hover:text-ink"
              title="Add Audio Track"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>Audio</span>
            </button>
          </div>

          {/* Synchronized Track Header Rows */}
          <div className="relative min-h-0 flex-1 overflow-hidden">
            <div
              style={{
                transform: `translate3d(0, ${-viewport.scrollTopPx}px, 0)`,
                height: `${totalHeightPx}px`,
              }}
              className="relative w-full"
            >
              {rows.map((row) => {
                const tr = row.track;
                const isMain = tr.role === "main";
                const showVisible = tr.kind !== "audio";
                const showAudio = tr.kind === "video" || tr.kind === "audio";
                return (
                  <div
                    key={tr.id}
                    style={{
                      transform: `translate3d(0, ${row.topPx}px, 0)`,
                      height: `${row.heightPx}px`,
                    }}
                    className={`absolute inset-x-0 top-0 flex items-center justify-between gap-1 border-b border-rule px-2 ${
                      tr.locked
                        ? "bg-editor-bg opacity-70"
                        : "bg-editor-panel"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-ink">
                        {tr.name}
                      </span>
                      {isMain ? (
                        <span className="shrink-0 rounded-none border border-editor-accent-blue bg-editor-bg px-1 py-0.5 text-[10px] font-medium text-editor-accent-blue">
                          Main
                        </span>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {showVisible ? (
                        <button
                          type="button"
                          onClick={() => onToggleTrackProp(tr.id, "visible")}
                          aria-label={tr.visible ? "Hide Track" : "Show Track"}
                          title={tr.visible ? "Hide Track" : "Show Track"}
                          className={`inline-flex h-5 w-5 items-center justify-center rounded-none transition-colors ${
                            tr.visible
                              ? "text-ink-2 hover:bg-editor-panel-3 hover:text-ink"
                              : "bg-error-soft text-error"
                          }`}
                        >
                          {tr.visible ? (
                            <Eye className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <EyeOff className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      ) : null}

                      {showAudio ? (
                        <>
                          <button
                            type="button"
                            onClick={() => onToggleTrackProp(tr.id, "muted")}
                            aria-label={tr.muted ? "Unmute Track" : "Mute Track"}
                            title={tr.muted ? "Unmute Track" : "Mute Track"}
                            className={`inline-flex h-5 w-5 items-center justify-center rounded-none transition-colors ${
                              tr.muted
                                ? "bg-error-soft text-error"
                                : "text-ink-2 hover:bg-editor-panel-3 hover:text-ink"
                            }`}
                          >
                            {tr.muted ? (
                              <VolumeX className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Volume2 className="h-3 w-3" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleTrackProp(tr.id, "solo")}
                            aria-label={tr.solo ? "Unsolo Track" : "Solo Track"}
                            title={tr.solo ? "Disable Solo" : "Solo Track"}
                            className={`inline-flex h-5 w-5 items-center justify-center rounded-none text-[10px] font-semibold transition-colors ${
                              tr.solo
                                ? "bg-editor-accent text-accent-ink"
                                : "text-muted hover:bg-editor-panel-3 hover:text-ink"
                            }`}
                          >
                            S
                          </button>
                        </>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => onToggleTrackProp(tr.id, "locked")}
                        aria-label={tr.locked ? "Unlock Track" : "Lock Track"}
                        title={tr.locked ? "Unlock Track" : "Lock Track"}
                        className={`inline-flex h-5 w-5 items-center justify-center rounded-none transition-colors ${
                          tr.locked
                            ? "bg-accent-soft text-accent"
                            : "text-muted hover:bg-editor-panel-3 hover:text-ink"
                        }`}
                      >
                        {tr.locked ? (
                          <Lock className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <Unlock className="h-3 w-3" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Scrollable Timeline Body */}
        <div
          ref={scrollBodyRef}
          onScroll={handleScroll}
          onPointerDown={handleBodyPointerDown}
          onPointerMove={handleBodyPointerMove}
          onPointerUp={handleBodyPointerUp}
          onPointerCancel={handleBodyPointerCancel}
          onPointerLeave={handleBodyPointerLeave}
          onWheel={handleWheel}
          onDragOver={handleDragOver}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDropHint(null);
            }
          }}
          onDrop={handleDrop}
          onContextMenu={(e) => handleContextMenu(e)}
          className={`relative min-h-0 flex-1 overflow-auto bg-editor-bg ${
            viewport.cursorMode === "blade" ? "cursor-crosshair" : "cursor-default"
          }`}
        >
          {/* Sticky DPR Canvas Layer */}
          <div
            className="pointer-events-none sticky top-0 left-0 z-10"
            style={{
              width: `${Math.max(1, viewport.viewportWidthPx)}px`,
              height: `${Math.max(1, viewport.viewportHeightPx)}px`,
              marginBottom: `-${Math.max(1, viewport.viewportHeightPx)}px`,
            }}
          >
            <TimelineCanvas
              project={displayProject}
              rows={rows}
              playheadSec={viewport.playheadSec}
              previewAxisSec={viewport.previewAxisSec}
              inPointSec={viewport.inPointSec}
              outPointSec={viewport.outPointSec}
              selectedMarkerId={viewport.selectedMarkerId}
              pixelsPerSecond={pps}
              scrollLeftPx={viewport.scrollLeftPx}
              scrollTopPx={viewport.scrollTopPx}
              viewportWidthPx={viewport.viewportWidthPx}
              viewportHeightPx={viewport.viewportHeightPx}
              mediaCache={mediaCache}
            />
          </div>

          {/* Virtualized Interactive Clip/Seam/Guide Surface */}
          <div
            className="relative z-20"
            style={{
              width: `${totalWidthPx}px`,
              height: `${TIMELINE_RULER_HEIGHT + totalHeightPx}px`,
            }}
          >
            {/* Marker double-click / right-click hitboxes on ruler */}
            {displayProject.markers.map((marker) => {
              const mx = timeToPx(marker.timeSec, pps);
              if (
                mx < viewport.scrollLeftPx - 40 ||
                mx > viewport.scrollLeftPx + viewport.viewportWidthPx + 40
              ) {
                return null;
              }
              return (
                <div
                  key={marker.id}
                  title={`${marker.label} (Click to jump, Right-click for options)`}
                  onContextMenu={(e) => handleContextMenu(e, undefined, marker.id)}
                  style={{
                    transform: `translate3d(${mx - 7}px, 2px, 0)`,
                    width: "14px",
                    height: `${TIMELINE_RULER_HEIGHT - 4}px`,
                  }}
                  className="absolute top-0 left-0 cursor-pointer"
                />
              );
            })}

            {/* Virtualized Clips & Seam Transition Badges */}
            {visibleRows.map((row) => {
              const track = row.track;
              const laneTop = TIMELINE_RULER_HEIGHT + row.topPx;
              const seams = seamsByTrack.get(track.id) ?? [];

              return (
                <div key={track.id}>
                  {track.clipIds.map((clipId) => {
                    const clip = displayProject.clips[clipId];
                    if (!clip) return null;
                    const clipEnd = clip.startTime + clip.duration;
                    if (clipEnd < visStartSec || clip.startTime > visEndSec) {
                      return null;
                    }

                    const x = timeToPx(clip.startTime, pps);
                    const w = Math.max(8, timeToPx(clip.duration, pps));
                    const isSelected = viewport.selectedClipIds.includes(clip.id);
                    const colors = getClipColors(clip);
                    const isReversing = reversingClipIds.has(clip.id);
                    const kfTimes = collectUniqueKeyframeTimes(clip);
                    const isMuted =
                      (clip.kind === "video" || clip.kind === "audio") &&
                      clip.audio.muted;
                    const speedVal =
                      clip.kind === "video" || clip.kind === "audio"
                        ? clip.speed
                        : 1;
                    const isReversed =
                      (clip.kind === "video" || clip.kind === "audio") &&
                      clip.reversed;

                    return (
                      <div
                        key={clip.id}
                        role="button"
                        tabIndex={0}
                        aria-label={getClipDisplayTitle(clip, displayProject)}
                        aria-selected={isSelected}
                        onPointerDown={(e) => handleClipPointerDown(e, clip, track)}
                        onContextMenu={(e) => handleContextMenu(e, clip.id)}
                        style={{
                          transform: `translate3d(${x}px, ${laneTop + 2}px, 0)`,
                          width: `${w}px`,
                          height: `${Math.max(18, row.heightPx - 4)}px`,
                          backgroundColor: colors.bg,
                          borderColor: isSelected
                            ? "var(--color-editor-playhead, var(--color-ink))"
                            : colors.border,
                          opacity: track.visible ? (track.locked ? 0.65 : 0.9) : 0.45,
                        }}
                        className={`group absolute top-0 left-0 select-none overflow-hidden rounded-none border ${
                          isSelected ? "z-30 ring-1 ring-ink" : "z-20"
                        } ${track.locked ? "cursor-not-allowed" : "cursor-grab active:cursor-grabbing"}`}
                      >
                        {/* Left Edge Trim Handle */}
                        {!track.locked && viewport.cursorMode === "select" ? (
                          <div
                            role="separator"
                            aria-label="Trim Clip Start"
                            onPointerDown={(e) =>
                              handleTrimPointerDown(e, clip, track, "left")
                            }
                            className="absolute inset-y-0 left-0 z-30 w-2 cursor-ew-resize bg-transparent transition-colors hover:bg-editor-accent"
                          />
                        ) : null}

                        {/* Right Edge Trim Handle */}
                        {!track.locked && viewport.cursorMode === "select" ? (
                          <div
                            role="separator"
                            aria-label="Trim Clip End"
                            onPointerDown={(e) =>
                              handleTrimPointerDown(e, clip, track, "right")
                            }
                            className="absolute inset-y-0 right-0 z-30 w-2 cursor-ew-resize bg-transparent transition-colors hover:bg-editor-accent"
                          />
                        ) : null}

                        {/* Clip Top Header Strip (Title + Badges) */}
                        <div className="pointer-events-none relative z-10 flex items-center justify-between gap-1 px-2 pt-0.5 text-[11px] leading-tight text-ink">
                          <span className="truncate font-medium">
                            {getClipDisplayTitle(clip, displayProject)}
                          </span>

                          <div className="flex shrink-0 items-center gap-1">
                            {isReversing ? (
                              <span className="inline-flex items-center gap-0.5 bg-scrim px-1 text-[10px] text-ink">
                                <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                                <span>Rev</span>
                              </span>
                            ) : isReversed ? (
                              <span
                                className="inline-flex items-center gap-0.5 bg-scrim px-1 text-[10px] text-editor-accent-magenta"
                                title="Reversed"
                              >
                                <Repeat className="h-2.5 w-2.5" aria-hidden="true" />
                              </span>
                            ) : null}

                            {Math.abs(speedVal - 1) > 0.01 ? (
                              <span className="bg-scrim px-1 text-[10px] tabular-nums text-editor-accent-blue">
                                {Number(speedVal.toFixed(2))}x
                              </span>
                            ) : null}

                            {isMuted ? (
                              <span
                                className="bg-scrim px-1 text-[10px] text-error"
                                title="Muted"
                              >
                                <VolumeX className="h-2.5 w-2.5" aria-hidden="true" />
                              </span>
                            ) : null}

                            {clip.kind === "video" && clip.audioDetached ? (
                              <span
                                className="bg-scrim px-1 text-[10px] text-muted"
                                title="Audio Extracted"
                              >
                                <AudioLines className="h-2.5 w-2.5" aria-hidden="true" />
                              </span>
                            ) : null}

                            {clip.groupId ? (
                              <span
                                className="bg-scrim px-1 text-[10px] text-editor-accent"
                                title="Grouped"
                              >
                                <Link2 className="h-2.5 w-2.5" aria-hidden="true" />
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {/* Keyframe Diamonds */}
                        {kfTimes.map((lt, idx) => {
                          const kx = timeToPx(lt, pps);
                          if (kx < 4 || kx > w - 4) return null;
                          return (
                            <span
                              key={`${clip.id}-kf-${idx}`}
                              aria-hidden="true"
                              style={{
                                transform: `translate3d(${kx - 3}px, 0, 0) rotate(45deg)`,
                              }}
                              className="pointer-events-none absolute bottom-1 left-0 h-1.5 w-1.5 bg-editor-accent-magenta"
                            />
                          );
                        })}
                      </div>
                    );
                  })}

                  {/* Seam Transition Bow-Tie Targets */}
                  {seams.map((seam) => {
                    const sx = timeToPx(seam.seamSec, pps);
                    if (
                      sx < viewport.scrollLeftPx - 40 ||
                      sx > viewport.scrollLeftPx + viewport.viewportWidthPx + 40
                    ) {
                      return null;
                    }
                    const isSelectedTrans =
                      seam.transition &&
                      viewport.selectedTransitionId === seam.transition.id;
                    const isDropSeam = dropHint?.seamKey === seam.key;
                    const tr = seam.transition;

                    if (!tr && !isDropSeam) return null;

                    return (
                      <button
                        key={seam.key}
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (tr) onSelectTransition(tr.id);
                        }}
                        title={
                          tr
                            ? `Transition: ${tr.type} (${tr.durationSec.toFixed(2)}s)`
                            : "Drop transition here"
                        }
                        style={{
                          transform: `translate3d(${sx - 11}px, ${
                            laneTop + Math.max(4, row.heightPx / 2 - 11)
                          }px, 0)`,
                        }}
                        className={`absolute top-0 left-0 z-40 flex h-[22px] w-[22px] items-center justify-center rounded-none border transition-colors ${
                          isSelectedTrans
                            ? "border-ink bg-editor-accent text-accent-ink"
                            : isDropSeam
                              ? "border-editor-accent-magenta bg-accent-soft text-editor-accent-magenta"
                              : "border-editor-accent-blue bg-editor-panel-2 text-ink hover:bg-editor-panel-3"
                        }`}
                      >
                        <svg
                          viewBox="0 0 16 16"
                          className="h-3.5 w-3.5 fill-current"
                          aria-hidden="true"
                        >
                          <path d="M2 3l6 5-6 5V3zm12 0v10L8 8l6-5z" />
                        </svg>
                      </button>
                    );
                  })}
                </div>
              );
            })}

            {/* Snap Guides */}
            {viewport.snapGuides
              .filter((g) => g.axis === "timeline")
              .map((guide, idx) => {
                const gx = timeToPx(guide.position, pps);
                return (
                  <div
                    key={`snap-${idx}`}
                    aria-hidden="true"
                    style={{
                      transform: `translate3d(${gx}px, 0, 0)`,
                      height: `${TIMELINE_RULER_HEIGHT + totalHeightPx}px`,
                    }}
                    className="pointer-events-none absolute top-0 left-0 z-40 w-px bg-editor-accent-magenta"
                  />
                );
              })}

            {/* Drag Drop Insertion Line */}
            {dropHint ? (
              <div
                aria-hidden="true"
                style={{
                  transform: `translate3d(${dropHint.xPx}px, ${TIMELINE_RULER_HEIGHT}px, 0)`,
                  height: `${totalHeightPx}px`,
                }}
                className="pointer-events-none absolute top-0 left-0 z-40 w-0.5 bg-editor-accent-blue"
              />
            ) : null}

            {/* Marquee Selection Box */}
            {marqueeRect ? (
              <div
                aria-hidden="true"
                style={{
                  transform: `translate3d(${marqueeRect.x}px, ${marqueeRect.y}px, 0)`,
                  width: `${marqueeRect.w}px`,
                  height: `${marqueeRect.h}px`,
                }}
                className="pointer-events-none absolute top-0 left-0 z-40 border border-editor-accent-blue bg-accent-soft opacity-40"
              />
            ) : null}
          </div>
        </div>
      </div>

      {/* Right-Click Context Menu */}
      {contextMenu ? (
        <div
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: `${Math.max(8, Math.min(contextMenu.x, window.innerWidth - 208))}px`,
            top: `${Math.max(8, Math.min(contextMenu.y, window.innerHeight - 360))}px`,
          }}
          className="fixed z-50 max-h-[calc(100vh-16px)] w-48 overflow-y-auto border border-rule-2 bg-editor-panel-2 p-1 shadow-card"
        >
          {contextMenu.markerId ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const m = displayProject.markers.find(
                    (mk) => mk.id === contextMenu.markerId,
                  );
                  if (m) onScrubTo(m.timeSec);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
              >
                <span>Jump to Marker</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onContextAction(
                    "delete-marker",
                    contextMenu.timeSec,
                    undefined,
                    contextMenu.markerId,
                  );
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-error hover:bg-error-soft"
              >
                <span>Delete Marker</span>
              </button>
            </>
          ) : contextClip ? (
            <>
              <button
                type="button"
                role="menuitem"
                disabled={isContextTrackLocked}
                onClick={() => {
                  onContextAction("split", contextMenu.timeSec, contextClip.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>Split</span>
                <span className="text-muted">Ctrl+B</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onContextAction("copy", contextMenu.timeSec, contextClip.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
              >
                <span>Copy</span>
                <span className="text-muted">Ctrl+C</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={isContextTrackLocked}
                onClick={() => {
                  onContextAction("cut", contextMenu.timeSec, contextClip.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>Cut</span>
                <span className="text-muted">Ctrl+X</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canPaste || isContextTrackLocked}
                onClick={() => {
                  onContextAction("paste", contextMenu.timeSec, contextClip.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>Paste</span>
                <span className="text-muted">Ctrl+V</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={isContextTrackLocked}
                onClick={() => {
                  onContextAction("duplicate", contextMenu.timeSec, contextClip.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>Duplicate</span>
                <span className="text-muted">Ctrl+D</span>
              </button>
              <div className="my-1 h-px bg-rule" />
              {contextClip.kind === "video" && !contextClip.audioDetached && !isContextTrackLocked ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onContextAction(
                      "extract-audio",
                      contextMenu.timeSec,
                      contextClip.id,
                    );
                    setContextMenu(null);
                  }}
                  className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
                >
                  <span>Extract Audio</span>
                  <span className="text-muted">Shift+S</span>
                </button>
              ) : null}
              {contextClip.kind === "video" && !isContextTrackLocked ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onContextAction("freeze", contextMenu.timeSec, contextClip.id);
                    setContextMenu(null);
                  }}
                  className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
                >
                  <span>Freeze Frame</span>
                </button>
              ) : null}
              {(contextClip.kind === "video" || contextClip.kind === "audio") &&
              contextClip.duration <= 120 &&
              !isContextTrackLocked ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onContextAction("reverse", contextMenu.timeSec, contextClip.id);
                    setContextMenu(null);
                  }}
                  className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
                >
                  <span>{contextClip.reversed ? "Unreverse" : "Reverse"}</span>
                </button>
              ) : null}
              {viewport.selectedClipIds.length >= 2 && !isContextTrackLocked ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onContextAction("group", contextMenu.timeSec, contextClip.id);
                    setContextMenu(null);
                  }}
                  className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
                >
                  <span>Group</span>
                  <span className="text-muted">Ctrl+G</span>
                </button>
              ) : null}
              {contextClip.groupId && !isContextTrackLocked ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onContextAction("ungroup", contextMenu.timeSec, contextClip.id);
                    setContextMenu(null);
                  }}
                  className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
                >
                  <span>Ungroup</span>
                  <span className="text-muted">Ctrl+Shift+G</span>
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onContextAction("add-marker", contextMenu.timeSec, contextClip.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
              >
                <span>Add Marker</span>
                <span className="text-muted">M</span>
              </button>
              <div className="my-1 h-px bg-rule" />
              <button
                type="button"
                role="menuitem"
                disabled={isContextTrackLocked}
                onClick={() => {
                  onContextAction("delete", contextMenu.timeSec, contextClip.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-error hover:bg-error-soft disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>Delete</span>
                <span>Del</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={isContextTrackLocked}
                onClick={() => {
                  onContextAction(
                    "ripple-delete",
                    contextMenu.timeSec,
                    contextClip.id,
                  );
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-error hover:bg-error-soft disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>Ripple Delete</span>
                <span>Shift+Del</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                disabled={!canPaste}
                onClick={() => {
                  onContextAction("paste", contextMenu.timeSec);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
              >
                <span>Paste</span>
                <span className="text-muted">Ctrl+V</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onContextAction("add-marker", contextMenu.timeSec);
                  setContextMenu(null);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-ink hover:bg-editor-panel-3"
              >
                <span>Add Marker</span>
                <span className="text-muted">M</span>
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
