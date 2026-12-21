import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { DEFAULT_SETTINGS } from "../utils/format";
import type {
  AppInfo,
  AudioAppSession,
  AudioDevicesSnapshot,
  CaptureStatus,
  CleanupResult,
  ClipmaidSettings,
  ClipRecord,
  DriveInfo,
  ExportResult,
  ManualRecordingStatus,
  MonitorInfo,
  ScreenshotResult,
  StorageStats,
  TrimExportRequest,
  UpdateClipMetadataRequest,
} from "../types/clipmaid";

const FALLBACK_APP_INFO: AppInfo = {
  name: "Clipmaid",
  version: "0.1.0",
  platform: "browser-preview",
  capture_backend: "Windows Graphics Capture / DXGI + WASAPI",
  ffmpeg_available: false,
  ffprobe_available: false,
  available_encoders: ["Software (x264)"],
};

export function toAssetUrl(path?: string | null): string | undefined {
  if (!path) return undefined;
  if (!isTauri()) return undefined;
  return convertFileSrc(path);
}

export async function minimizeAppWindow(): Promise<void> {
  if (!isTauri()) return;
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeAppWindow(): Promise<boolean> {
  if (!isTauri()) return false;
  const win = getCurrentWindow();
  await win.toggleMaximize();
  return await win.isMaximized();
}

export async function closeAppWindow(): Promise<void> {
  if (!isTauri()) return;
  await getCurrentWindow().close();
}

export async function isAppWindowMaximized(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return await getCurrentWindow().isMaximized();
  } catch {
    return false;
  }
}

export async function fetchAppInfo(): Promise<AppInfo> {
  if (!isTauri()) return FALLBACK_APP_INFO;
  try {
    return await invoke<AppInfo>("get_app_info");
  } catch {
    return FALLBACK_APP_INFO;
  }
}

export async function fetchSettings(): Promise<ClipmaidSettings> {
  if (!isTauri()) return DEFAULT_SETTINGS;
  try {
    return await invoke<ClipmaidSettings>("get_settings");
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function persistSettings(
  settings: ClipmaidSettings,
): Promise<ClipmaidSettings> {
  if (!isTauri()) return settings;
  return await invoke<ClipmaidSettings>("save_settings", {
    newSettings: settings,
  });
}

export async function setHotkeysPaused(paused: boolean): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke<void>("set_hotkeys_paused", { paused });
  } catch {
    // Ignore if backend is unavailable
  }
}

export async function fetchStorageStats(): Promise<StorageStats | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<StorageStats>("get_storage_stats");
  } catch {
    return null;
  }
}

export async function fetchMonitors(
  includePreviews = false,
): Promise<MonitorInfo[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<MonitorInfo[]>("list_monitors", { includePreviews });
  } catch {
    return [];
  }
}

export async function fetchAudioDevices(): Promise<AudioDevicesSnapshot> {
  if (!isTauri()) {
    return { playback_devices: [], capture_devices: [] };
  }
  try {
    return await invoke<AudioDevicesSnapshot>("list_audio_devices");
  } catch {
    return { playback_devices: [], capture_devices: [] };
  }
}

export async function fetchAudioSessions(): Promise<AudioAppSession[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<AudioAppSession[]>("list_audio_sessions");
  } catch {
    return [];
  }
}

export async function fetchDrives(): Promise<DriveInfo[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<DriveInfo[]>("list_drives");
  } catch {
    return [];
  }
}

export async function pickClipsFolder(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<string | null>("pick_clips_folder");
  } catch {
    return null;
  }
}

export async function pickCustomSoundFile(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<string | null>("pick_custom_sound_file");
  } catch {
    return null;
  }
}

export async function fetchClips(): Promise<ClipRecord[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<ClipRecord[]>("list_clips");
  } catch {
    return [];
  }
}

export async function deleteClipFile(filePath: string): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>("delete_clip", { filePath });
}

export async function updateClipMetadata(
  request: UpdateClipMetadataRequest,
): Promise<void> {
  if (!isTauri()) return;
  await invoke("update_clip_metadata", { request });
}

export async function cleanupOldClips(): Promise<CleanupResult> {
  if (!isTauri()) {
    return { deleted_count: 0, freed_bytes: 0 };
  }
  return await invoke<CleanupResult>("cleanup_old_clips");
}

export async function fetchClipWaveform(
  filePath?: string,
  bars = 32,
): Promise<number[]> {
  if (!filePath || !isTauri()) return [];
  try {
    return await invoke<number[]>("get_clip_waveform", { filePath, bars });
  } catch {
    return [];
  }
}

export async function fetchClipTrackWaveforms(
  filePath?: string,
  trackCount = 0,
  bars = 64,
): Promise<number[][]> {
  if (!filePath || !isTauri()) return [];
  try {
    return await invoke<number[][]>("get_clip_track_waveforms", {
      filePath,
      trackCount,
      bars,
    });
  } catch {
    return [];
  }
}

export async function fetchClipFilmstrip(
  filePath?: string,
  frames = 10,
): Promise<string | undefined> {
  if (!filePath || !isTauri()) return undefined;
  try {
    const path = await invoke<string>("get_clip_filmstrip", {
      filePath,
      frames,
    });
    return toAssetUrl(path);
  } catch {
    return undefined;
  }
}

