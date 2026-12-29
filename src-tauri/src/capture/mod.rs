//! Capture pipeline abstraction, monitor/audio device enumeration,
//! fullscreen foreground application detection, native WASAPI loopback audio,
//! DXGI Desktop Duplication (`ddagrab`) / GDI capture, and rolling MPEG-TS replay buffer.

pub mod hdr_pipe;
pub mod wasapi_loopback;

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

pub use crate::capture::wasapi_loopback::{list_audio_sessions, AudioAppSession};
use crate::capture::wasapi_loopback::WasapiLoopbackPipe;
use crate::ffmpeg;
use crate::settings::ClipmaidSettings;

#[cfg(target_os = "windows")]
pub(super) fn to_wide_null(s: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(target_os = "windows")]
pub(super) fn wake_named_pipe(pipe_path: &str) {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_SHARE_NONE, OPEN_EXISTING,
    };

    let wide = to_wide_null(pipe_path);
    unsafe {
        if let Ok(h) = CreateFileW(
            PCWSTR(wide.as_ptr()),
            FILE_GENERIC_READ.0,
            FILE_SHARE_NONE,
            None,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            HANDLE::default(),
        ) {
            if h != INVALID_HANDLE_VALUE {
                let _ = CloseHandle(h);
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct DriveInfo {
    pub letter: String,
    pub path: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct MonitorInfo {
    pub id: String,
    pub name: String,
    pub index: usize,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
    pub preview_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct AudioDevicesSnapshot {
    pub playback_devices: Vec<AudioDeviceInfo>,
    pub capture_devices: Vec<AudioDeviceInfo>,
}

#[derive(Debug, Clone)]
pub struct FullscreenAppInfo {
    pub title: String,
    pub process_name: String,
    pub monitor_x: i32,
    pub monitor_y: i32,
    pub monitor_width: u32,
    pub monitor_height: u32,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct CaptureStatus {
    pub is_armed: bool,
    pub is_recording: bool,
    pub capture_mode: String,
    pub started_at_epoch_secs: Option<u64>,
    pub session_clips_count: u32,
    pub last_clip_epoch_secs: Option<u64>,
    pub active_encoder: String,
    pub buffer_segments: usize,
    pub active_game: Option<String>,
    pub active_monitor: Option<String>,
    pub is_mic_muted: bool,
    pub active_audio_roles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct ManualRecordingStatus {
    pub is_recording: bool,
    pub started_at_epoch_secs: Option<u64>,
    pub output_path: Option<String>,
    pub active_encoder: String,
    pub active_audio_roles: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotResult {
    pub file_path: String,
    pub file_name: String,
    pub game: String,
    pub width: u32,
    pub height: u32,
    pub copied_to_clipboard: bool,
}

const GAME_MEMORY_GRACE_SECS: u64 = 30;
static LAST_DETECTED_GAME: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();

fn remember_detected_game(name: &str) {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("Desktop") {
        return;
    }
    let store = LAST_DETECTED_GAME.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = store.lock() {
        *guard = Some((trimmed.to_string(), Instant::now()));
    }
}

fn recall_recent_game() -> Option<String> {
    let store = LAST_DETECTED_GAME.get_or_init(|| Mutex::new(None));
    let guard = store.lock().ok()?;
    let (name, at) = guard.as_ref()?;
    if at.elapsed() <= Duration::from_secs(GAME_MEMORY_GRACE_SECS) {
        Some(name.clone())
    } else {
        None
    }
}

fn is_ignored_non_game_process(process_name: &str) -> bool {
    let lower = process_name.trim().to_ascii_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    matches!(
        stem,
        "" | "explorer"
            | "clipmaid"
            | "chrome"
            | "msedge"
            | "firefox"
            | "opera"
            | "brave"
            | "vivaldi"
            | "discord"
            | "spotify"
            | "code"
            | "devenv"
            | "windowsterminal"
            | "powershell"
            | "pwsh"
            | "cmd"
            | "notepad"
            | "notepad++"
            | "taskmgr"
            | "obs64"
            | "steam"
            | "steamwebhelper"
            | "epicgameslauncher"
            | "battlenet"
            | "eadesktop"
            | "ubisoftconnect"
            | "searchhost"
            | "shellexperiencehost"
            | "startmenuexperiencehost"
            | "applicationframehost"
            | "systemsettings"
            | "lockapp"
            | "dwm"
    )
}

fn is_version_token(token: &str) -> bool {
    let trimmed = token.strip_prefix('v').or_else(|| token.strip_prefix('V')).unwrap_or(token);
    if trimmed.is_empty() || !trimmed.contains('.') {
        return false;
    }
    trimmed.chars().all(|c| c.is_ascii_digit() || c == '.')
}

fn split_camel_or_digits(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len() + 8);
    for (i, &c) in chars.iter().enumerate() {
        if i > 0 {
            let prev = chars[i - 1];
            let next = chars.get(i + 1).copied();
            let boundary_upper = c.is_uppercase()
                && (prev.is_lowercase()
                    || (prev.is_uppercase() && next.is_some_and(|n| n.is_lowercase())));
            let boundary_digit = c.is_ascii_digit() && prev.is_alphabetic();
            let boundary_after_digit = c.is_alphabetic() && prev.is_ascii_digit();
            if boundary_upper || boundary_digit || boundary_after_digit {
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            }
        }
        out.push(c);
    }
    out
}

fn is_windows_reserved_device_name(name: &str) -> bool {
    let base = name.split('.').next().unwrap_or(name).trim_end();
    let upper = base.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn round_down_even(val: u32) -> u32 {
    val & !1
}

fn escape_ffmpeg_segment_dir(dir: &Path) -> String {
    dir.to_string_lossy().replace('%', "%%")
}

fn build_segment_pattern(buffer_dir: &Path) -> PathBuf {
    PathBuf::from(escape_ffmpeg_segment_dir(buffer_dir)).join("seg_%03d.ts")
}

fn resolve_non_av1_fallback_codec(
    preferred_codec: &'static str,
    available: &[String],
) -> &'static str {
    let has = |label: &str| available.iter().any(|e| e == label);
    match preferred_codec {
        "av1_amf" => {
            if has("AMD AMF HEVC") {
                "hevc_amf"
            } else if has("AMD AMF") {
                "h264_amf"
            } else {
                "libx264"
            }
        }
        "av1_qsv" => {
            if has("Intel QuickSync HEVC") {
                "hevc_qsv"
            } else if has("Intel QuickSync") {
                "h264_qsv"
            } else {
                "libx264"
            }
        }
        "av1_nvenc" => {
            if has("NVENC HEVC") {
                "hevc_nvenc"
            } else if has("NVENC H.264") {
                "h264_nvenc"
            } else {
                "libx264"
            }
        }
        other if other.starts_with("av1_") => {
            if has("NVENC HEVC") {
                "hevc_nvenc"
            } else if has("NVENC H.264") {
                "h264_nvenc"
            } else if has("AMD AMF HEVC") {
                "hevc_amf"
            } else if has("AMD AMF") {
                "h264_amf"
            } else if has("Intel QuickSync HEVC") {
                "hevc_qsv"
            } else if has("Intel QuickSync") {
                "h264_qsv"
            } else {
                "libx264"
            }
        }
        other => other,
    }
}

/// Cleans a raw window title or executable stem into a safe, human-readable game folder/file name.
pub fn normalize_game_name(raw_title: &str, process_name: &str) -> String {
    let mut candidate = raw_title.trim().to_string();
    if candidate.is_empty() {
        candidate = process_name.trim().to_string();
    }

    // Remove trademark/noise symbols
    candidate = candidate
        .chars()
        .filter(|c| !matches!(c, '™' | '®' | '©'))
        .collect();

    // Strip common trailing edition/mode/API suffixes (UTF-8 char-boundary safe)
    for suffix in [
        " - Multiplayer",
        " - Singleplayer",
        " (64-bit)",
        " (32-bit)",
        " (DX12)",
        " (DX11)",
        " (Vulkan)",
        " - DX12",
        " - DX11",
        " - Vulkan",
    ] {
        if let Some(start) = candidate.len().checked_sub(suffix.len()) {
            if start > 0
                && candidate.is_char_boundary(start)
                && candidate[start..].eq_ignore_ascii_case(suffix)
            {
                candidate.truncate(start);
            }
        }
    }

    // Strip trailing version tokens like " 1.21.4" or " v1.2.3"
    let mut words: Vec<&str> = candidate.split_whitespace().collect();
    while words.len() > 1 && is_version_token(words[words.len() - 1]) {
        words.pop();
    }
    candidate = words.join(" ");

    // Handle dotted acronyms such as "R.E.P.O." -> "REPO"
    let dot_parts: Vec<&str> = candidate.split('.').filter(|s| !s.is_empty()).collect();
    if dot_parts.len() >= 3 && dot_parts.iter().all(|p| p.len() == 1 && p.chars().all(|c| c.is_ascii_alphanumeric())) {
        candidate = dot_parts.concat().to_ascii_uppercase();
    }

    // Handle compact executable-style names like "FarmingSimulator2025Game" or "FarmingSimulator25"
    if !candidate.contains(' ') {
        let trimmed = candidate
            .strip_suffix("Game")
            .or_else(|| candidate.strip_suffix("game"))
            .unwrap_or(&candidate);
        let spaced = split_camel_or_digits(trimmed);
        if spaced.contains(' ') {
            candidate = spaced.replace("2025", "25");
        }
    }

    // Strip Windows-illegal filename characters
    let sanitized: String = candidate
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => ' ',
            c if c.is_control() => ' ',
            _ => c,
        })
        .collect();

    let collapsed = sanitized.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut final_name = collapsed.trim_matches(|c: char| c == ' ' || c == '.').to_string();
    if final_name.chars().count() > 48 {
        final_name = final_name
            .chars()
            .take(48)
            .collect::<String>()
            .trim_end_matches(|c: char| c == ' ' || c == '.')
            .to_string();
    }

    if final_name.is_empty()
        || final_name.eq_ignore_ascii_case("Desktop")
        || final_name.eq_ignore_ascii_case("Desktop Screen")
        || final_name.eq_ignore_ascii_case("Vollbildanwendung")
    {
        return "Desktop".to_string();
    }

    if is_windows_reserved_device_name(&final_name) {
        final_name = format!("_{final_name}")
            .chars()
            .take(48)
            .collect::<String>()
            .trim_end_matches(|c: char| c == ' ' || c == '.')
            .to_string();
    }

    final_name
}

/// Resolves the active game name using live foreground detection (fullscreen & windowed),
/// a 30-second Alt+Tab grace memory, and an optional fallback from the replay buffer state.
/// Returns `(game_name, is_game)`.
pub fn resolve_current_game(fallback_active_game: Option<&str>) -> (String, bool) {
    #[cfg(target_os = "windows")]
    if let Some(app) = detect_foreground_app(true) {
        if !app.title.eq_ignore_ascii_case("Desktop") {
            remember_detected_game(&app.title);
            return (app.title, true);
        }
    }

    if let Some(recent) = recall_recent_game() {
        return (recent, true);
    }

    if let Some(fallback) = fallback_active_game {
        let normalized = normalize_game_name(fallback, "");
        if !normalized.eq_ignore_ascii_case("Desktop") {
            remember_detected_game(&normalized);
            return (normalized, true);
        }
    }

    ("Desktop".to_string(), false)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CaptureRegion {
    output_idx: usize,
    device_name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    label: String,
}

pub struct ReplayBufferManager {
    child: Option<Child>,
    hdr_video_pipe: Option<hdr_pipe::HdrVideoPipe>,
    audio_pipes: Vec<WasapiLoopbackPipe>,
    mic_muted: Arc<AtomicBool>,
    buffer_dir: Option<PathBuf>,
    is_armed: bool,
    desktop_capture_enabled: bool,
    started_at_epoch_secs: Option<u64>,
    session_clips_count: u32,
    last_clip_epoch_secs: Option<u64>,
    active_encoder: String,
    active_game: Option<String>,
    active_region: Option<CaptureRegion>,
    active_audio_roles: Vec<String>,
    last_settings: Option<ClipmaidSettings>,
    fullscreen_lost_since: Option<Instant>,
    segment_seconds: u32,
    session_seq: u64,
}

impl Default for ReplayBufferManager {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for ReplayBufferManager {
    fn drop(&mut self) {
        self.cleanup_process_and_buffer();
    }
}

static CONCAT_MANIFEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct SnapshotDirGuard(PathBuf);

impl Drop for SnapshotDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub struct PreparedClipSave {
    pub manifest_path: PathBuf,
    pub out_path: PathBuf,
    pub epoch: u64,
    pub game_name: String,
    pub is_game: bool,
    pub audio_roles: Vec<String>,
    snapshot_dir: Option<SnapshotDirGuard>,
}

impl ReplayBufferManager {
    pub fn new() -> Self {
        Self {
            child: None,
            hdr_video_pipe: None,
            audio_pipes: Vec::new(),
            mic_muted: Arc::new(AtomicBool::new(false)),
            buffer_dir: None,
            is_armed: false,
            desktop_capture_enabled: false,
            started_at_epoch_secs: None,
            session_clips_count: 0,
            last_clip_epoch_secs: None,
            active_encoder: String::new(),
            active_game: None,
            active_region: None,
            active_audio_roles: Vec::new(),
            last_settings: None,
            fullscreen_lost_since: None,
            segment_seconds: 2,
            session_seq: 0,
        }
    }

    pub fn start(&mut self, settings: &ClipmaidSettings) -> Result<CaptureStatus, String> {
        if !ffmpeg::is_available() {
            return Err(
                "FFmpeg wurde nicht gefunden. Bitte installiere FFmpeg oder lege ffmpeg.exe in binaries/ ab."
                    .to_string(),
            );
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = settings;
            Err("Screen capture replay buffer is only supported on Windows".to_string())
        }

        #[cfg(target_os = "windows")]
        {
            self.is_armed = true;
            self.desktop_capture_enabled = settings.desktop_capture_enabled;
            self.last_settings = Some(settings.clone());
            self.fullscreen_lost_since = None;
            if let Err(err) = self.sync_capture_state() {
                self.is_armed = false;
                self.reset_active_session();
                return Err(err);
            }
            Ok(self.build_status_snapshot())
        }
    }

    pub fn active_audio_roles(&self) -> Vec<String> {
        self.active_audio_roles.clone()
    }

    fn clear_session_fields(&mut self) {
        self.started_at_epoch_secs = None;
        self.active_encoder.clear();
        self.active_game = None;
        self.active_region = None;
        self.active_audio_roles.clear();
        self.fullscreen_lost_since = None;
    }

    fn reset_active_session(&mut self) {
        self.cleanup_process_and_buffer();
        self.clear_session_fields();
    }

    pub fn stop(&mut self) -> CaptureStatus {
        self.is_armed = false;
        self.reset_active_session();
        self.build_status_snapshot()
    }

    pub fn apply_settings(&mut self, settings: &ClipmaidSettings) -> Result<CaptureStatus, String> {
        let max_dur = |s: &ClipmaidSettings| {
            let m = s
                .clip_hotkeys
                .iter()
                .map(|p| p.duration_sec)
                .max()
                .unwrap_or(0);
            s.replay_buffer_seconds.max(m).clamp(15, 600)
        };
        let needs_restart = self.last_settings.as_ref().is_some_and(|prev| {
            prev.selected_monitor_id != settings.selected_monitor_id
                || prev.resolution != settings.resolution
                || prev.fps != settings.fps
                || prev.encoder != settings.encoder
                || prev.capture_cursor != settings.capture_cursor
                || prev.video_quality != settings.video_quality
                || prev.record_microphone != settings.record_microphone
                || prev.game_audio_device != settings.game_audio_device
                || prev.chat_audio_device != settings.chat_audio_device
                || prev.mic_audio_device != settings.mic_audio_device
                || max_dur(prev) != max_dur(settings)
                || prev.desktop_capture_enabled != settings.desktop_capture_enabled
                || prev.tracked_audio_apps != settings.tracked_audio_apps
        });

        self.desktop_capture_enabled = settings.desktop_capture_enabled;
        self.last_settings = Some(settings.clone());

        if self.is_armed && needs_restart {
            self.reset_active_session();
            #[cfg(target_os = "windows")]
            self.sync_capture_state()?;
        }

        Ok(self.build_status_snapshot())
    }

    pub fn toggle_mic_mute(&mut self) -> Result<CaptureStatus, String> {
        let next_muted = !self.mic_muted.load(Ordering::Relaxed);
        self.mic_muted.store(next_muted, Ordering::SeqCst);
        Ok(self.build_status_snapshot())
    }

    pub fn status(&mut self) -> CaptureStatus {
        if self.is_armed {
            #[cfg(target_os = "windows")]
            {
                let _ = self.sync_capture_state();
            }
        }
        self.build_status_snapshot()
    }

    pub fn prepare_clip_save(
        &mut self,
        clips_folder: &Path,
        duration_sec: u32,
        game_name_override: Option<&str>,
    ) -> Result<PreparedClipSave, String> {
        if !self.is_child_alive() {
            if self.is_armed && !self.desktop_capture_enabled {
                return Err(
                    "Warte auf Vollbildanwendung — derzeit wird kein Spiel/Vollbildfenster aufgezeichnet."
                        .to_string(),
                );
            }
            return Err("Replay-Buffer ist nicht aktiv.".to_string());
        }

        let buffer_dir = self
            .buffer_dir
            .as_ref()
            .ok_or_else(|| "Replay-Buffer-Verzeichnis fehlt.".to_string())?
            .clone();

        let needed_segments = ((duration_sec / self.segment_seconds.max(1)).max(1)) as usize;
        let mut all_segments = collect_buffer_segments(&buffer_dir);
        if all_segments.len() > 1 {
            // Skip the newest segment while FFmpeg is still actively writing to it.
            all_segments.pop();
        }
        let selected = select_trailing_segments(&all_segments, needed_segments);

        if selected.is_empty() {
            return Err(
                "Noch keine Buffer-Segmente geschrieben. Bitte 2–3 Sekunden nach Start erneut versuchen."
                    .to_string(),
            );
        }

        let audio_roles = self.active_audio_roles();
        let (game_name, is_game) = match game_name_override {
            Some(name) => (name.to_string(), !name.eq_ignore_ascii_case("Desktop")),
            None => resolve_current_game(self.active_game.as_deref()),
        };

        let safe_game = normalize_game_name(&game_name, "");
        let clips_out_dir = clips_folder.join("Clips").join(&safe_game);
        fs::create_dir_all(&clips_out_dir)
            .map_err(|e| format!("Clipping-Ordner konnte nicht erstellt werden: {e}"))?;

        let epoch = now_epoch_secs();
        let seq = CONCAT_MANIFEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let buffer_root = clips_folder.join(".clipmaid_buffer");
        let snapshot_dir = buffer_root.join(format!("save_{epoch}_{seq}"));
        fs::create_dir_all(&snapshot_dir)
            .map_err(|e| format!("Clip-Snapshot-Ordner konnte nicht erstellt werden: {e}"))?;

        let mut manifest_content = String::new();
        for (idx, seg) in selected.iter().enumerate() {
            let snap_seg = snapshot_dir.join(format!("seg_{idx:04}.ts"));
            if let Err(e) = fs::copy(seg, &snap_seg) {
                let _ = fs::remove_dir_all(&snapshot_dir);
                return Err(format!(
                    "Buffer-Segment konnte nicht gesichert werden: {e}"
                ));
            }
            let escaped = snap_seg
                .to_string_lossy()
                .replace('\\', "/")
                .replace('\'', "'\\''");
            manifest_content.push_str(&format!("file '{escaped}'\n"));
        }

        let manifest_path = snapshot_dir.join(format!("concat_{epoch}_{seq}.txt"));
        if let Err(e) = fs::write(&manifest_path, manifest_content.as_bytes()) {
            let _ = fs::remove_dir_all(&snapshot_dir);
            return Err(format!("Concat-Manifest konnte nicht geschrieben werden: {e}"));
        }

        let out_path = ffmpeg::next_named_media_path(&clips_out_dir, &safe_game, "mp4");

        Ok(PreparedClipSave {
            manifest_path,
            out_path,
            epoch,
            game_name,
            is_game,
            audio_roles,
            snapshot_dir: Some(SnapshotDirGuard(snapshot_dir)),
        })
    }

    pub fn execute_prepared_clip_save(prepared: &PreparedClipSave) -> Result<PathBuf, String> {
        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);
        cmd.args(["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i"])
            .arg(&prepared.manifest_path)
            .args([
                "-map",
                "0:v?",
                "-map",
                "0:a?",
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-ar",
                "48000",
                "-af",
                "aresample=48000:async=1:first_pts=0",
                "-movflags",
                "+faststart",
            ]);
        let output = cmd.arg(&prepared.out_path).stdin(Stdio::null()).output();

        let _ = fs::remove_file(&prepared.manifest_path);
        if let Some(ref snapshot_dir) = prepared.snapshot_dir {
            let _ = fs::remove_dir_all(&snapshot_dir.0);
        }

        let output = output.map_err(|e| format!("FFmpeg concat fehlgeschlagen: {e}"))?;
        if !output.status.success() {
            let err_text = String::from_utf8_lossy(&output.stderr);
            let _ = fs::remove_file(&prepared.out_path);
            return Err(format!(
                "Clip-Speicherung fehlgeschlagen: {}",
                err_text.trim()
            ));
        }

        Ok(prepared.out_path.clone())
    }

    pub fn record_saved_clip(&mut self, epoch: u64) {
        self.session_clips_count = self.session_clips_count.saturating_add(1);
        self.last_clip_epoch_secs = Some(epoch);
    }

    pub fn save_clip(
        &mut self,
        clips_folder: &Path,
        duration_sec: u32,
        game_name: &str,
    ) -> Result<PathBuf, String> {
        let prepared = self.prepare_clip_save(clips_folder, duration_sec, Some(game_name))?;
        let out_path = Self::execute_prepared_clip_save(&prepared)?;
        self.record_saved_clip(prepared.epoch);
        Ok(out_path)
    }

    #[cfg(target_os = "windows")]
    fn sync_capture_state(&mut self) -> Result<(), String> {
        let Some(settings) = self.last_settings.clone() else {
            return Ok(());
        };

        if self.desktop_capture_enabled {
            self.fullscreen_lost_since = None;
            let region = resolve_selected_monitor_region(&settings.selected_monitor_id);
            let alive = self.is_child_alive();
            let region_changed = self.active_region.as_ref() != Some(&region);

            let detected_game = detect_foreground_app(true).map(|a| a.title);
            if let Some(ref g) = detected_game {
                if !g.eq_ignore_ascii_case("Desktop") {
                    remember_detected_game(g);
                }
            }
            let active_label = detected_game.unwrap_or_else(|| "Desktop".to_string());
            if !alive || region_changed {
                self.cleanup_process_and_buffer();
                self.spawn_for_region(&settings, region, Some(active_label))?;
            } else {
                self.active_game = Some(active_label);
            }
            return Ok(());
        }

        // Fullscreen-only mode
        if let Some(app) = detect_foreground_fullscreen() {
            remember_detected_game(&app.title);
            self.fullscreen_lost_since = None;
            let monitors = list_monitors(None);
            let output_idx = monitors
                .iter()
                .position(|m| m.x == app.monitor_x && m.y == app.monitor_y)
                .unwrap_or(0);
            let device_name = monitors
                .get(output_idx)
                .map(|m| m.id.clone())
                .unwrap_or_default();
            let width = round_down_even(app.monitor_width);
            let height = round_down_even(app.monitor_height);
            let region = CaptureRegion {
                output_idx,
                device_name,
                x: app.monitor_x,
                y: app.monitor_y,
                width,
                height,
                label: format!("{} ({}×{})", app.process_name, width, height),
            };
            let alive = self.is_child_alive();
            let region_changed = self.active_region.as_ref() != Some(&region);

            if !alive || region_changed {
                self.cleanup_process_and_buffer();
                self.spawn_for_region(&settings, region, Some(app.title))?;
            } else {
                self.active_game = Some(app.title);
            }
        } else if self.is_child_alive() {
            let lost_at = self.fullscreen_lost_since.get_or_insert_with(Instant::now);
            if lost_at.elapsed() >= Duration::from_secs(5) {
                self.reset_active_session();
            }
        } else {
            self.reset_active_session();
        }

        Ok(())
    }

    #[cfg(target_os = "windows")]
    fn spawn_for_region(
        &mut self,
        settings: &ClipmaidSettings,
        region: CaptureRegion,
        game_title: Option<String>,
    ) -> Result<(), String> {
        let clips_dir = PathBuf::from(&settings.clips_folder);
        fs::create_dir_all(&clips_dir).map_err(|e| {
            format!(
                "Clipping-Ordner '{}' konnte nicht erstellt werden: {e}",
                clips_dir.display()
            )
        })?;

        let buffer_root = clips_dir.join(".clipmaid_buffer");
        fs::create_dir_all(&buffer_root)
            .map_err(|e| format!("Buffer-Ordner konnte nicht erstellt werden: {e}"))?;
        crate::settings::hide_dir_on_windows(&buffer_root);
        cleanup_stale_buffer_root(&buffer_root);

        self.session_seq = self.session_seq.saturating_add(1);
        let session_dir =
            buffer_root.join(format!("session_{}_{}", now_epoch_secs(), self.session_seq));
        fs::create_dir_all(&session_dir)
            .map_err(|e| format!("Session-Buffer-Ordner konnte nicht erstellt werden: {e}"))?;

        let seg_secs = self.segment_seconds.max(1);
        let max_hotkey_secs = settings
            .clip_hotkeys
            .iter()
            .map(|p| p.duration_sec)
            .max()
            .unwrap_or(0);
        let effective_buffer_secs = settings
            .replay_buffer_seconds
            .max(max_hotkey_secs)
            .clamp(15, 600);
        let segment_wrap = (effective_buffer_secs / seg_secs).max(5) + 3;

        let (child, hdr_video_pipe, audio_pipes, codec_used, audio_roles) =
            spawn_windows_replay_process(
                &session_dir,
                settings,
                &region,
                seg_secs,
                segment_wrap,
                Arc::clone(&self.mic_muted),
            )?;
        let _ = fs::write(buffer_root.join("capture.pid"), child.id().to_string());
        self.child = Some(child);
        self.hdr_video_pipe = hdr_video_pipe;
        self.audio_pipes = audio_pipes;
        self.buffer_dir = Some(session_dir);
        self.started_at_epoch_secs = Some(now_epoch_secs());
        self.active_encoder = codec_used;
        self.active_game = game_title;
        self.active_region = Some(region);
        self.active_audio_roles = audio_roles;
        Ok(())
    }

    fn build_status_snapshot(&mut self) -> CaptureStatus {
        let recording = self.is_child_alive();
        if !recording && self.started_at_epoch_secs.is_some() {
            self.clear_session_fields();
        }

        let buffer_segments = self
            .buffer_dir
            .as_ref()
            .map(|dir| collect_buffer_segments(dir).len())
            .unwrap_or(0);

        let capture_mode = if !self.is_armed {
            "idle"
        } else if self.desktop_capture_enabled {
            if recording {
                "desktop"
            } else {
                "idle"
            }
        } else if recording {
            "fullscreen_active"
        } else {
            "waiting_for_fullscreen"
        };

        CaptureStatus {
            is_armed: self.is_armed,
            is_recording: recording,
            capture_mode: capture_mode.to_string(),
            started_at_epoch_secs: self.started_at_epoch_secs,
            session_clips_count: self.session_clips_count,
            last_clip_epoch_secs: self.last_clip_epoch_secs,
            active_encoder: self.active_encoder.clone(),
            buffer_segments,
            active_game: self.active_game.clone(),
            active_monitor: self.active_region.as_ref().map(|r| r.label.clone()),
            is_mic_muted: self.mic_muted.load(Ordering::Relaxed),
            active_audio_roles: self.active_audio_roles.clone(),
        }
    }

    fn is_child_alive(&mut self) -> bool {
        if let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(None) => true,
                _ => {
                    self.child = None;
                    self.cleanup_process_and_buffer();
                    false
                }
            }
        } else {
            false
        }
    }

    fn cleanup_process_and_buffer(&mut self) {
        if let Some(mut child) = self.child.take() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(b"q\n");
                let _ = stdin.flush();
            }

            for _ in 0..10 {
                if let Ok(Some(_)) = child.try_wait() {
                    break;
                }
                thread::sleep(Duration::from_millis(80));
            }

            if let Ok(None) = child.try_wait() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        // Dropping HDR & audio pipes stops helper threads and closes named pipes cleanly.
        self.hdr_video_pipe = None;
        self.audio_pipes.clear();

        if let Some(dir) = self.buffer_dir.take() {
            if let Some(parent) = dir.parent() {
                let _ = fs::remove_file(parent.join("capture.pid"));
            }
            let _ = fs::remove_dir_all(dir);
        }
    }
}

/// Manages continuous manual screen + multi-track audio recording into a standalone MP4 file.
pub struct ManualRecorder {
    child: Option<Child>,
    hdr_video_pipe: Option<hdr_pipe::HdrVideoPipe>,
    audio_pipes: Vec<WasapiLoopbackPipe>,
    mic_muted: Arc<AtomicBool>,
    output_path: Option<PathBuf>,
    log_path: Option<PathBuf>,
    started_at_epoch_secs: Option<u64>,
    active_encoder: String,
    active_audio_roles: Vec<String>,
    active_game: Option<String>,
    is_game: bool,
}

impl Default for ManualRecorder {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for ManualRecorder {
    fn drop(&mut self) {
        self.force_cleanup();
    }
}

impl ManualRecorder {
    pub fn new() -> Self {
        Self {
            child: None,
            hdr_video_pipe: None,
            audio_pipes: Vec::new(),
            mic_muted: Arc::new(AtomicBool::new(false)),
            output_path: None,
            log_path: None,
            started_at_epoch_secs: None,
            active_encoder: String::new(),
            active_audio_roles: Vec::new(),
            active_game: None,
            is_game: false,
        }
    }

    pub fn set_mic_muted(&self, muted: bool) {
        self.mic_muted.store(muted, Ordering::SeqCst);
    }

    fn is_child_alive(&mut self) -> bool {
        if let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(None) => true,
                _ => {
                    self.child = None;
                    self.hdr_video_pipe = None;
                    self.audio_pipes.clear();
                    if let Some(log) = self.log_path.take() {
                        let _ = fs::remove_file(log);
                    }
                    false
                }
            }
        } else {
            false
        }
    }

    fn clear_state(&mut self) {
        self.hdr_video_pipe = None;
        self.audio_pipes.clear();
        self.output_path = None;
        if let Some(log) = self.log_path.take() {
            let _ = fs::remove_file(log);
        }
        self.started_at_epoch_secs = None;
        self.active_encoder.clear();
        self.active_audio_roles.clear();
        self.active_game = None;
        self.is_game = false;
    }

    fn force_cleanup(&mut self) {
        if let Some(mut child) = self.child.take() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(b"q\n");
                let _ = stdin.flush();
            }
            for _ in 0..20 {
                if let Ok(Some(_)) = child.try_wait() {
                    break;
                }
                thread::sleep(Duration::from_millis(80));
            }
            if let Ok(None) = child.try_wait() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        self.clear_state();
    }

    pub fn status(&mut self) -> ManualRecordingStatus {
        let recording = self.is_child_alive();
        if !recording && self.started_at_epoch_secs.is_some() {
            self.clear_state();
        }
        ManualRecordingStatus {
            is_recording: recording,
            started_at_epoch_secs: self.started_at_epoch_secs,
            output_path: self
                .output_path
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            active_encoder: self.active_encoder.clone(),
            active_audio_roles: self.active_audio_roles.clone(),
        }
    }

    pub fn start(&mut self, settings: &ClipmaidSettings) -> Result<ManualRecordingStatus, String> {
        if !ffmpeg::is_available() {
            return Err("FFmpeg wurde nicht gefunden.".to_string());
        }
        if self.is_child_alive() {
            return Ok(self.status());
        }
        self.force_cleanup();

        #[cfg(not(target_os = "windows"))]
        {
            let _ = settings;
            Err("Manuelle Aufnahme wird nur unter Windows unterstützt.".to_string())
        }

        #[cfg(target_os = "windows")]
        {
            let (game_name, is_game) = resolve_current_game(None);
            let clips_dir = PathBuf::from(&settings.clips_folder);
            let recordings_dir = clips_dir.join("Aufnahmen").join(&game_name);
            fs::create_dir_all(&recordings_dir)
                .map_err(|e| format!("Aufnahme-Ordner konnte nicht erstellt werden: {e}"))?;

            let epoch = now_epoch_secs();
            let out_path = ffmpeg::next_named_media_path(&recordings_dir, &game_name, "mp4");

            let buffer_root = clips_dir.join(".clipmaid_buffer");
            let _ = fs::create_dir_all(&buffer_root);
            crate::settings::hide_dir_on_windows(&buffer_root);
            let log_path = buffer_root.join(format!("ffmpeg_manual_{epoch}.log"));

            let region = resolve_selected_monitor_region(&settings.selected_monitor_id);
            let fps = settings.fps.clamp(15, 120);
            let gop = fps * 2;
            let extra_args = ["-movflags", "+faststart"];

            let spawn_result = spawn_windows_capture_ffmpeg(
                settings,
                &region,
                true,
                gop,
                &log_path,
                &extra_args,
                &out_path,
                Arc::clone(&self.mic_muted),
            );
            let (child, hdr_pipe, pipes, codec_used, roles) = match spawn_result {
                Ok(res) => res,
                Err(err) => {
                    let _ = fs::remove_file(&log_path);
                    return Err(err);
                }
            };

            self.child = Some(child);
            self.hdr_video_pipe = hdr_pipe;
            self.audio_pipes = pipes;
            self.output_path = Some(out_path);
            self.log_path = Some(log_path);
            self.started_at_epoch_secs = Some(epoch);
            self.active_encoder = codec_used;
            self.active_audio_roles = roles;
            self.active_game = Some(game_name);
            self.is_game = is_game;
            Ok(self.status())
        }
    }

    pub fn stop(&mut self) -> Result<(PathBuf, Vec<String>, String, bool), String> {
        let Some(mut child) = self.child.take() else {
            self.clear_state();
            return Err("Es läuft aktuell keine manuelle Aufnahme.".to_string());
        };

        let out_path = self.output_path.take();
        let log_path = self.log_path.take();
        let roles = std::mem::take(&mut self.active_audio_roles);
        let game_name = self
            .active_game
            .take()
            .unwrap_or_else(|| "Desktop".to_string());
        let is_game = self.is_game;
        self.is_game = false;
        self.started_at_epoch_secs = None;
        self.active_encoder.clear();

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(b"q\n");
            let _ = stdin.flush();
        }

        // Wait up to 1.5s for graceful exit on `q\n`; if FFmpeg is blocked on an input pipe,
        // drop the pipes to signal EOF so FFmpeg can flush and finalize the MP4 moov atom.
        let mut exited = false;
        for _ in 0..15 {
            if let Ok(Some(_)) = child.try_wait() {
                exited = true;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }

        if !exited {
            self.hdr_video_pipe = None;
            self.audio_pipes.clear();
            for _ in 0..35 {
                if let Ok(Some(_)) = child.try_wait() {
                    exited = true;
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
        }

        if !exited {
            let _ = child.kill();
            let _ = child.wait();
        }

        self.hdr_video_pipe = None;
        self.audio_pipes.clear();
        if let Some(log) = log_path {
            let _ = fs::remove_file(log);
        }

        let path = out_path
            .filter(|p| p.is_file())
            .ok_or_else(|| "Die Aufnahmedatei konnte nicht gespeichert werden.".to_string())?;
        Ok((path, roles, game_name, is_game))
    }
}

#[cfg(target_os = "windows")]
fn resolve_selected_monitor_region(selected_monitor_id: &str) -> CaptureRegion {
    let monitors = list_monitors(None);
    let chosen = monitors
        .iter()
        .enumerate()
        .find(|(_, m)| !selected_monitor_id.is_empty() && m.id == selected_monitor_id)
        .or_else(|| monitors.iter().enumerate().find(|(_, m)| m.is_primary))
        .or_else(|| monitors.iter().enumerate().next());

    if let Some((idx, m)) = chosen {
        let width = round_down_even(m.width);
        let height = round_down_even(m.height);
        CaptureRegion {
            output_idx: idx,
            device_name: m.id.clone(),
            x: m.x,
            y: m.y,
            width,
            height,
            label: format!("{} · {}×{}", m.name, width, height),
        }
    } else {
        CaptureRegion {
            output_idx: 0,
            device_name: String::new(),
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            label: "Primärer Monitor".to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct MonitorHdrInfo {
    pub is_hdr: bool,
    pub sdr_white_scale: f64,
}

/// Queries Windows HDR (Advanced Color) status and exact `SDRWhiteLevel` scale (`SDRWhiteLevel / 1000.0`).
pub fn query_monitor_hdr_info(device_name: &str) -> MonitorHdrInfo {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Devices::Display::{
            DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
            DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,
            DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,
            DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_HEADER,
            DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO, DISPLAYCONFIG_MODE_INFO,
            DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SDR_WHITE_LEVEL,
            DISPLAYCONFIG_SOURCE_DEVICE_NAME, QDC_ONLY_ACTIVE_PATHS,
        };

        let target = device_name
            .trim()
            .trim_start_matches("\\\\.\\")
            .to_ascii_lowercase();

        unsafe {
            let mut path_count = 0u32;
            let mut mode_count = 0u32;
            if GetDisplayConfigBufferSizes(
                QDC_ONLY_ACTIVE_PATHS,
                &mut path_count,
                &mut mode_count,
            )
            .is_err()
                || path_count == 0
            {
                return MonitorHdrInfo {
                    is_hdr: false,
                    sdr_white_scale: 1.0,
                };
            }

            let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
            let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
            if QueryDisplayConfig(
                QDC_ONLY_ACTIVE_PATHS,
                &mut path_count,
                paths.as_mut_ptr(),
                &mut mode_count,
                modes.as_mut_ptr(),
                None,
            )
            .is_err()
            {
                return MonitorHdrInfo {
                    is_hdr: false,
                    sdr_white_scale: 1.0,
                };
            }
            paths.truncate(path_count as usize);

            for path in &paths {
                let mut source_name = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
                    header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                        r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                        size: std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
                        adapterId: path.sourceInfo.adapterId,
                        id: path.sourceInfo.id,
                    },
                    ..Default::default()
                };
                if DisplayConfigGetDeviceInfo(&mut source_name.header) != 0 {
                    continue;
                }

                let gdi_name = String::from_utf16_lossy(&source_name.viewGdiDeviceName)
                    .trim_end_matches('\0')
                    .trim_start_matches("\\\\.\\")
                    .to_ascii_lowercase();

                if !target.is_empty() && gdi_name != target {
                    continue;
                }

                let mut color_info = DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO {
                    header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                        r#type: DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,
                        size: std::mem::size_of::<DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO>() as u32,
                        adapterId: path.targetInfo.adapterId,
                        id: path.targetInfo.id,
                    },
                    ..Default::default()
                };
                let is_hdr = DisplayConfigGetDeviceInfo(&mut color_info.header) == 0
                    && (color_info.Anonymous.value & 0x2) != 0;

                let mut sdr_info = DISPLAYCONFIG_SDR_WHITE_LEVEL {
                    header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                        r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,
                        size: std::mem::size_of::<DISPLAYCONFIG_SDR_WHITE_LEVEL>() as u32,
                        adapterId: path.targetInfo.adapterId,
                        id: path.targetInfo.id,
                    },
                    ..Default::default()
                };
                let sdr_white_scale = if is_hdr
                    && DisplayConfigGetDeviceInfo(&mut sdr_info.header) == 0
                    && sdr_info.SDRWhiteLevel > 0
                {
                    (sdr_info.SDRWhiteLevel as f64 / 1000.0).clamp(0.5, 12.5)
                } else {
                    1.0
                };

                return MonitorHdrInfo {
                    is_hdr,
                    sdr_white_scale,
                };
            }
        }
        MonitorHdrInfo {
            is_hdr: false,
            sdr_white_scale: 1.0,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = device_name;
        MonitorHdrInfo {
            is_hdr: false,
            sdr_white_scale: 1.0,
        }
    }
}

#[cfg(target_os = "windows")]
fn quality_bitrate_arg(quality: &str) -> &'static str {
    match quality.to_ascii_lowercase().as_str() {
        "niedrig" => "6M",
        "mittel" => "12M",
        "ultra" => "30M",
        _ => "20M",
    }
}

#[cfg(target_os = "windows")]
#[allow(clippy::too_many_arguments)]
fn spawn_windows_replay_process(
    buffer_dir: &Path,
    settings: &ClipmaidSettings,
    region: &CaptureRegion,
    segment_seconds: u32,
    segment_wrap: u32,
    mic_muted: Arc<AtomicBool>,
) -> Result<
    (
        Child,
        Option<hdr_pipe::HdrVideoPipe>,
        Vec<WasapiLoopbackPipe>,
        String,
        Vec<String>,
    ),
    String,
> {
    let gop = settings.fps.clamp(15, 120) * segment_seconds;
    let segment_pattern = build_segment_pattern(buffer_dir);
    let log_path = buffer_dir.join("ffmpeg_capture.log");
    let keyframe_expr = format!("expr:gte(t,n_forced*{segment_seconds})");
    let seg_time_str = segment_seconds.to_string();
    let seg_wrap_str = segment_wrap.to_string();
    let extra_args = [
        "-force_key_frames",
        keyframe_expr.as_str(),
        "-f",
        "segment",
        "-segment_time",
        seg_time_str.as_str(),
        "-segment_wrap",
        seg_wrap_str.as_str(),
        "-reset_timestamps",
        "1",
        "-segment_format",
        "mpegts",
    ];
    spawn_windows_capture_ffmpeg(
        settings,
        region,
        false,
        gop,
        &log_path,
        &extra_args,
        &segment_pattern,
        mic_muted,
    )
}

#[cfg(target_os = "windows")]
#[allow(clippy::too_many_arguments)]
fn spawn_windows_capture_ffmpeg(
    settings: &ClipmaidSettings,
    region: &CaptureRegion,
    allow_av1: bool,
    gop: u32,
    log_path: &Path,
    extra_output_args: &[&str],
    output_target: &Path,
    mic_muted: Arc<AtomicBool>,
) -> Result<
    (
        Child,
        Option<hdr_pipe::HdrVideoPipe>,
        Vec<WasapiLoopbackPipe>,
        String,
        Vec<String>,
    ),
    String,
> {
    let available = ffmpeg::detect_hardware_encoders();
    let preferred_codec = ffmpeg::map_encoder_label_to_codec(&settings.encoder, &available);
    let target_codec = if !allow_av1 && preferred_codec.starts_with("av1_") {
        resolve_non_av1_fallback_codec(preferred_codec, &available)
    } else {
        preferred_codec
    };

    let region_width = round_down_even(region.width);
    let region_height = round_down_even(region.height);
    let fps = settings.fps.clamp(15, 120);
    let draw_mouse = if settings.capture_cursor { "1" } else { "0" };
    let bitrate = quality_bitrate_arg(&settings.video_quality);
    let target_height = ffmpeg::parse_target_height(&settings.resolution)
        .map(round_down_even)
        .filter(|&h| h >= 2 && (region_height == 0 || h < region_height));

    let start_audio_pipes = |include_mic: bool| -> (Vec<WasapiLoopbackPipe>, Vec<String>) {
        let mut pipes = Vec::new();
        let mut roles = Vec::new();

        // Start per-application isolated WASAPI Process Loopback tracks first so we can exclude
        // the tracked process tree from the system ("game") loopback and prevent double audio.
        let mut tracked_pipes = Vec::new();
        let mut tracked_roles = Vec::new();
        let mut tracked_pids = Vec::new();
        if !settings.tracked_audio_apps.is_empty() {
            let active_sessions = list_audio_sessions();
            for wanted in &settings.tracked_audio_apps {
                if tracked_pipes.len() >= 5 {
                    break;
                }
                let wanted_lower = wanted.trim().to_ascii_lowercase();
                if wanted_lower.is_empty() {
                    continue;
                }
                if let Some(session) = active_sessions.iter().find(|s| {
                    s.process_name.eq_ignore_ascii_case(&wanted_lower)
                        || s.display_name.eq_ignore_ascii_case(&wanted_lower)
                }) {
                    if tracked_roles
                        .iter()
                        .any(|r: &String| r.eq_ignore_ascii_case(&session.display_name))
                        || matches!(
                            session.display_name.to_ascii_lowercase().as_str(),
                            "game" | "chat" | "mic"
                        )
                    {
                        continue;
                    }
                    match WasapiLoopbackPipe::start_process_loopback(session.pid) {
                        Ok(pipe) => {
                            tracked_pipes.push(pipe);
                            tracked_roles.push(session.display_name.clone());
                            tracked_pids.push(session.pid);
                        }
                        Err(err) => eprintln!(
                            "Clipmaid per-app WASAPI loopback failed for {}: {err}",
                            session.display_name
                        ),
                    }
                }
            }
        }

        let game_dev = settings.game_audio_device.trim();
        let mut game_endpoint_id = None;
        if !game_dev.eq_ignore_ascii_case("none") {
            game_endpoint_id = WasapiLoopbackPipe::resolve_endpoint_id(false, false, game_dev);
            let use_default_dev = game_dev.is_empty() || game_dev.eq_ignore_ascii_case("default");
            let game_pipe = if use_default_dev && !tracked_pids.is_empty() {
                // shortcut: Windows WASAPI PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE supports one TargetProcessId; upgrade if multi-app exclusion is needed
                WasapiLoopbackPipe::start_process_loopback_exclude(tracked_pids[0])
                    .or_else(|err| {
                        eprintln!(
                            "Clipmaid WASAPI exclude-process loopback failed for pid {}: {err}; falling back to full system loopback",
                            tracked_pids[0]
                        );
                        WasapiLoopbackPipe::start_loopback(game_dev, false)
                    })
            } else {
                WasapiLoopbackPipe::start_loopback(game_dev, false)
            };
            match game_pipe {
                Ok(pipe) => {
                    pipes.push(pipe);
                    roles.push("game".to_string());
                }
                Err(err) => eprintln!("Clipmaid WASAPI game loopback failed: {err}"),
            }
        }

        let chat_dev = settings.chat_audio_device.trim();
        if !chat_dev.eq_ignore_ascii_case("none") {
            let chat_endpoint_id = WasapiLoopbackPipe::resolve_endpoint_id(false, true, chat_dev);
            let is_distinct = chat_endpoint_id
                .as_ref()
                .is_some_and(|cid| game_endpoint_id.as_ref() != Some(cid));
            if is_distinct {
                match WasapiLoopbackPipe::start_loopback(chat_dev, true) {
                    Ok(pipe) => {
                        pipes.push(pipe);
                        roles.push("chat".to_string());
                    }
                    Err(err) => eprintln!("Clipmaid WASAPI chat loopback failed: {err}"),
                }
            }
        }

        let mic_dev = settings.mic_audio_device.trim();
        if include_mic && settings.record_microphone && !mic_dev.eq_ignore_ascii_case("none") {
            match WasapiLoopbackPipe::start_microphone(mic_dev, Arc::clone(&mic_muted)) {
                Ok(pipe) => {
                    pipes.push(pipe);
                    roles.push("mic".to_string());
                }
                Err(err) => eprintln!("Clipmaid WASAPI microphone capture failed: {err}"),
            }
        }

        for (pipe, role) in tracked_pipes.into_iter().zip(tracked_roles.into_iter()) {
            if pipes.len() >= 8 {
                break;
            }
            pipes.push(pipe);
            roles.push(role);
        }

        (pipes, roles)
    };

    let hdr_info = query_monitor_hdr_info(&region.device_name);
    let can_use_hdr_pipe =
        hdr_info.is_hdr && region_width > 0 && region_height > 0 && ffmpeg::supports_ddagrab();

    let build_and_spawn = |codec: &str,
                           use_ddagrab: bool,
                           use_hdr_pipe: bool,
                           include_audio: bool,
                           include_mic: bool|
     -> Result<
        (
            Child,
            Option<hdr_pipe::HdrVideoPipe>,
            Vec<WasapiLoopbackPipe>,
            Vec<String>,
        ),
        String,
    > {
        let hdr_video = if use_hdr_pipe {
            Some(hdr_pipe::HdrVideoPipe::start(
                region.output_idx,
                region_width,
                region_height,
                fps,
                settings.capture_cursor,
                hdr_info.sdr_white_scale,
            )?)
        } else {
            None
        };

        let (pipes, roles) = if include_audio {
            start_audio_pipes(include_mic)
        } else {
            (Vec::new(), Vec::new())
        };

        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);
        cmd.args(["-v", "error"]);

        let mut next_input_idx: usize = 0;
        let mut audio_input_indices: Vec<usize> = Vec::new();

        let scale_expr = if let Some(h) = target_height {
            format!("scale=-2:{h}:out_color_matrix=bt709:out_range=tv,format=yuv420p")
        } else {
            "scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709:out_range=tv,format=yuv420p"
                .to_string()
        };

        let hdr_pipe_path = hdr_video.as_ref().map(|hp| hp.pipe_path.as_str());
        let audio_specs: Vec<(&str, u32, u16, &str)> = pipes
            .iter()
            .map(|p| (p.ffmpeg_format, p.sample_rate, p.channels, p.pipe_path.as_str()))
            .collect();
        let pipe_input_args =
            build_raw_pipe_input_args(hdr_pipe_path, region_width, region_height, fps, &audio_specs);

        if hdr_video.is_some() {
            let hdr_arg_count = 12usize;
            cmd.args(&pipe_input_args[..hdr_arg_count]);
            next_input_idx += 1;
            for chunk in pipe_input_args[hdr_arg_count..].chunks(8) {
                cmd.args(chunk);
                audio_input_indices.push(next_input_idx);
                next_input_idx += 1;
            }
        } else if use_ddagrab {
            let filter = ffmpeg::build_ddagrab_capture_filter(
                region.output_idx,
                fps,
                settings.capture_cursor,
                target_height,
                false,
                ffmpeg::HdrTonemapFilter::None,
            );
            cmd.args(["-filter_complex", &filter]);
            for chunk in pipe_input_args.chunks(8) {
                cmd.args(chunk);
                audio_input_indices.push(next_input_idx);
                next_input_idx += 1;
            }
        } else {
            cmd.args([
                "-f",
                "gdigrab",
                "-framerate",
                &fps.to_string(),
                "-draw_mouse",
                draw_mouse,
            ]);
            if region_width > 0 && region_height > 0 {
                cmd.args([
                    "-offset_x",
                    &region.x.to_string(),
                    "-offset_y",
                    &region.y.to_string(),
                    "-video_size",
                    &format!("{}x{}", region_width, region_height),
                ]);
            }
            cmd.args(["-i", "desktop"]);
            next_input_idx += 1;
            for chunk in pipe_input_args.chunks(8) {
                cmd.args(chunk);
                audio_input_indices.push(next_input_idx);
                next_input_idx += 1;
            }
        }

        if use_ddagrab && hdr_video.is_none() {
            cmd.args(["-map", "[vout]"]);
        } else {
            cmd.args(["-map", "0:v", "-vf", &scale_expr]);
        }

        for a_idx in &audio_input_indices {
            cmd.args(["-map", &format!("{a_idx}:a")]);
        }

        cmd.args([
            "-c:v",
            codec,
            "-b:v",
            bitrate,
            "-g",
            &gop.to_string(),
            "-keyint_min",
            &gop.to_string(),
            "-fps_mode",
            "cfr",
            "-r",
            &fps.to_string(),
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
        ]);

        if codec == "libx264" {
            cmd.args([
                "-preset",
                "ultrafast",
                "-tune",
                "zerolatency",
                "-pix_fmt",
                "yuv420p",
            ]);
        } else {
            cmd.args(["-pix_fmt", "yuv420p"]);
        }

        if !audio_input_indices.is_empty() {
            cmd.args(["-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"]);
        }

        if !extra_output_args.is_empty() {
            cmd.args(extra_output_args);
        }
        cmd.arg(output_target);

        let stderr_stdio = fs::File::create(log_path)
            .map(Stdio::from)
            .unwrap_or_else(|_| Stdio::null());

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(stderr_stdio);

        let child = cmd
            .spawn()
            .map_err(|e| format!("Aufnahme-Prozess konnte nicht gestartet werden: {e}"))?;
        Ok((child, hdr_video, pipes, roles))
    };

    let prefer_ddagrab = ffmpeg::supports_ddagrab();
    let want_mic = settings.record_microphone;
    let mut attempts: Vec<(&str, bool, bool, bool, bool)> = Vec::new();
    // 1. Audio-enabled attempts first (1:1 HDR LUT pipe if active -> SDR ddagrab -> gdigrab -> libx264)
    if prefer_ddagrab {
        if can_use_hdr_pipe {
            attempts.push((target_codec, false, true, true, want_mic));
            if want_mic {
                attempts.push((target_codec, false, true, true, false));
            }
        }
        attempts.push((target_codec, true, false, true, want_mic));
        if want_mic {
            attempts.push((target_codec, true, false, true, false));
        }
    }
    attempts.push((target_codec, false, false, true, want_mic));
    if want_mic {
        attempts.push((target_codec, false, false, true, false));
    }
    if target_codec != "libx264" {
        if prefer_ddagrab {
            if can_use_hdr_pipe {
                attempts.push(("libx264", false, true, true, want_mic));
            }
            attempts.push(("libx264", true, false, true, want_mic));
        }
        attempts.push(("libx264", false, false, true, want_mic));
        if want_mic {
            attempts.push(("libx264", false, false, true, false));
        }
    }
    // 2. Last-resort video-only fallbacks
    attempts.push((target_codec, false, false, false, false));
    if target_codec != "libx264" {
        attempts.push(("libx264", false, false, false, false));
    }

    for (codec, use_dda, use_hdr_p, use_audio, use_mic) in attempts {
        match build_and_spawn(codec, use_dda, use_hdr_p, use_audio, use_mic) {
            Ok((mut child, hdr_video, pipes, roles)) => {
                let mut exited_early = false;
                for _ in 0..9 {
                    thread::sleep(Duration::from_millis(50));
                    if matches!(child.try_wait(), Ok(Some(_))) {
                        exited_early = true;
                        break;
                    }
                }
                if !exited_early {
                    let label = if codec == "libx264" {
                        "Software (x264)".to_string()
                    } else {
                        codec.to_string()
                    };
                    return Ok((child, hdr_video, pipes, label, roles));
                }
                if let Ok(err_log) = fs::read_to_string(log_path) {
                    let trimmed = err_log.trim();
                    if !trimmed.is_empty() {
                        eprintln!(
                            "Clipmaid FFmpeg capture attempt ({codec}, ddagrab={use_dda}, hdr_pipe={use_hdr_p}, audio={use_audio}, mic={use_mic}) exited: {trimmed}"
                        );
                    }
                }
                // Process exited immediately; drop HDR & audio pipes and try next fallback.
                drop(hdr_video);
                drop(pipes);
            }
            Err(err) => {
                eprintln!(
                    "Clipmaid FFmpeg capture attempt ({codec}, ddagrab={use_dda}, hdr_pipe={use_hdr_p}, audio={use_audio}, mic={use_mic}) failed to spawn: {err}"
                );
            }
        }
    }

    Err("FFmpeg Desktop-Aufnahme konnte nicht initialisiert werden.".to_string())
}

