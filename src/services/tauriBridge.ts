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
  ExportProgressPayload,
  ExportResult,
  FilmstripLodTile,
  ImportedMediaInfo,
  ManualRecordingStatus,
  MonitorInfo,
  ScreenshotRecord,
  ScreenshotResult,
  StorageStats,
  TimelineExportPayload,
  TrimExportRequest,
  UpdateCheckResult,
  UpdateClipMetadataRequest,
  WaveformLodData,
} from "../types/clipmaid";

const FALLBACK_APP_INFO: AppInfo = {
  name: "Clipmaid",
  version: "0.2.0",
  platform: "browser-preview",
  capture_backend: "Windows Graphics Capture / DXGI + WASAPI",
  ffmpeg_available: false,
  ffprobe_available: false,
  available_encoders: ["Software (x264)"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isValidClipRecord(value: unknown): value is ClipRecord {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.file_name === "string" &&
    typeof value.file_path === "string" &&
    typeof value.title === "string" &&
    typeof value.game === "string" &&
    typeof value.category === "string" &&
    typeof value.size_bytes === "number" &&
    Number.isFinite(value.size_bytes) &&
    typeof value.duration_sec === "number" &&
    Number.isFinite(value.duration_sec) &&
    Array.isArray(value.bookmarks)
  );
}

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
  } catch (error) {
    console.error("[tauriBridge] isAppWindowMaximized failed:", error);
    return false;
  }
}

export async function fetchAppInfo(): Promise<AppInfo> {
  if (!isTauri()) return FALLBACK_APP_INFO;
  try {
    return await invoke<AppInfo>("get_app_info");
  } catch (error) {
    console.error("[tauriBridge] fetchAppInfo failed:", error);
    return FALLBACK_APP_INFO;
  }
}

export async function fetchSettings(): Promise<ClipmaidSettings> {
  if (!isTauri()) return DEFAULT_SETTINGS;
  try {
    return await invoke<ClipmaidSettings>("get_settings");
  } catch (error) {
    console.error("[tauriBridge] fetchSettings failed:", error);
    throw error;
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
  } catch (error) {
    console.error("[tauriBridge] setHotkeysPaused failed:", error);
  }
}

export async function fetchStorageStats(): Promise<StorageStats | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<StorageStats>("get_storage_stats");
  } catch (error) {
    console.error("[tauriBridge] fetchStorageStats failed:", error);
    return null;
  }
}

export async function fetchMonitors(
  includePreviews = false,
): Promise<MonitorInfo[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<MonitorInfo[]>("list_monitors", { includePreviews });
  } catch (error) {
    console.error("[tauriBridge] fetchMonitors failed:", error);
    return [];
  }
}

export async function fetchAudioDevices(): Promise<AudioDevicesSnapshot> {
  if (!isTauri()) {
    return { playback_devices: [], capture_devices: [] };
  }
  try {
    return await invoke<AudioDevicesSnapshot>("list_audio_devices");
  } catch (error) {
    console.error("[tauriBridge] fetchAudioDevices failed:", error);
    return { playback_devices: [], capture_devices: [] };
  }
}

export async function fetchAudioSessions(): Promise<AudioAppSession[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<AudioAppSession[]>("list_audio_sessions");
  } catch (error) {
    console.error("[tauriBridge] fetchAudioSessions failed:", error);
    return [];
  }
}

export async function fetchDrives(): Promise<DriveInfo[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<DriveInfo[]>("list_drives");
  } catch (error) {
    console.error("[tauriBridge] fetchDrives failed:", error);
    return [];
  }
}

export async function pickClipsFolder(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<string | null>("pick_clips_folder");
  } catch (error) {
    console.error("[tauriBridge] pickClipsFolder failed:", error);
    return null;
  }
}

export async function pickCustomSoundFile(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<string | null>("pick_custom_sound_file");
  } catch (error) {
    console.error("[tauriBridge] pickCustomSoundFile failed:", error);
    return null;
  }
}

export async function fetchClips(): Promise<ClipRecord[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<ClipRecord[]>("list_clips");
  } catch (error) {
    console.error("[tauriBridge] fetchClips failed:", error);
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
  } catch (error) {
    console.error("[tauriBridge] fetchClipWaveform failed:", error);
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
  } catch (error) {
    console.error("[tauriBridge] fetchClipTrackWaveforms failed:", error);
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
  } catch (error) {
    console.error("[tauriBridge] fetchClipFilmstrip failed:", error);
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
  } catch (error) {
    console.error("[tauriBridge] fetchClipAudioPreviewTracks failed:", error);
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
      is_mic_muted: false,
      active_audio_roles: [],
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
      active_audio_roles: [],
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
      active_audio_roles: [],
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
  } catch (error) {
    console.error("[tauriBridge] fetchCaptureStatus failed:", error);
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
  } catch (error) {
    console.error("[tauriBridge] fetchManualRecordingStatus failed:", error);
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

export async function fetchScreenshots(): Promise<ScreenshotRecord[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<ScreenshotRecord[]>("list_screenshots");
  } catch (error) {
    console.error("[tauriBridge] fetchScreenshots failed:", error);
    return [];
  }
}

export async function deleteScreenshotFile(filePath: string): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>("delete_screenshot", { filePath });
}

export async function testNotificationOverlay(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke<void>("test_notification_overlay");
  } catch (error) {
    console.error("[tauriBridge] testNotificationOverlay failed:", error);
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
  } catch (error) {
    console.error("[tauriBridge] openClipsFolderInExplorer failed:", error);
    return { ok: false };
  }
}

export async function revealFileInExplorer(filePath: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    await invoke<void>("reveal_file", { filePath });
    return true;
  } catch (error) {
    console.error("[tauriBridge] revealFileInExplorer failed:", error);
    return false;
  }
}

