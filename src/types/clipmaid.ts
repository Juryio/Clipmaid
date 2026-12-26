export type NavTab = "dashboard" | "library" | "editor" | "settings";

export type ClipFilter = "all" | "gaming" | "desktop" | "favorites";

export type ClipCategory = "gaming" | "desktop";

export type AspectRatioMode = "original" | "9:16" | "1:1" | "4:5";

export type TransitionType =
  | "none"
  | "fade"
  | "fadeblack"
  | "wipeleft"
  | "wiperight"
  | "slideleft"
  | "slideright"
  | "circleopen"
  | "dissolve"
  | "zoomin";

export type FilterPresetId =
  | "none"
  | "cinematic"
  | "vivid"
  | "warm"
  | "cool"
  | "bw"
  | "vintage"
  | "crisp";

export interface EditorSegment {
  id: string;
  startSec: number;
  endSec: number;
  transitionOut: TransitionType;
  transitionDurationSec: number;
}

export interface TextOverlay {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  xPct: number;
  yPct: number;
  fontSize: number;
  color: string;
  bgColor: string;
  bgOpacity: number;
  bold: boolean;
}

export interface EditorColorGrade {
  preset: FilterPresetId;
  brightness: number;
  contrast: number;
  saturation: number;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  capture_backend: string;
  ffmpeg_available: boolean;
  ffprobe_available: boolean;
  available_encoders: string[];
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_url: string;
  release_notes: string;
}

export interface AutoClipTriggerOption {
  id: string;
  label: string;
  enabled: boolean;
}

export interface AutoClipGameRule {
  id: string;
  name: string;
  integration: "live_api" | "log_file" | "vision_beta";
  is_beta: boolean;
  enabled: boolean;
  clip_duration_sec: number;
  cooldown_secs: number;
  triggers: AutoClipTriggerOption[];
}

export interface AutoClipConfig {
  enabled: boolean;
  post_event_delay_secs: number;
  default_cooldown_secs: number;
  gsi_port: number;
  voice_hype_enabled: boolean;
  voice_hype_threshold: number;
  voice_hype_duration_sec: number;
  games: AutoClipGameRule[];
}

export interface ClipHotkeyPreset {
  id: string;
  label: string;
  hotkey: string;
  duration_sec: number;
}

export interface ClipmaidSettings {
  clips_folder: string;
  max_storage_gb: number;
  auto_delete_days: number;
  resolution: string;
  fps: number;
  encoder: string;
  auto_clip_enabled: boolean;
  hotkey: string;
  replay_buffer_seconds: number;
  desktop_capture_enabled: boolean;
  selected_monitor_id: string;
  capture_cursor: boolean;
  video_quality: string;
  record_microphone: boolean;
  game_audio_device: string;
  chat_audio_device: string;
  mic_audio_device: string;
  mic_mute_hotkey: string;
  desktop_capture_hotkey: string;
  tracked_audio_apps: string[];
  autostart_with_windows: boolean;
  clip_hotkeys: ClipHotkeyPreset[];
  recording_hotkey: string;
  screenshot_hotkey: string;
  bookmark_hotkey: string;
  ui_theme: string;
  ui_font: string;
  overlay_position: string;
  sound_enabled: boolean;
  custom_clip_sound_path: string;
  ui_radius: string;
  ui_border_style: string;
  ui_density: string;
  auto_clip_config: AutoClipConfig;
}

export interface MonitorInfo {
  id: string;
  name: string;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  is_primary: boolean;
  preview_path: string | null;
}

export interface AudioDeviceInfo {
  id: string;
  name: string;
  kind: string;
  is_default: boolean;
}

export interface AudioDevicesSnapshot {
  playback_devices: AudioDeviceInfo[];
  capture_devices: AudioDeviceInfo[];
}

export interface AudioAppSession {
  pid: number;
  process_name: string;
  display_name: string;
  is_active: boolean;
}

export interface DriveInfo {
  letter: string;
  path: string;
  free_bytes: number;
  total_bytes: number;
}

export interface StorageStats {
  folder: string;
  used_bytes: number;
  max_bytes: number;
  clip_count: number;
  folder_exists: boolean;
  disk_total_bytes: number;
  disk_free_bytes: number;
}

export interface ClipRecord {
  id: string;
  file_name: string;
  file_path: string;
  thumbnail_path: string | null;
  title: string;
  game: string;
  category: string;
  size_bytes: number;
  modified_epoch_secs: number;
  duration_sec: number;
  width: number;
  height: number;
  resolution: string;
  fps: number;
  audio_tracks: number;
  is_favorite: boolean;
  trim_start_sec: number;
  trim_end_sec: number;
  badges: string[];
  description: string;
  aspect_ratio: string;
  game_volume_pct: number;
  chat_volume_pct: number;
  mic_volume_pct: number;
  game_muted: boolean;
  chat_muted: boolean;
  mic_muted: boolean;
  audio_track_roles: string[];
  track_volumes: Record<string, number>;
  track_mutes: Record<string, boolean>;
  bookmarks: number[];
}