#[cfg(target_os = "windows")]
fn terminate_stale_ffmpeg_pid(pid: u32) {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };

    if pid == 0 || pid == std::process::id() {
        return;
    }

    unsafe {
        let Ok(handle) = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE,
            false,
            pid,
        ) else {
            return;
        };

        let mut path_buf = [0u16; 512];
        let mut size = path_buf.len() as u32;
        if QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(path_buf.as_mut_ptr()),
            &mut size,
        )
        .is_ok()
        {
            let exe_path = String::from_utf16_lossy(&path_buf[..size as usize]);
            let is_ffmpeg = Path::new(&exe_path)
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case("ffmpeg.exe"));
            if is_ffmpeg {
                let _ = TerminateProcess(handle, 1);
            }
        }

        let _ = CloseHandle(handle);
    }
}

#[cfg(target_os = "windows")]
fn cleanup_stale_buffer_root(buffer_root: &Path) {
    let pid_file = buffer_root.join("capture.pid");
    if let Ok(raw) = fs::read_to_string(&pid_file) {
        if let Ok(pid) = raw.trim().parse::<u32>() {
            terminate_stale_ffmpeg_pid(pid);
            thread::sleep(Duration::from_millis(120));
        }
        let _ = fs::remove_file(&pid_file);
    }

    if let Ok(entries) = fs::read_dir(buffer_root) {
        let now = SystemTime::now();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with("session_") {
                        let _ = fs::remove_dir_all(&path);
                    } else if name.starts_with("save_") {
                        // Clean up orphaned snapshot dirs older than 10 minutes without
                        // disturbing any in-flight clip save.
                        let is_stale = entry
                            .metadata()
                            .ok()
                            .and_then(|m| m.modified().ok())
                            .and_then(|t| now.duration_since(t).ok())
                            .is_some_and(|age| age > Duration::from_secs(600));
                        if is_stale {
                            let _ = fs::remove_dir_all(&path);
                        }
                    }
                }
            } else if path.extension().and_then(|e| e.to_str()) == Some("ts") {
                let _ = fs::remove_file(&path);
            } else if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("ffmpeg_manual_") && name.ends_with(".log") {
                    let is_stale = entry
                        .metadata()
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| now.duration_since(t).ok())
                        .is_some_and(|age| age > Duration::from_secs(6 * 3600));
                    if is_stale {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
    }
}

