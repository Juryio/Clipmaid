export type NavTab = "dashboard" | "library" | "editor" | "settings";

export type ClipFilter = "all" | "gaming" | "desktop" | "favorites";

export type ClipCategory = "gaming" | "desktop";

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
}

export interface StorageStats {
  folder: string;
  used_bytes: number;
  max_bytes: number;
  clip_count: number;
  folder_exists: boolean;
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
}

export interface UpdateClipMetadataRequest {
  file_path: string;
  title?: string;
  game?: string;
  is_favorite?: boolean;
  trim_start_sec?: number;
  trim_end_sec?: number;
}

export interface TrimExportRequest {
  file_path: string;
  start_sec: number;
  end_sec: number;
  preset: "lossless" | "discord_10mb" | "discord_25mb";
  game_volume_pct: number;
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
  is_recording: boolean;
  started_at_epoch_secs: number | null;
  session_clips_count: number;
  last_clip_epoch_secs: number | null;
  active_encoder: string;
  buffer_segments: number;
  active_game: string | null;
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
