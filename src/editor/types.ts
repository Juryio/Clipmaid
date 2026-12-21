export type Seconds = number;

export type StudioAspectRatio = "original" | "16:9" | "9:16" | "1:1" | "4:5" | "4:3";

export type StudioTransitionType =
  | "dissolve"
  | "fadeblack"
  | "slideleft"
  | "slideright"
  | "slideup"
  | "slidedown"
  | "zoomin";

export type StudioFilterPresetId =
  | "none"
  | "cinematic"
  | "vivid"
  | "warm"
  | "cool"
  | "bw"
  | "vintage"
  | "crisp";

export type EasingMode = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "step";

export type AnimatableProperty =
  | "positionX"
  | "positionY"
  | "scaleX"
  | "scaleY"
  | "rotation"
  | "opacity"
  | "volumeDb";

export interface Keyframe {
  id: string;
  localTime: Seconds;
  value: number;
  easing: EasingMode;
}

export type KeyframeMap = Partial<Record<AnimatableProperty, Keyframe[]>>;

export interface AudioStreamInfo {
  index: number;
  role: string;
  channels: number;
  sampleRate: number;
}

export interface MediaAsset {
  id: string;
  kind: "video" | "audio" | "image";
  name: string;
  filePath?: string;
  assetUrl: string;
  reversedProxyUrl?: string;
  reversedProxyPath?: string;
  durationSec: Seconds;
  fps: number;
  width: number;
  height: number;
  hasVideo: boolean;
  audioStreams: AudioStreamInfo[];
}

export interface ImportedMediaInfo {
  file_path: string;
  file_name: string;
  kind: "video" | "audio" | "image";
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  audio_tracks: number;
  audio_track_roles?: string[];
}

export interface ClipTransform {
  positionX: number;
  positionY: number;
  scaleX: number;
  scaleY: number;
  uniformScale: boolean;
  rotation: number;
  opacity: number;
  flipH: boolean;
  flipV: boolean;
  crop: { x: number; y: number; width: number; height: number };
}

export interface ClipAdjustments {
  filterPreset: StudioFilterPresetId;
  filterIntensity: number;
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
  vignette: number;
}

export interface ClipAudioSettings {
  volumeDb: number;
  muted: boolean;
  fadeInSec: Seconds;
  fadeOutSec: Seconds;
  trackVolumesPct: Record<string, number>;
  trackMutes: Record<string, boolean>;
}

export type TextAnimationPreset = "none" | "fade" | "slide-up" | "slide-down" | "scale-up";

export interface TextStyle {
  content: string;
  fontFamily: "Segoe UI" | "Bahnschrift" | "Cascadia Code" | "Georgia" | "Impact";
  fontSize: number;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
  color: string;
  outlineColor: string;
  outlineWidth: number;
  bgColor: string;
  bgOpacity: number;
  bgPadding: number;
  bgRadius: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  inAnimation: TextAnimationPreset;
  inDurationSec: Seconds;
  outAnimation: TextAnimationPreset;
  outDurationSec: Seconds;
}

export interface BaseClip {
  id: string;
  trackId: string;
  startTime: Seconds;
  duration: Seconds;
  groupId?: string;
  linkedClipId?: string;
  keyframes: KeyframeMap;
}

export interface VideoClip extends BaseClip {
  kind: "video";
  assetId: string;
  sourceIn: Seconds;
  sourceOut: Seconds;
  speed: number;
  keepPitch: boolean;
  reversed: boolean;
  audioDetached: boolean;
  transform: ClipTransform;
  adjustments: ClipAdjustments;
  audio: ClipAudioSettings;
}

export interface AudioClip extends BaseClip {
  kind: "audio";
  assetId: string;
  audioStreamIndex: number;
  audioRole: string;
  sourceIn: Seconds;
  sourceOut: Seconds;
  speed: number;
  keepPitch: boolean;
  reversed: boolean;
  audio: ClipAudioSettings;
}

export interface ImageClip extends BaseClip {
  kind: "image";
  assetId: string;
  transform: ClipTransform;
  adjustments: ClipAdjustments;
}

export interface FreezeClip extends BaseClip {
  kind: "freeze";
  assetId: string;
  freezeSourceTime: Seconds;
  transform: ClipTransform;
  adjustments: ClipAdjustments;
}

export interface TextClip extends BaseClip {
  kind: "text";
  style: TextStyle;
  transform: ClipTransform;
}

export interface AdjustmentClip extends BaseClip {
  kind: "adjustment";
  label: string;
  adjustments: ClipAdjustments;
}

export type Clip =
  | VideoClip
  | AudioClip
  | ImageClip
  | FreezeClip
  | TextClip
  | AdjustmentClip;