pub fn collect_buffer_segments(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };

    let mut items: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("ts") {
                return None;
            }
            let meta = entry.metadata().ok()?;
            if !meta.is_file() || meta.len() == 0 {
                return None;
            }
            let modified = meta.modified().unwrap_or(UNIX_EPOCH);
            Some((modified, path))
        })
        .collect();

    items.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    items.into_iter().map(|(_, path)| path).collect()
}

pub fn select_trailing_segments(segments: &[PathBuf], count: usize) -> Vec<PathBuf> {
    if segments.is_empty() || count == 0 {
        return Vec::new();
    }
    let start = segments.len().saturating_sub(count);
    segments[start..].to_vec()
}

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Lists all connected monitors with bounds, primary status, and optional preview snapshots.
pub fn list_monitors(preview_dir: Option<&Path>) -> Vec<MonitorInfo> {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::{BOOL, LPARAM, RECT};
        use windows::Win32::Graphics::Gdi::{
            EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW,
        };

        const MONITORINFOF_PRIMARY_FLAG: u32 = 1;

        unsafe extern "system" fn enum_proc(
            hmonitor: HMONITOR,
            _hdc: HDC,
            _rect: *mut RECT,
            lparam: LPARAM,
        ) -> BOOL {
            let vec_ptr = lparam.0 as *mut Vec<MonitorInfo>;
            if vec_ptr.is_null() {
                return BOOL(0);
            }

            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
            if GetMonitorInfoW(hmonitor, &mut info.monitorInfo as *mut MONITORINFO).as_bool() {
                let rc = info.monitorInfo.rcMonitor;
                let width = (rc.right - rc.left).max(0) as u32;
                let height = (rc.bottom - rc.top).max(0) as u32;
                let is_primary = (info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY_FLAG) != 0;
                let device = String::from_utf16_lossy(&info.szDevice)
                    .trim_end_matches('\0')
                    .trim_start_matches("\\\\.\\")
                    .to_string();

                let monitors = &mut *vec_ptr;
                monitors.push(MonitorInfo {
                    id: if device.is_empty() {
                        format!("monitor-{}", monitors.len() + 1)
                    } else {
                        device
                    },
                    name: String::new(),
                    index: monitors.len() + 1,
                    x: rc.left,
                    y: rc.top,
                    width,
                    height,
                    is_primary,
                    preview_path: None,
                });
            }
            BOOL(1)
        }

        let mut monitors: Vec<MonitorInfo> = Vec::new();
        unsafe {
            let _ = EnumDisplayMonitors(
                HDC::default(),
                None,
                Some(enum_proc),
                LPARAM(&mut monitors as *mut Vec<MonitorInfo> as isize),
            );
        }

        monitors.sort_by_key(|m| (!m.is_primary, m.x, m.y));
        for (idx, monitor) in monitors.iter_mut().enumerate() {
            monitor.index = idx + 1;
            monitor.name = if monitor.is_primary {
                format!("Monitor {} (Primär)", monitor.index)
            } else {
                format!("Monitor {}", monitor.index)
            };

            if let Some(dir) = preview_dir {
                let preview_file = dir.join(format!("monitor_{}.jpg", monitor.index));
                if ffmpeg::capture_monitor_preview(
                    monitor.x,
                    monitor.y,
                    monitor.width,
                    monitor.height,
                    &preview_file,
                )
                .is_ok()
                {
                    monitor.preview_path = Some(preview_file.to_string_lossy().to_string());
                }
            }
        }

        monitors
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = preview_dir;
        Vec::new()
    }
}