export interface UpdateClipMetadataRequest {
  file_path: string;
  title?: string;
  game?: string;
  is_favorite?: boolean;
  trim_start_sec?: number;
  trim_end_sec?: number;
  description?: string;
  aspect_ratio?: AspectRatioMode;
  game_volume_pct?: number;
  chat_volume_pct?: number;
  mic_volume_pct?: number;
  game_muted?: boolean;
  chat_muted?: boolean;
  mic_muted?: boolean;
  track_volumes?: Record<string, number>;
  track_mutes?: Record<string, boolean>;
  bookmarks?: number[];
}

export interface ExportSegmentPayload {
  start_sec: number;
  end_sec: number;
  transition_out: TransitionType;
  transition_duration_sec: number;
}

export interface ExportTextOverlayPayload {
  text: string;
  start_sec: number;
  end_sec: number;
  x_pct: number;
  y_pct: number;
  font_size: number;
  color: string;
  bg_color: string;
  bg_opacity: number;
  bold: boolean;
}

export interface TrimExportRequest {
  file_path: string;
  start_sec: number;
  end_sec: number;
  preset: "lossless" | "high_quality" | "discord_10mb" | "discord_25mb";
  aspect_ratio: AspectRatioMode;
  game_volume_pct: number;
  game_muted: boolean;
  chat_volume_pct: number;
  chat_muted: boolean;
  mic_volume_pct: number;
  mic_muted: boolean;
  track_volumes?: Record<string, number>;
  track_mutes?: Record<string, boolean>;
  segments?: ExportSegmentPayload[];
  text_overlays?: ExportTextOverlayPayload[];
  filter_preset?: FilterPresetId;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  speed?: number;
  fade_in_sec?: number;
  fade_out_sec?: number;
  zoom_pct?: number;
  flip_h?: boolean;
}

export interface ExportResult {
  output_path: string;
  file_name: string;
  size_bytes: number;
  duration_sec: number;
}

export interface CleanupResult {
  deleted_count: number;
  freed_bytes: number;
}

export interface CaptureStatus {
  is_armed: boolean;
  is_recording: boolean;
  capture_mode:
    | "idle"
    | "desktop"
    | "fullscreen_active"
    | "waiting_for_fullscreen"
    | string;
  started_at_epoch_secs: number | null;
  session_clips_count: number;
  last_clip_epoch_secs: number | null;
  active_encoder: string;
  buffer_segments: number;
  active_game: string | null;
  active_monitor: string | null;
  is_mic_muted: boolean;
  active_audio_roles: string[];
}

export interface ManualRecordingStatus {
  is_recording: boolean;
  started_at_epoch_secs: number | null;
  output_path: string | null;
  active_encoder: string;
  active_audio_roles: string[];
}

export interface ScreenshotResult {
  file_path: string;
  file_name: string;
  game: string;
  width: number;
  height: number;
  copied_to_clipboard: boolean;
}

export interface ScreenshotRecord {
  id: string;
  file_name: string;
  file_path: string;
  game: string;
  size_bytes: number;
  modified_epoch_secs: number;
}

export interface ScreenshotItem {
  id: string;
  fileName: string;
  filePath: string;
  game: string;
  sizeBytes: number;
  sizeKb: number;
  createdAtMs: number;
  imageUrl: string | undefined;
}

export interface ClipBadge {
  label: string;
  tone: "default" | "voice" | "auto" | "kill" | "desktop";
}

export interface ClipItem {
  id: string;
  game: string;
  gameColor: string;
  title: string;
  category: ClipCategory;
  durationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  resolution: string;
  fps: number;
  sizeMb: number;
  createdAtMs: number;
  isFavorite: boolean;
  badges: ClipBadge[];
  filePath?: string;
  thumbnailUrl?: string;
  videoUrl?: string;
  audioTracks?: number;
  audioTrackRoles: string[];
  description: string;
  aspectRatio: AspectRatioMode;
  gameVolumePct: number;
  chatVolumePct: number;
  micVolumePct: number;
  gameMuted: boolean;
  chatMuted: boolean;
  micMuted: boolean;
  trackVolumes: Record<string, number>;
  trackMutes: Record<string, boolean>;
  bookmarks?: number[];
}

export interface StreakDay {
  label: string;
  status: "done" | "today" | "missed";
}

export interface ToastMessage {
  id: number;
  text: string;
  tone?: "info" | "success" | "warning";
  actionLabel?: string;
  onAction?: () => void;
}

export type StudioAspectRatio =
  | "original"
  | "16:9"
  | "9:16"
  | "1:1"
  | "4:5"
  | "4:3";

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