export async function copyFileToClipboard(filePath: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return await invoke<boolean>("copy_file_to_clipboard", { filePath });
  } catch (error) {
    console.error("[tauriBridge] copyFileToClipboard failed:", error);
    return false;
  }
}

export async function triggerAddBookmark(): Promise<number | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<number>("add_bookmark");
  } catch (error) {
    console.error("[tauriBridge] triggerAddBookmark failed:", error);
    return null;
  }
}

export async function checkForUpdates(): Promise<UpdateCheckResult | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<UpdateCheckResult>("check_for_updates");
  } catch (error) {
    console.error("[tauriBridge] checkForUpdates failed:", error);
    return null;
  }
}

export async function openReleaseUrl(url: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    await invoke<void>("open_release_url", { url });
    return true;
  } catch (error) {
    console.error("[tauriBridge] openReleaseUrl failed:", error);
    return false;
  }
}

export async function pickMediaFiles(): Promise<ImportedMediaInfo[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<ImportedMediaInfo[]>("pick_media_files");
  } catch (error) {
    console.error("[tauriBridge] pickMediaFiles failed:", error);
    return [];
  }
}

export async function probeMediaAsset(
  filePath: string,
): Promise<ImportedMediaInfo | null> {
  if (!filePath || !isTauri()) return null;
  try {
    return await invoke<ImportedMediaInfo>("probe_media_asset", { filePath });
  } catch (error) {
    console.error("[tauriBridge] probeMediaAsset failed:", error);
    return null;
  }
}

export async function getClipFilmstripLod(
  filePath: string,
  intervalSec: number,
  timestampSec: number,
): Promise<FilmstripLodTile | null> {
  if (!filePath || !isTauri()) return null;
  try {
    const tile = await invoke<FilmstripLodTile>("get_clip_filmstrip_lod", {
      filePath,
      intervalSec,
      timestampSec,
    });
    return {
      ...tile,
      tile_url: toAssetUrl(tile.tile_path),
    };
  } catch (error) {
    console.error("[tauriBridge] getClipFilmstripLod failed:", error);
    return null;
  }
}

export async function getClipWaveformLod(
  filePath: string,
  streamIndex?: number,
  samplesPerPeak?: number,
): Promise<WaveformLodData | null> {
  if (!filePath || !isTauri()) return null;
  try {
    return await invoke<WaveformLodData>("get_clip_waveform_lod", {
      filePath,
      streamIndex: streamIndex ?? null,
      samplesPerPeak: samplesPerPeak ?? null,
    });
  } catch (error) {
    console.error("[tauriBridge] getClipWaveformLod failed:", error);
    return null;
  }
}

export async function generateReversedProxy(
  filePath: string,
  startSec: number,
  endSec: number,
  includeAudio = true,
): Promise<string | null> {
  if (!filePath || !isTauri()) return null;
  return await invoke<string>("generate_reversed_proxy", {
    filePath,
    startSec,
    endSec,
    includeAudio,
  });
}

export async function writeTempOverlayPng(
  fileNameHint: string,
  pngBytes: Uint8Array,
): Promise<string> {
  if (!isTauri()) {
    throw new Error(
      "Overlay-Rasterisierung ist nur in der installierten Desktop-App verfügbar.",
    );
  }
  // Rust `write_temp_overlay_png` expects `png_bytes: Vec<u8>` via JSON object args;
  // `JSON.stringify(Uint8Array)` serializes as `{"0": ...}` and breaks deserialization.
  // Keep `Array.from(pngBytes)` until the backend command accepts base64 or raw body.
  return await invoke<string>("write_temp_overlay_png", {
    fileNameHint,
    pngBytes: Array.from(pngBytes),
  });
}

export async function exportTimelineProject(
  payload: TimelineExportPayload,
): Promise<ExportResult> {
  if (!isTauri()) {
    throw new Error(
      "FFmpeg-Studio-Export ist nur in der installierten Desktop-App verfügbar.",
    );
  }
  return await invoke<ExportResult>("export_timeline_project", { payload });
}

export async function saveEditorProject(
  projectId: string,
  projectJson: string,
): Promise<string | null> {
  if (!isTauri()) return null;
  return await invoke<string>("save_editor_project", {
    projectId,
    projectJson,
  });
}

export async function loadEditorProject(
  projectId: string,
): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<string | null>("load_editor_project", { projectId });
  } catch (error) {
    console.error("[tauriBridge] loadEditorProject failed:", error);
    throw error;
  }
}

export async function installGsiConfig(gameId: string): Promise<string> {
  if (!isTauri()) {
    throw new Error(
      "GSI-Installation ist nur in der Windows Desktop-App verfügbar.",
    );
  }
  return await invoke<string>("install_gsi_config", { gameId });
}

export async function testAutoClip(): Promise<string> {
  if (!isTauri()) {
    return "Test nur in der Desktop-App verfügbar.";
  }
  return await invoke<string>("test_auto_clip");
}

export async function onAutoClipSaved(
  callback: (record: ClipRecord) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  return await listen<unknown>("auto-clip-saved", (event) => {
    if (isValidClipRecord(event.payload)) {
      callback(event.payload);
    } else {
      console.error(
        "[tauriBridge] Received invalid auto-clip-saved payload:",
        event.payload,
      );
    }
  });
}

export async function onExportProgress(
  handler: (payload: ExportProgressPayload) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const unlisten = await listen<ExportProgressPayload>(
    "clipmaid://export-progress",
    (event) => {
      if (event.payload && typeof event.payload.progress_pct === "number") {
        handler(event.payload);
      }
    },
  );
  return unlisten;
}