/// Lists real Windows playback and capture/microphone audio devices via WASAPI.
pub fn list_audio_devices() -> AudioDevicesSnapshot {
    #[cfg(target_os = "windows")]
    {
        let playback_devices = enumerate_wasapi_devices(false);
        let capture_devices = enumerate_wasapi_devices(true);

        AudioDevicesSnapshot {
            playback_devices,
            capture_devices,
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        AudioDevicesSnapshot::default()
    }
}

#[cfg(target_os = "windows")]
fn enumerate_wasapi_devices(is_capture: bool) -> Vec<AudioDeviceInfo> {
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::Media::Audio::{
        eCapture, eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED, STGM_READ,
    };

    let data_flow = if is_capture { eCapture } else { eRender };
    let kind_label = if is_capture { "capture" } else { "playback" };
    let fallback_prefix = if is_capture {
        "Mikrofon"
    } else {
        "Audiogerät"
    };

    let mut devices = Vec::new();
    unsafe {
        let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
        let should_uninit = hr.is_ok() && hr != RPC_E_CHANGED_MODE;

        if hr.is_ok() || hr == RPC_E_CHANGED_MODE {
            if let Ok(enumerator) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            {
                let default_id = enumerator
                    .GetDefaultAudioEndpoint(data_flow, eConsole)
                    .ok()
                    .and_then(|dev| dev.GetId().ok())
                    .map(|pwstr| {
                        let s = pwstr.to_string().unwrap_or_default();
                        CoTaskMemFree(Some(pwstr.0 as *const _));
                        s
                    });

                if let Ok(collection) =
                    enumerator.EnumAudioEndpoints(data_flow, DEVICE_STATE_ACTIVE)
                {
                    let count = collection.GetCount().unwrap_or(0);
                    for i in 0..count {
                        let Ok(dev) = collection.Item(i) else {
                            continue;
                        };
                        let id = match dev.GetId() {
                            Ok(pwstr) => {
                                let s = pwstr.to_string().unwrap_or_default();
                                CoTaskMemFree(Some(pwstr.0 as *const _));
                                s
                            }
                            Err(_) => continue,
                        };

                        let friendly = dev
                            .OpenPropertyStore(STGM_READ)
                            .ok()
                            .and_then(|store| store.GetValue(&PKEY_Device_FriendlyName).ok())
                            .map(|prop| prop.to_string())
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| format!("{fallback_prefix} {}", i + 1));

                        let is_default = default_id.as_ref().is_some_and(|d| d == &id);
                        devices.push(AudioDeviceInfo {
                            id,
                            name: friendly,
                            kind: kind_label.to_string(),
                            is_default,
                        });
                    }
                }
            }
        }

        if should_uninit {
            CoUninitialize();
        }
    }

    devices.sort_by_key(|d| !d.is_default);
    devices
}