export type EasingMode =
  | "linear"
  | "ease-in"
  | "ease-out"
  | "ease-in-out"
  | "step";

export type TextAnimationPreset =
  | "none"
  | "fade"
  | "slide-up"
  | "slide-down"
  | "scale-up";

export interface ImportedMediaInfo {
  file_path: string;
  file_name: string;
  kind: "video" | "audio" | "image";
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  audio_tracks: number;
  audio_track_roles: string[];
}

export interface StudioExportParams {
  startSec: number;
  endSec: number;
  aspectRatio: AspectRatioMode;
  gameVolumePct: number;
  gameMuted: boolean;
  chatVolumePct: number;
  chatMuted: boolean;
  micVolumePct: number;
  micMuted: boolean;
  trackVolumes?: Record<string, number>;
  trackMutes?: Record<string, boolean>;
  segments?: TrimExportRequest["segments"];
  textOverlays?: TrimExportRequest["text_overlays"];
  filterPreset?: TrimExportRequest["filter_preset"];
  brightness?: number;
  contrast?: number;
  saturation?: number;
  speed?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  zoomPct?: number;
  flipH?: boolean;
}

export interface ExportProgressPayload {
  progress_pct: number;
  out_time_sec: number;
}

export interface FilmstripLodTile {
  tile_path: string;
  tile_url?: string;
  interval_sec: number;
  timestamp_sec: number;
  width: number;
  height: number;
}

export interface WaveformLodData {
  bin_path: string;
  stream_index: number;
  sample_rate: number;
  samples_per_peak: number;
  duration_sec: number;
  peaks_base64: string;
}

export interface ExportMediaInput {
  id: string;
  file_path: string;
  kind: "video" | "audio" | "image";
  audio_streams: number;
  audio_track_roles: string[];
}

export interface ExportKeyframePoint {
  time_sec: number;
  value: number;
  easing: EasingMode;
}

export interface ExportKeyframeChannels {
  position_x?: ExportKeyframePoint[];
  position_y?: ExportKeyframePoint[];
  scale_x?: ExportKeyframePoint[];
  scale_y?: ExportKeyframePoint[];
  rotation?: ExportKeyframePoint[];
  opacity?: ExportKeyframePoint[];
  volume_db?: ExportKeyframePoint[];
}

export interface ExportTimelineClip {
  id: string;
  kind: "video" | "audio" | "image" | "freeze" | "text" | "adjustment";
  track_id: string;
  z_index: number;
  input_id?: string;
  raster_png_path?: string;
  start_sec: number;
  duration_sec: number;
  source_in_sec: number;
  source_out_sec: number;
  speed: number;
  keep_pitch: boolean;
  reversed: boolean;
  audio_detached: boolean;
  audio_stream_index?: number;
  transform?: {
    position_x: number;
    position_y: number;
    scale_x: number;
    scale_y: number;
    rotation: number;
    opacity: number;
    flip_h: boolean;
    flip_v: boolean;
    crop: { x: number; y: number; width: number; height: number };
  };
  adjustments?: {
    filter_preset: StudioFilterPresetId;
    filter_intensity: number;
    brightness: number;
    contrast: number;
    saturation: number;
    temperature: number;
    vignette: number;
  };
  audio?: {
    volume_db: number;
    muted: boolean;
    fade_in_sec: number;
    fade_out_sec: number;
    track_volumes_pct: Record<string, number>;
    track_mutes: Record<string, boolean>;
  };
  text_anim?: {
    in_animation: TextAnimationPreset;
    in_duration_sec: number;
    out_animation: TextAnimationPreset;
    out_duration_sec: number;
  };
  keyframes: ExportKeyframeChannels;
}

export interface ExportTimelineTransition {
  track_id: string;
  left_clip_id: string;
  right_clip_id: string;
  transition_type: StudioTransitionType;
  duration_sec: number;
}

export type ExportVideoFormat = "mp4" | "mkv" | "webm" | "mov" | "none";
export type ExportAudioFormat =
  | "aac"
  | "mp3"
  | "opus"
  | "flac"
  | "wav"
  | "m4a"
  | "ogg";

export interface TimelineExportPayload {
  project_name: string;
  output_dir_hint?: string;
  preset: "lossless" | "high_quality" | "discord_10mb" | "discord_25mb";
  video_format?: ExportVideoFormat;
  audio_format?: ExportAudioFormat;
  in_point_sec?: number;
  out_point_sec?: number;
  canvas: {
    width: number;
    height: number;
    fps: number;
    aspect_ratio: StudioAspectRatio;
    background_mode: "black" | "color" | "blur";
    background_color: string;
  };
  inputs: ExportMediaInput[];
  clips: ExportTimelineClip[];
  transitions: ExportTimelineTransition[];
  temp_files_to_cleanup: string[];
}
