export type NavTab = "dashboard" | "library" | "editor" | "settings";

export type ClipFilter = "all" | "gaming" | "desktop" | "favorites";

export type ClipCategory = "gaming" | "desktop";

export type AspectRatioMode = "original" | "9:16";

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  capture_backend: string;
  ffmpeg_available: boolean;
  ffprobe_available: boolean;
  available_encoders: string[];
}

export interface ClipmaidSettings {
  clips_folder: string;
  max_storage_gb: number;
  auto_delete_days: number;
  format: string;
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
}

export interface TrimExportRequest {
  file_path: string;
  start_sec: number;
  end_sec: number;
  preset: "lossless" | "discord_10mb" | "discord_25mb";
  aspect_ratio: AspectRatioMode;
  game_volume_pct: number;
  game_muted: boolean;
  chat_volume_pct: number;
  chat_muted: boolean;
  mic_volume_pct: number;
  mic_muted: boolean;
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
  is_mic_muted?: boolean;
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
  description: string;
  aspectRatio: AspectRatioMode;
  gameVolumePct: number;
  chatVolumePct: number;
  micVolumePct: number;
  gameMuted: boolean;
  chatMuted: boolean;
  micMuted: boolean;
}

export interface StreakDay {
  label: string;
  status: "done" | "today" | "missed";
}

export interface FriendItem {
  id: string;
  initials: string;
  name: string;
  activity: string;
  status: "ingame" | "online" | "offline";
  sessionTimer?: string;
}

export interface ToastMessage {
  id: number;
  text: string;
  tone?: "info" | "success" | "warning";
}