export type TrackKind = "video" | "audio" | "text" | "adjustment";

export interface Track {
  id: string;
  kind: TrackKind;
  role: "main" | "overlay" | "audio" | "text" | "adjustment";
  name: string;
  zIndex: number;
  visible: boolean;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  clipIds: string[];
}

export interface Transition {
  id: string;
  trackId: string;
  leftClipId: string;
  rightClipId: string;
  type: StudioTransitionType;
  durationSec: Seconds;
}

export interface Marker {
  id: string;
  timeSec: Seconds;
  label: string;
  color: "purple" | "blue" | "magenta" | "cyan" | "white";
  clipId?: string;
}

export interface CanvasSettings {
  aspectRatio: StudioAspectRatio;
  width: number;
  height: number;
  fps: number;
  backgroundMode: "black" | "color" | "blur";
  backgroundColor: string;
}

export interface ProjectState {
  id: string;
  version: 1;
  name: string;
  sourceClipId?: string;
  sourceFilePath?: string;
  canvas: CanvasSettings;
  assets: Record<string, MediaAsset>;
  tracks: Record<string, Track>;
  trackOrder: string[];
  clips: Record<string, Clip>;
  transitions: Record<string, Transition>;
  markers: Marker[];
}

export type CursorMode = "select" | "blade" | "select-left" | "select-right";
export type PreviewMagnification = "fit" | 0.5 | 1 | 2;

export interface SnapGuide {
  axis: "timeline" | "canvas-x" | "canvas-y";
  position: number;
}

export interface TimelineViewportState {
  playheadSec: Seconds;
  isPlaying: boolean;
  shuttleRate: number;
  pixelsPerSecond: number;
  scrollLeftPx: number;
  scrollTopPx: number;
  viewportWidthPx: number;
  viewportHeightPx: number;
  cursorMode: CursorMode;
  previewAxisEnabled: boolean;
  previewAxisSec: Seconds | null;
  magnetEnabled: boolean;
  snappingEnabled: boolean;
  linkageEnabled: boolean;
  previewMagnification: PreviewMagnification;
  inPointSec: Seconds | null;
  outPointSec: Seconds | null;
  selectedClipIds: string[];
  selectedTransitionId: string | null;
  selectedMarkerId: string | null;
  snapGuides: SnapGuide[];
  activeDragDraft: ProjectState | null;
}

export interface HistoryEntry {
  label: string;
  before: ProjectState;
  after: ProjectState;
  coalesceKey?: string;
  timestampMs: number;
}

export interface HistoryState {
  past: HistoryEntry[];
  future: HistoryEntry[];
  transactionBaseline: { label: string; state: ProjectState } | null;
}

export const DEFAULT_CLIP_TRANSFORM: ClipTransform = {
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
};

export const DEFAULT_CLIP_ADJUSTMENTS: ClipAdjustments = {
  filterPreset: "none",
  filterIntensity: 100,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  vignette: 0,
};

export const DEFAULT_CLIP_AUDIO_SETTINGS: ClipAudioSettings = {
  volumeDb: 0,
  muted: false,
  fadeInSec: 0,
  fadeOutSec: 0,
  trackVolumesPct: {},
  trackMutes: {},
};

export const DEFAULT_TEXT_STYLE: TextStyle = {
  content: "Text",
  fontFamily: "Segoe UI",
  fontSize: 64,
  bold: true,
  italic: false,
  align: "center",
  color: "#FFFFFF",
  outlineColor: "#000000",
  outlineWidth: 3,
  bgColor: "#000000",
  bgOpacity: 0,
  bgPadding: 12,
  bgRadius: 6,
  shadowColor: "#000000",
  shadowBlur: 6,
  shadowOffsetX: 0,
  shadowOffsetY: 2,
  inAnimation: "none",
  inDurationSec: 0.25,
  outAnimation: "none",
  outDurationSec: 0.25,
};

export function createDefaultViewportState(
  overrides: Partial<TimelineViewportState> = {},
): TimelineViewportState {
  return {
    playheadSec: 0,
    isPlaying: false,
    shuttleRate: 0,
    pixelsPerSecond: 60,
    scrollLeftPx: 0,
    scrollTopPx: 0,
    viewportWidthPx: 1000,
    viewportHeightPx: 320,
    cursorMode: "select",
    previewAxisEnabled: false,
    previewAxisSec: null,
    magnetEnabled: true,
    snappingEnabled: true,
    linkageEnabled: true,
    previewMagnification: "fit",
    inPointSec: null,
    outPointSec: null,
    selectedClipIds: [],
    selectedTransitionId: null,
    selectedMarkerId: null,
    snapGuides: [],
    activeDragDraft: null,
    ...overrides,
  };
}