export async function fetchClipAudioPreviewTracks(
  filePath?: string,
  trackCount = 0,
): Promise<(string | undefined)[]> {
  if (!filePath || !isTauri()) return [];
  try {
    const paths = await invoke<(string | null)[]>(
      "get_clip_audio_preview_tracks",
      {
        filePath,
        trackCount,
      },
    );
    return paths.map((p) => toAssetUrl(p));
  } catch {
    return [];
  }
}

export async function captureFrameSnapshot(
  filePath: string,
  timestampSec: number,
): Promise<string> {
  if (!isTauri()) {
    throw new Error(
      "Snapshot-Export ist nur in der installierten Desktop-App verfügbar.",
    );
  }
  return await invoke<string>("capture_frame_snapshot", {
    filePath,
    timestampSec,
  });
}

export async function trimAndExportClip(
  request: TrimExportRequest,
): Promise<ExportResult> {
  if (!isTauri()) {
    throw new Error(
      "FFmpeg-Export ist nur in der installierten Desktop-App verfügbar.",
    );
  }
  return await invoke<ExportResult>("trim_and_export_clip", { request });
}

export async function startReplayBuffer(): Promise<CaptureStatus> {
  if (!isTauri()) {
    throw new Error(
      "Replay-Buffer Aufnahme ist nur in der Windows Desktop-App verfügbar.",
    );
  }
  return await invoke<CaptureStatus>("start_replay_buffer");
}

export async function stopReplayBuffer(): Promise<CaptureStatus> {
  if (!isTauri()) {
    return {
      is_armed: false,
      is_recording: false,
      capture_mode: "idle",
      started_at_epoch_secs: null,
      session_clips_count: 0,
      last_clip_epoch_secs: null,
      active_encoder: "",
      buffer_segments: 0,
      active_game: null,
      active_monitor: null,
    };
  }
  return await invoke<CaptureStatus>("stop_replay_buffer");
}

export async function setDesktopCaptureMode(
  enabled: boolean,
): Promise<CaptureStatus> {
  if (!isTauri()) {
    return {
      is_armed: false,
      is_recording: false,
      capture_mode: "idle",
      started_at_epoch_secs: null,
      session_clips_count: 0,
      last_clip_epoch_secs: null,
      active_encoder: "",
      buffer_segments: 0,
      active_game: null,
      active_monitor: null,
      is_mic_muted: false,
    };
  }
  return await invoke<CaptureStatus>("set_desktop_capture_mode", { enabled });
}

export async function toggleMicMute(): Promise<CaptureStatus> {
  if (!isTauri()) {
    return {
      is_armed: false,
      is_recording: false,
      capture_mode: "idle",
      started_at_epoch_secs: null,
      session_clips_count: 0,
      last_clip_epoch_secs: null,
      active_encoder: "",
      buffer_segments: 0,
      active_game: null,
      active_monitor: null,
      is_mic_muted: false,
    };
  }
  return await invoke<CaptureStatus>("toggle_mic_mute");
}

export type GlobalHotkeyAction = string;

export async function onGlobalHotkey(
  handler: (action: GlobalHotkeyAction) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const unlisten = await listen<string>("clipmaid://hotkey", (event) => {
    if (typeof event.payload === "string" && event.payload.length > 0) {
      handler(event.payload);
    }
  });
  return unlisten;
}

export async function saveReplayClip(
  durationSec?: number,
): Promise<ClipRecord> {
  if (!isTauri()) {
    throw new Error(
      "Replay-Clip speichern ist nur in der Windows Desktop-App verfügbar.",
    );
  }
  return await invoke<ClipRecord>("save_replay_clip", {
    durationSec: durationSec ?? null,
  });
}

export async function fetchCaptureStatus(): Promise<CaptureStatus | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<CaptureStatus>("get_capture_status");
  } catch {
    return null;
  }
}

export async function startManualRecording(): Promise<ManualRecordingStatus> {
  if (!isTauri()) {
    throw new Error(
      "Daueraufnahme ist nur in der Windows Desktop-App verfügbar.",
    );
  }
  return await invoke<ManualRecordingStatus>("start_manual_recording");
}

export async function stopManualRecording(): Promise<ClipRecord> {
  if (!isTauri()) {
    throw new Error(
      "Daueraufnahme ist nur in der Windows Desktop-App verfügbar.",
    );
  }
  return await invoke<ClipRecord>("stop_manual_recording");
}

export async function fetchManualRecordingStatus(): Promise<ManualRecordingStatus | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<ManualRecordingStatus>("get_manual_recording_status");
  } catch {
    return null;
  }
}

export async function take4kScreenshot(): Promise<ScreenshotResult> {
  if (!isTauri()) {
    throw new Error(
      "4K-Screenshots sind nur in der Windows Desktop-App verfügbar.",
    );
  }
  return await invoke<ScreenshotResult>("take_screenshot");
}

export async function testNotificationOverlay(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke<void>("test_notification_overlay");
  } catch {
    // Ignore if unavailable
  }
}

export async function openClipsFolderInExplorer(): Promise<{
  ok: boolean;
  path?: string;
}> {
  if (!isTauri()) return { ok: false };
  try {
    const path = await invoke<string>("open_clips_folder");
    return { ok: true, path };
  } catch {
    return { ok: false };
  }
}

export async function revealFileInExplorer(filePath: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    await invoke<void>("reveal_file", { filePath });
    return true;
  } catch {
    return false;
  }
}