/// Detects whether the current Windows foreground window is a fullscreen application/game.
#[cfg(target_os = "windows")]
pub fn detect_foreground_fullscreen() -> Option<FullscreenAppInfo> {
    detect_foreground_app(false)
}

/// Detects the current Windows foreground application/game.
/// When `allow_windowed` is true, windowed/borderless games are included while common non-game
/// apps (browsers, shells, editors, launchers) are ignored.
#[cfg(target_os = "windows")]
pub fn detect_foreground_app(allow_windowed: bool) -> Option<FullscreenAppInfo> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{CloseHandle, RECT};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    };

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() || !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }

        let mut class_buf = [0u16; 128];
        let class_len = GetClassNameW(hwnd, &mut class_buf);
        let class_name = String::from_utf16_lossy(&class_buf[..class_len.max(0) as usize]);
        if matches!(
            class_name.as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        ) {
            return None;
        }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == std::process::id() {
            return None;
        }

        let mut win_rect = RECT::default();
        if GetWindowRect(hwnd, &mut win_rect).is_err() {
            return None;
        }

        let hmonitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mon_info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(hmonitor, &mut mon_info).as_bool() {
            return None;
        }

        let mon = mon_info.rcMonitor;
        let is_fullscreen = win_rect.left <= mon.left + 2
            && win_rect.top <= mon.top + 2
            && win_rect.right >= mon.right - 2
            && win_rect.bottom >= mon.bottom - 2;

        if !is_fullscreen && !allow_windowed {
            return None;
        }

        let mut title_buf = [0u16; 256];
        let title_len = GetWindowTextW(hwnd, &mut title_buf);
        let mut title = String::from_utf16_lossy(&title_buf[..title_len.max(0) as usize])
            .trim()
            .to_string();

        let mut process_name = String::new();
        if let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            let mut path_buf = [0u16; 512];
            let mut size = path_buf.len() as u32;
            if QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(path_buf.as_mut_ptr()),
                &mut size,
            )
            .is_ok()
            {
                let full_path = String::from_utf16_lossy(&path_buf[..size as usize]);
                if let Some(stem) = Path::new(&full_path).file_stem().and_then(|s| s.to_str()) {
                    process_name = stem.to_string();
                }
            }
            let _ = CloseHandle(handle);
        }

        if allow_windowed {
            if !process_name.is_empty() {
                if is_ignored_non_game_process(&process_name) {
                    return None;
                }
            } else if !is_fullscreen {
                // OpenProcess failed (e.g. elevated/anti-cheat game): fall back to window title/class
                // while still ignoring common non-game Windows/browser/terminal window classes.
                let is_ignored_class = matches!(
                    class_name.as_str(),
                    "CabinetWClass"
                        | "ExploreWClass"
                        | "Chrome_WidgetWin_1"
                        | "MozillaWindowClass"
                        | "Notepad"
                        | "ConsoleWindowClass"
                        | "CASCADIA_HOSTING_WINDOW_CLASS"
                        | "ApplicationFrameWindow"
                        | "Windows.UI.Core.CoreWindow"
                );
                if is_ignored_class || (title.is_empty() && class_name.is_empty()) {
                    return None;
                }
            }
        }

        let fallback_name = if !process_name.is_empty() {
            process_name.as_str()
        } else {
            class_name.as_str()
        };
        title = normalize_game_name(&title, fallback_name);
        if process_name.is_empty() {
            process_name = if !title.eq_ignore_ascii_case("Desktop") {
                title.clone()
            } else {
                class_name
            };
        }

        Some(FullscreenAppInfo {
            title,
            process_name,
            monitor_x: mon.left,
            monitor_y: mon.top,
            monitor_width: (mon.right - mon.left).max(0) as u32,
            monitor_height: (mon.bottom - mon.top).max(0) as u32,
        })
    }
}

/// Lists available local storage drives with free/total bytes.
pub fn list_drives() -> Vec<DriveInfo> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDriveStringsW};

        const DRIVE_REMOVABLE: u32 = 2;
        const DRIVE_FIXED: u32 = 3;

        let mut buf = [0u16; 256];
        let len = unsafe { GetLogicalDriveStringsW(Some(&mut buf)) } as usize;
        let mut drives = Vec::new();
        if len == 0 || len > buf.len() {
            return drives;
        }

        for slice in buf[..len].split(|&c| c == 0) {
            if slice.is_empty() {
                continue;
            }
            let root = String::from_utf16_lossy(slice);
            let wide: Vec<u16> = std::ffi::OsStr::new(&root)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) };
            if drive_type != DRIVE_FIXED && drive_type != DRIVE_REMOVABLE {
                continue;
            }

            let root_path = PathBuf::from(&root);
            let (free_bytes, total_bytes) = get_disk_space(&root_path).unwrap_or((0, 0));
            if total_bytes == 0 {
                continue;
            }
            let letter = root.trim_end_matches(['\\', '/']).to_string();
            let normalized = root.replace('\\', "/");
            drives.push(DriveInfo {
                letter,
                path: normalized,
                free_bytes,
                total_bytes,
            });
        }
        drives
    }

    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

/// Captures a 4K (3840x2160) PNG screenshot of the configured monitor and copies it to the Windows clipboard.
pub fn capture_4k_screenshot(settings: &ClipmaidSettings) -> Result<ScreenshotResult, String> {
    if !ffmpeg::is_available() {
        return Err("FFmpeg wurde nicht gefunden.".to_string());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = settings;
        Err("4K-Screenshots werden nur unter Windows unterstützt.".to_string())
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let (game_name, _) = resolve_current_game(None);
        let clips_dir = PathBuf::from(&settings.clips_folder);
        let shots_dir = clips_dir.join("Screenshots").join(&game_name);
        fs::create_dir_all(&shots_dir)
            .map_err(|e| format!("Screenshot-Ordner konnte nicht erstellt werden: {e}"))?;

        let out_path = ffmpeg::next_named_media_path(&shots_dir, &game_name, "png");

        let region = resolve_selected_monitor_region(&settings.selected_monitor_id);
        let draw_mouse = if settings.capture_cursor { "1" } else { "0" };
        let hdr_info = query_monitor_hdr_info(&region.device_name);

        let mut captured = false;
        if hdr_info.is_hdr && region.width > 0 && region.height > 0 && ffmpeg::supports_ddagrab() {
            match hdr_pipe::capture_hdr_screenshot_bgra(
                region.output_idx,
                region.width,
                region.height,
                settings.capture_cursor,
                hdr_info.sdr_white_scale,
            ) {
                Ok(bgra) => {
                    let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
                    ffmpeg::configure_no_window(&mut cmd);
                    if let Ok(mut child) = cmd
                        .args([
                            "-v",
                            "error",
                            "-y",
                            "-f",
                            "rawvideo",
                            "-pix_fmt",
                            "bgra",
                            "-video_size",
                            &format!("{}x{}", region.width, region.height),
                            "-i",
                            "pipe:0",
                            "-vf",
                            "scale=3840:2160:force_original_aspect_ratio=decrease:flags=lanczos",
                            "-frames:v",
                            "1",
                            "-compression_level",
                            "3",
                        ])
                        .arg(&out_path)
                        .stdin(Stdio::piped())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn()
                    {
                        if let Some(mut stdin) = child.stdin.take() {
                            let _ = stdin.write_all(&bgra);
                        }
                        if child.wait().is_ok_and(|s| s.success()) && out_path.is_file() {
                            captured = true;
                        }
                    }
                }
                Err(err) => {
                    eprintln!(
                        "Clipmaid HDR screenshot LUT capture failed for '{}': {err}; falling back to SDR ddagrab.",
                        region.device_name
                    );
                }
            }
        }

        if !captured && ffmpeg::supports_ddagrab() {
            let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
            ffmpeg::configure_no_window(&mut cmd);
            let filter = ffmpeg::build_ddagrab_screenshot_filter(
                region.output_idx,
                settings.capture_cursor,
                false,
                ffmpeg::HdrTonemapFilter::None,
            );
            let status = cmd
                .args(["-v", "error", "-y", "-filter_complex", &filter, "-frames:v", "1", "-compression_level", "3"])
                .arg(&out_path)
                .stdin(Stdio::null())
                .status();
            if status.is_ok_and(|s| s.success()) && out_path.is_file() {
                captured = true;
            }
        }

        if !captured {
            let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
            ffmpeg::configure_no_window(&mut cmd);
            cmd.args(["-v", "error", "-y", "-f", "gdigrab", "-draw_mouse", draw_mouse]);
            if region.width > 0 && region.height > 0 {
                cmd.args([
                    "-offset_x",
                    &region.x.to_string(),
                    "-offset_y",
                    &region.y.to_string(),
                    "-video_size",
                    &format!("{}x{}", region.width, region.height),
                ]);
            }
            let status = cmd
                .args([
                    "-i",
                    "desktop",
                    "-vf",
                    "scale=3840:2160:force_original_aspect_ratio=decrease:flags=lanczos",
                    "-frames:v",
                    "1",
                    "-compression_level",
                    "3",
                ])
                .arg(&out_path)
                .stdin(Stdio::null())
                .status();
            if status.is_ok_and(|s| s.success()) && out_path.is_file() {
                captured = true;
            }
        }

        if !captured {
            let _ = fs::remove_file(&out_path);
            return Err("4K-Screenshot konnte nicht aufgenommen werden.".to_string());
        }

        let ps_script = "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $img = [System.Drawing.Image]::FromFile($env:CLIPMAID_IMG); [System.Windows.Forms.Clipboard]::SetImage($img); $img.Dispose()";
        let clip_status = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", ps_script])
            .env("CLIPMAID_IMG", &out_path)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let copied_to_clipboard = clip_status.is_ok_and(|s| s.success());

        let file_name = out_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Clipmaid_4K.png")
            .to_string();

        let (out_width, out_height) = if region.width > 0 && region.height > 0 {
            let scale = (3840.0 / region.width as f64).min(2160.0 / region.height as f64);
            (
                ((region.width as f64 * scale).round() as u32).max(1),
                ((region.height as f64 * scale).round() as u32).max(1),
            )
        } else {
            (3840, 2160)
        };

        Ok(ScreenshotResult {
            file_path: out_path.to_string_lossy().to_string(),
            file_name,
            game: game_name,
            width: out_width,
            height: out_height,
            copied_to_clipboard,
        })
    }
}

/// Returns `(free_bytes, total_bytes)` for the drive containing `path`.
pub fn get_disk_space(path: &Path) -> Option<(u64, u64)> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

        let mut probe_path = path.to_path_buf();
        while !probe_path.exists() {
            if let Some(parent) = probe_path.parent() {
                probe_path = parent.to_path_buf();
            } else {
                break;
            }
        }

        let wide: Vec<u16> = probe_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut free_avail: u64 = 0;
        let mut total: u64 = 0;
        unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR(wide.as_ptr()),
                Some(&mut free_avail),
                Some(&mut total),
                None,
            )
            .ok()?;
        }
        Some((free_avail, total))
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        None
    }
}

/// Returns a human-readable description of the active capture backend.
pub fn backend_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        if ffmpeg::supports_ddagrab() {
            "DXGI Desktop Duplication (ddagrab) + WASAPI Loopback"
        } else if windows_capture_supported() {
            "Windows GDI Capture + WASAPI Loopback"
        } else {
            "Windows GDI + WASAPI (WGC unavailable on this OS build)"
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        "Windows-only (stub active on non-Windows dev host)"
    }
}

#[cfg(target_os = "windows")]
fn windows_capture_supported() -> bool {
    windows::Graphics::Capture::GraphicsCaptureSession::IsSupported().unwrap_or(false)
}

/// Builds FFmpeg input arguments for optional rawvideo HDR pipe and WASAPI PCM pipes.
/// Uses `-use_wallclock_as_timestamps 1` on the rawvideo HDR pipe so video stays locked to
/// real-time audio even when capture FPS dips, while omitting it on PCM audio pipes (and
/// omitting `-thread_queue_size`, which FFmpeg rejects on pipe inputs with EINVAL).
pub(crate) fn build_raw_pipe_input_args(
    hdr_pipe_path: Option<&str>,
    width: u32,
    height: u32,
    fps: u32,
    audio_specs: &[(&str, u32, u16, &str)],
) -> Vec<String> {
    let mut args = Vec::with_capacity(
        usize::from(hdr_pipe_path.is_some()) * 12 + audio_specs.len() * 8,
    );
    if let Some(path) = hdr_pipe_path {
        args.extend([
            "-use_wallclock_as_timestamps".to_string(),
            "1".to_string(),
            "-f".to_string(),
            "rawvideo".to_string(),
            "-pix_fmt".to_string(),
            "bgra".to_string(),
            "-video_size".to_string(),
            format!("{width}x{height}"),
            "-framerate".to_string(),
            fps.to_string(),
            "-i".to_string(),
            path.to_string(),
        ]);
    }
    for (fmt, sample_rate, channels, pipe_path) in audio_specs {
        args.extend([
            "-f".to_string(),
            (*fmt).to_string(),
            "-ar".to_string(),
            sample_rate.to_string(),
            "-ac".to_string(),
            channels.to_string(),
            "-i".to_string(),
            (*pipe_path).to_string(),
        ]);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_manager_starts_idle() {
        let mut manager = ReplayBufferManager::new();
        let status = manager.status();
        assert!(!status.is_armed);
        assert!(!status.is_recording);
        assert_eq!(status.capture_mode, "idle");
        assert_eq!(status.session_clips_count, 0);
        assert_eq!(status.buffer_segments, 0);
    }

    #[test]
    fn selects_trailing_segments_correctly() {
        let segments = vec![
            PathBuf::from("seg_001.ts"),
            PathBuf::from("seg_002.ts"),
            PathBuf::from("seg_003.ts"),
            PathBuf::from("seg_004.ts"),
        ];

        assert_eq!(
            select_trailing_segments(&segments, 2),
            vec![PathBuf::from("seg_003.ts"), PathBuf::from("seg_004.ts")]
        );
        assert_eq!(select_trailing_segments(&segments, 10).len(), 4);
        assert!(select_trailing_segments(&[], 3).is_empty());
    }

    #[test]
    fn raw_pipe_input_args_keep_wallclock_on_hdr_only_and_preserve_stream_order() {
        let audio = [
            ("f32le", 48_000, 2, r"\\.\pipe\game"),
            ("s16le", 48_000, 1, r"\\.\pipe\mic"),
        ];
        let args = build_raw_pipe_input_args(
            Some(r"\\.\pipe\hdr"),
            2560,
            1440,
            60,
            &audio,
        );
        assert!(!args.iter().any(|a| a == "-thread_queue_size"));
        assert_eq!(args.len(), 12 + 16);
        assert_eq!(
            &args[..6],
            ["-use_wallclock_as_timestamps", "1", "-f", "rawvideo", "-pix_fmt", "bgra"]
        );
        assert_eq!(args[7], "2560x1440");
        assert_eq!(args[9], "60");
        assert_eq!(args[11], r"\\.\pipe\hdr");
        assert_eq!(&args[12..20], ["-f", "f32le", "-ar", "48000", "-ac", "2", "-i", r"\\.\pipe\game"]);
        assert_eq!(&args[20..28], ["-f", "s16le", "-ar", "48000", "-ac", "1", "-i", r"\\.\pipe\mic"]);
        assert!(
            !args[12..].iter().any(|a| a == "-use_wallclock_as_timestamps"),
            "PCM audio pipes must keep sample-counted timestamps"
        );
    }

    #[test]
    fn raw_pipe_input_args_without_hdr_only_emits_audio_inputs() {
        let audio = [("f32le", 48_000, 2, r"\\.\pipe\game")];
        let args = build_raw_pipe_input_args(None, 1920, 1080, 60, &audio);
        assert_eq!(args.len(), 8);
        assert_eq!(&args[..2], ["-f", "f32le"]);
        assert_eq!(args[7], r"\\.\pipe\game");
    }

    #[test]
    fn normalizes_game_names_cleanly() {
        assert_eq!(
            normalize_game_name("Farming Simulator 25™ (64-bit)", "FarmingSimulator2025Game"),
            "Farming Simulator 25"
        );
        assert_eq!(
            normalize_game_name("", "FarmingSimulator2025Game"),
            "Farming Simulator 25"
        );
        assert_eq!(normalize_game_name("R.E.P.O.", "REPO"), "REPO");
        assert_eq!(
            normalize_game_name("Minecraft 1.21.4 - Multiplayer", "javaw"),
            "Minecraft"
        );
        assert_eq!(
            normalize_game_name("Game: Bad/Name*Test?", "test"),
            "Game Bad Name Test"
        );
        assert_eq!(normalize_game_name("", ""), "Desktop");
        assert!(is_ignored_non_game_process("explorer.exe"));
        assert!(is_ignored_non_game_process("chrome"));
        assert!(!is_ignored_non_game_process("REPO"));
    }

    #[test]
    fn normalize_game_name_handles_umlauts_emojis_and_reserved_names() {
        // Multi-byte UTF-8 where candidate.len() - suffix.len() falls inside a multi-byte char
        assert_eq!(normalize_game_name("übcdefg", ""), "übcdefg");
        assert_eq!(normalize_game_name("Straße - DX12", ""), "Straße");
        assert_eq!(
            normalize_game_name("Bärenstarke Prüfung (64-bit)", ""),
            "Bärenstarke Prüfung"
        );
        assert_eq!(
            normalize_game_name("🎮🔥🚀 Über-Spiel (Vulkan)", ""),
            "🎮🔥🚀 Über-Spiel"
        );
        // Truncation at 48 chars must never panic on multi-byte UTF-8
        let long_unicode = "ÄÖÜß🎮".repeat(20);
        let normalized_long = normalize_game_name(&long_unicode, "");
        assert!(normalized_long.chars().count() <= 48);

        // Windows reserved device names must be neutralized
        for reserved in [
            "CON",
            "con",
            "PRN",
            "AUX",
            "NUL",
            "COM1",
            "COM9",
            "LPT1",
            "LPT9",
            "con.exe",
            "COM1.foo bar",
        ] {
            let result = normalize_game_name(reserved, "");
            assert!(
                !is_windows_reserved_device_name(&result),
                "expected '{reserved}' to be neutralized, got '{result}'"
            );
            assert!(!result.is_empty());
        }
        assert_eq!(normalize_game_name("CON", ""), "_CON");
        assert_eq!(normalize_game_name("con.exe", ""), "_con.exe");
        assert_eq!(normalize_game_name("COM1.foo bar", ""), "_COM1.foo bar");
    }

    #[test]
    fn escapes_percent_in_segment_dir_prefix() {
        let dir = Path::new(r"C:\Users\100%Gamer\Clips\.clipmaid_buffer\session_1_1");
        assert_eq!(
            escape_ffmpeg_segment_dir(dir),
            r"C:\Users\100%%Gamer\Clips\.clipmaid_buffer\session_1_1"
        );
        let pattern = build_segment_pattern(dir);
        let pattern_str = pattern.to_string_lossy();
        assert!(pattern_str.contains("100%%Gamer"));
        assert!(pattern_str.ends_with("seg_%03d.ts"));
    }

    #[test]
    fn rounds_capture_dimensions_down_to_even() {
        assert_eq!(round_down_even(1920), 1920);
        assert_eq!(round_down_even(1921), 1920);
        assert_eq!(round_down_even(1365), 1364);
        assert_eq!(round_down_even(0), 0);
    }

    #[test]
    fn av1_non_av1_fallback_supports_nvenc_amf_and_qsv() {
        let amd = vec!["AMD AMF AV1".into(), "AMD AMF HEVC".into(), "AMD AMF".into()];
        assert_eq!(resolve_non_av1_fallback_codec("av1_amf", &amd), "hevc_amf");
        let amd_h264 = vec!["AMD AMF AV1".into(), "AMD AMF".into()];
        assert_eq!(
            resolve_non_av1_fallback_codec("av1_amf", &amd_h264),
            "h264_amf"
        );

        let intel = vec![
            "Intel QuickSync AV1".into(),
            "Intel QuickSync HEVC".into(),
            "Intel QuickSync".into(),
        ];
        assert_eq!(
            resolve_non_av1_fallback_codec("av1_qsv", &intel),
            "hevc_qsv"
        );
        let intel_h264 = vec!["Intel QuickSync AV1".into(), "Intel QuickSync".into()];
        assert_eq!(
            resolve_non_av1_fallback_codec("av1_qsv", &intel_h264),
            "h264_qsv"
        );

        let nv = vec!["NVENC AV1".into(), "NVENC HEVC".into()];
        assert_eq!(
            resolve_non_av1_fallback_codec("av1_nvenc", &nv),
            "hevc_nvenc"
        );
        assert_eq!(resolve_non_av1_fallback_codec("av1_amf", &[]), "libx264");
    }
}
