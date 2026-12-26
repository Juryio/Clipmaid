//! Persistent JSON storage for Clipmaid settings and per-clip user metadata.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::ffmpeg::VideoProbe;

static TMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);
static CORRUPT_BACKUP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn non_empty_env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

fn default_true() -> bool {
    true
}

fn default_video_quality() -> String {
    "Hoch".to_string()
}

fn default_device_id() -> String {
    "default".to_string()
}

fn default_mic_mute_hotkey() -> String {
    "Alt+M".to_string()
}

fn default_desktop_capture_hotkey() -> String {
    "Alt+P".to_string()
}

fn default_recording_hotkey() -> String {
    "Alt+R".to_string()
}

fn default_screenshot_hotkey() -> String {
    "F9".to_string()
}

fn default_bookmark_hotkey() -> String {
    "Alt+B".to_string()
}

fn default_ui_theme() -> String {
    "arctic".to_string()
}

fn default_ui_font() -> String {
    "modern".to_string()
}

fn default_overlay_position() -> String {
    "top-right".to_string()
}

fn default_ui_radius() -> String {
    "rounded".to_string()
}

fn default_ui_border_style() -> String {
    "crisp".to_string()
}

fn default_ui_density() -> String {
    "comfortable".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ClipHotkeyPreset {
    pub id: String,
    pub label: String,
    pub hotkey: String,
    pub duration_sec: u32,
}

fn default_clip_hotkeys() -> Vec<ClipHotkeyPreset> {
    vec![
        ClipHotkeyPreset {
            id: "clip-30".to_string(),
            label: "30s Clip".to_string(),
            hotkey: "Ctrl+F8".to_string(),
            duration_sec: 30,
        },
        ClipHotkeyPreset {
            id: "clip-60".to_string(),
            label: "1 Min Clip".to_string(),
            hotkey: "F8".to_string(),
            duration_sec: 60,
        },
        ClipHotkeyPreset {
            id: "clip-120".to_string(),
            label: "2 Min Clip".to_string(),
            hotkey: "Ctrl+Shift+F8".to_string(),
            duration_sec: 120,
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AutoClipTriggerOption {
    pub id: String,
    pub label: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AutoClipGameRule {
    pub id: String,
    pub name: String,
    /// `"live_api"`, `"log_file"`, or `"vision_beta"`
    pub integration: String,
    #[serde(default)]
    pub is_beta: bool,
    pub enabled: bool,
    pub clip_duration_sec: u32,
    pub cooldown_secs: u32,
    pub triggers: Vec<AutoClipTriggerOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct AutoClipConfig {
    pub enabled: bool,
    pub post_event_delay_secs: u32,
    pub default_cooldown_secs: u32,
    pub gsi_port: u16,
    pub voice_hype_enabled: bool,
    pub voice_hype_threshold: u8,
    pub voice_hype_duration_sec: u32,
    pub games: Vec<AutoClipGameRule>,
}

fn trigger(id: &str, label: &str, enabled: bool) -> AutoClipTriggerOption {
    AutoClipTriggerOption {
        id: id.to_string(),
        label: label.to_string(),
        enabled,
    }
}

pub fn default_auto_clip_games() -> Vec<AutoClipGameRule> {
    vec![
        // Official local Live APIs & logs
        AutoClipGameRule {
            id: "cs2".to_string(),
            name: "Counter-Strike 2".to_string(),
            integration: "live_api".to_string(),
            is_beta: false,
            enabled: true,
            clip_duration_sec: 30,
            cooldown_secs: 20,
            triggers: vec![
                trigger("double_kill", "Double Kill", true),
                trigger("triple_kill", "Triple Kill", true),
                trigger("quadra_kill", "Quadra Kill", true),
                trigger("ace", "Ace (5K)", true),
                trigger("headshot", "Headshot", false),
                trigger("bomb", "Bombe gelegt/entschärft", false),
                trigger("death", "Eigener Tod", false),
            ],
        },
        AutoClipGameRule {
            id: "lol".to_string(),
            name: "League of Legends".to_string(),
            integration: "live_api".to_string(),
            is_beta: false,
            enabled: true,
            clip_duration_sec: 30,
            cooldown_secs: 20,
            triggers: vec![
                trigger("double_kill", "Double Kill", true),
                trigger("triple_kill", "Triple Kill", true),
                trigger("quadra_kill", "Quadra Kill", true),
                trigger("penta_kill", "Penta Kill", true),
                trigger("first_blood", "First Blood", true),
                trigger("objective", "Dragon / Baron", false),
                trigger("death", "Eigener Tod", false),
            ],
        },
        AutoClipGameRule {
            id: "dota2".to_string(),
            name: "Dota 2".to_string(),
            integration: "live_api".to_string(),
            is_beta: false,
            enabled: true,
            clip_duration_sec: 30,
            cooldown_secs: 20,
            triggers: vec![
                trigger("double_kill", "Double Kill", true),
                trigger("triple_kill", "Triple Kill", true),
                trigger("ultra_kill", "Ultra Kill", true),
                trigger("rampage", "Rampage", true),
                trigger("roshan", "Roshan / Aegis", false),
                trigger("death", "Eigener Tod", false),
            ],
        },
        AutoClipGameRule {
            id: "warthunder".to_string(),
            name: "War Thunder".to_string(),
            integration: "live_api".to_string(),
            is_beta: false,
            enabled: true,
            clip_duration_sec: 30,
            cooldown_secs: 20,
            triggers: vec![
                trigger("kill", "Abschuss", false),
                trigger("multi_kill", "Multi-Kill", true),
                trigger("critical", "Kritischer Treffer", false),
                trigger("death", "Zerstört", false),
            ],
        },
        AutoClipGameRule {
            id: "minecraft".to_string(),
            name: "Minecraft (Java)".to_string(),
            integration: "log_file".to_string(),
            is_beta: false,
            enabled: true,
            clip_duration_sec: 30,
            cooldown_secs: 20,
            triggers: vec![
                trigger("advancement", "Advancement", false),
                trigger("boss_kill", "Boss besiegt", true),
                trigger("death", "Tod", true),
            ],
        },
        // Vision / OCR (BETA) for games without free local Live APIs
        AutoClipGameRule {
            id: "valorant".to_string(),
            name: "Valorant".to_string(),
            integration: "vision_beta".to_string(),
            is_beta: true,
            enabled: false,
            clip_duration_sec: 30,
            cooldown_secs: 25,
            triggers: vec![
                trigger("kill", "Kill / Eliminierung", false),
                trigger("multi_kill", "Multi-Kill / Ace", true),
                trigger("clutch", "Clutch / Flawless", true),
                trigger("victory", "Runden-/Matchsieg", false),
            ],
        },
        AutoClipGameRule {
            id: "fortnite".to_string(),
            name: "Fortnite".to_string(),
            integration: "vision_beta".to_string(),
            is_beta: true,
            enabled: false,
            clip_duration_sec: 30,
            cooldown_secs: 25,
            triggers: vec![
                trigger("kill", "Eliminierung", false),
                trigger("multi_kill", "Multi-Kill", true),
                trigger("victory", "Victory Royale", true),
            ],
        },
        AutoClipGameRule {
            id: "cod".to_string(),
            name: "Call of Duty / Warzone".to_string(),
            integration: "vision_beta".to_string(),
            is_beta: true,
            enabled: false,
            clip_duration_sec: 30,
            cooldown_secs: 25,
            triggers: vec![
                trigger("kill", "Kill", false),
                trigger("multi_kill", "Double / Triple / Fury Kill", true),
                trigger("victory", "Sieg / Warzone Win", true),
            ],
        },
        AutoClipGameRule {
            id: "apex".to_string(),
            name: "Apex Legends".to_string(),
            integration: "vision_beta".to_string(),
            is_beta: true,
            enabled: false,
            clip_duration_sec: 30,
            cooldown_secs: 25,
            triggers: vec![
                trigger("kill", "Knockdown / Kill", false),
                trigger("multi_kill", "Squad Eliminated", true),
                trigger("victory", "Champion", true),
            ],
        },
        AutoClipGameRule {
            id: "overwatch2".to_string(),
            name: "Overwatch 2".to_string(),
            integration: "vision_beta".to_string(),
            is_beta: true,
            enabled: false,
            clip_duration_sec: 30,
            cooldown_secs: 25,
            triggers: vec![
                trigger("multi_kill", "Double / Triple / Team Kill", true),
                trigger("victory", "Victory / Sieg", false),
            ],
        },
        AutoClipGameRule {
            id: "r6".to_string(),
            name: "Rainbow Six Siege".to_string(),
            integration: "vision_beta".to_string(),
            is_beta: true,
            enabled: false,
            clip_duration_sec: 30,
            cooldown_secs: 25,
            triggers: vec![
                trigger("kill", "Kill", false),
                trigger("multi_kill", "Multi-Kill / Ace", true),
                trigger("victory", "Runden-/Matchsieg", false),
            ],
        },
        AutoClipGameRule {
            id: "pubg".to_string(),
            name: "PUBG: Battlegrounds".to_string(),
            integration: "vision_beta".to_string(),
            is_beta: true,
            enabled: false,
            clip_duration_sec: 30,
            cooldown_secs: 25,
            triggers: vec![
                trigger("kill", "Kill", false),
                trigger("multi_kill", "Multi-Kill", true),
                trigger("victory", "Chicken Dinner", true),
            ],
        },
    ]
}

impl Default for AutoClipConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            post_event_delay_secs: 3,
            default_cooldown_secs: 20,
            gsi_port: 42891,
            voice_hype_enabled: false,
            voice_hype_threshold: 78,
            voice_hype_duration_sec: 30,
            games: default_auto_clip_games(),
        }
    }
}

pub fn merge_default_auto_clip_games(config: &mut AutoClipConfig) {
    let defaults = default_auto_clip_games();
    for def in defaults {
        if let Some(existing) = config.games.iter_mut().find(|g| g.id == def.id) {
            existing.is_beta = def.is_beta;
            existing.integration = def.integration;
            for def_t in def.triggers {
                if !existing.triggers.iter().any(|t| t.id == def_t.id) {
                    existing.triggers.push(def_t);
                }
            }
        } else {
            config.games.push(def);
        }
    }
    if config.gsi_port == 0 {
        config.gsi_port = 42891;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ClipmaidSettings {
    pub clips_folder: String,
    pub max_storage_gb: f64,
    pub auto_delete_days: u32,
    pub resolution: String,
    pub fps: u32,
    pub encoder: String,
    pub auto_clip_enabled: bool,
    pub hotkey: String,
    pub replay_buffer_seconds: u32,
    pub desktop_capture_enabled: bool,
    pub selected_monitor_id: String,
    #[serde(default = "default_true")]
    pub capture_cursor: bool,
    #[serde(default = "default_video_quality")]
    pub video_quality: String,
    pub record_microphone: bool,
    #[serde(default = "default_device_id")]
    pub game_audio_device: String,
    #[serde(default = "default_device_id")]
    pub chat_audio_device: String,
    #[serde(default = "default_device_id")]
    pub mic_audio_device: String,
    #[serde(default = "default_mic_mute_hotkey")]
    pub mic_mute_hotkey: String,
    #[serde(default = "default_desktop_capture_hotkey")]
    pub desktop_capture_hotkey: String,
    #[serde(default)]
    pub tracked_audio_apps: Vec<String>,
    #[serde(default)]
    pub autostart_with_windows: bool,
    #[serde(default = "default_clip_hotkeys")]
    pub clip_hotkeys: Vec<ClipHotkeyPreset>,
    #[serde(default = "default_recording_hotkey")]
    pub recording_hotkey: String,
    #[serde(default = "default_screenshot_hotkey")]
    pub screenshot_hotkey: String,
    #[serde(default = "default_bookmark_hotkey")]
    pub bookmark_hotkey: String,
    #[serde(default = "default_ui_theme")]
    pub ui_theme: String,
    #[serde(default = "default_ui_font")]
    pub ui_font: String,
    #[serde(default = "default_overlay_position")]
    pub overlay_position: String,
    #[serde(default = "default_true")]
    pub sound_enabled: bool,
    #[serde(default)]
    pub custom_clip_sound_path: String,
    #[serde(default = "default_ui_radius")]
    pub ui_radius: String,
    #[serde(default = "default_ui_border_style")]
    pub ui_border_style: String,
    #[serde(default = "default_ui_density")]
    pub ui_density: String,
    #[serde(default)]
    pub auto_clip_config: AutoClipConfig,
}

impl Default for ClipmaidSettings {
    fn default() -> Self {
        Self {
            clips_folder: default_clips_folder(),
            max_storage_gb: 250.0,
            auto_delete_days: 30,
            resolution: "1440p".to_string(),
            fps: 60,
            encoder: "NVENC AV1".to_string(),
            auto_clip_enabled: true,
            hotkey: "F8 / Alt+C".to_string(),
            replay_buffer_seconds: 60,
            desktop_capture_enabled: true,
            selected_monitor_id: String::new(),
            capture_cursor: true,
            video_quality: default_video_quality(),
            record_microphone: false,
            game_audio_device: default_device_id(),
            chat_audio_device: default_device_id(),
            mic_audio_device: default_device_id(),
            mic_mute_hotkey: default_mic_mute_hotkey(),
            desktop_capture_hotkey: default_desktop_capture_hotkey(),
            tracked_audio_apps: Vec::new(),
            autostart_with_windows: false,
            clip_hotkeys: default_clip_hotkeys(),
            recording_hotkey: default_recording_hotkey(),
            screenshot_hotkey: default_screenshot_hotkey(),
            bookmark_hotkey: default_bookmark_hotkey(),
            ui_theme: default_ui_theme(),
            ui_font: default_ui_font(),
            overlay_position: default_overlay_position(),
            sound_enabled: true,
            custom_clip_sound_path: String::new(),
            ui_radius: default_ui_radius(),
            ui_border_style: default_ui_border_style(),
            ui_density: default_ui_density(),
            auto_clip_config: AutoClipConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(default)]
pub struct ClipUserMetadata {
    pub title: Option<String>,
    pub game: Option<String>,
    pub category: Option<String>,
    pub is_favorite: bool,
    pub trim_start_sec: Option<f64>,
    pub trim_end_sec: Option<f64>,
    pub badges: Vec<String>,
    pub description: Option<String>,
    pub aspect_ratio: Option<String>,
    pub game_volume_pct: Option<u32>,
    pub chat_volume_pct: Option<u32>,
    pub mic_volume_pct: Option<u32>,
    pub game_muted: bool,
    pub chat_muted: bool,
    pub mic_muted: bool,
    pub audio_track_roles: Vec<String>,
    #[serde(default)]
    pub track_volumes: HashMap<String, u32>,
    #[serde(default)]
    pub track_mutes: HashMap<String, bool>,
    #[serde(default)]
    pub bookmarks: Vec<f64>,
}

pub type MetadataStore = HashMap<String, ClipUserMetadata>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ProbeCacheEntry {
    pub size_bytes: u64,
    pub modified_epoch_secs: u64,
    pub probe: VideoProbe,
}

pub type ProbeCacheStore = HashMap<String, ProbeCacheEntry>;

pub fn default_clips_folder() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Some(profile) = non_empty_env("USERPROFILE") {
            let candidate = PathBuf::from(profile).join("Videos").join("Clipmaid");
            return candidate.to_string_lossy().replace('\\', "/");
        }
        "C:/Users/Public/Videos/Clipmaid".to_string()
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(home) = non_empty_env("HOME") {
            let candidate = PathBuf::from(home).join("Videos").join("Clipmaid");
            return candidate.to_string_lossy().to_string();
        }
        "/tmp/clipmaid-clips".to_string()
    }
}

/// Returns the platform-appropriate directory for Clipmaid configuration files.
pub fn config_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = non_empty_env("APPDATA") {
            return PathBuf::from(appdata).join("Clipmaid");
        }
        if let Some(profile) = non_empty_env("USERPROFILE") {
            return PathBuf::from(profile)
                .join("AppData")
                .join("Roaming")
                .join("Clipmaid");
        }
        PathBuf::from(".").join(".clipmaid")
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(xdg) = non_empty_env("XDG_CONFIG_HOME") {
            return PathBuf::from(xdg).join("clipmaid");
        }
        if let Some(home) = non_empty_env("HOME") {
            return PathBuf::from(home).join(".config").join("clipmaid");
        }
        std::env::temp_dir().join("clipmaid-config")
    }
}

/// Marks a directory as hidden on Windows using `FILE_ATTRIBUTE_HIDDEN`.
pub fn hide_dir_on_windows(path: &Path) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Storage::FileSystem::{
            GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN,
            FILE_FLAGS_AND_ATTRIBUTES, INVALID_FILE_ATTRIBUTES,
        };
        use windows_core::PCWSTR;

        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let attrs = GetFileAttributesW(PCWSTR(wide.as_ptr()));
            if attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_HIDDEN.0) == 0 {
                let _ = SetFileAttributesW(
                    PCWSTR(wide.as_ptr()),
                    FILE_FLAGS_AND_ATTRIBUTES(attrs | FILE_ATTRIBUTE_HIDDEN.0),
                );
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
    }
}

/// Creates the standard user-facing subfolders and hides internal cache dirs on Windows.
pub fn ensure_clips_folder_structure(clips_dir: &Path) {
    if clips_dir.as_os_str().is_empty() {
        return;
    }
    for sub in ["Clips", "Aufnahmen", "Exports", "Screenshots"] {
        let _ = fs::create_dir_all(clips_dir.join(sub));
    }
    for hidden in [".clipmaid_buffer", ".clipmaid_thumbs"] {
        let p = clips_dir.join(hidden);
        if p.exists() {
            hide_dir_on_windows(&p);
        }
    }
}

/// Ensures any selected storage path always ends in a dedicated `Clipmaid` folder.
/// E.g., `"E:\\"` -> `"E:/Clipmaid"`, `"D:/Games"` -> `"D:/Games/Clipmaid"`,
/// `"E:/Clipmaid"` -> `"E:/Clipmaid"`.
pub fn normalize_clipmaid_folder(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    let cleaned = trimmed.trim_end_matches('/');
    if cleaned.is_empty() {
        return default_clips_folder();
    }
    let last_segment = cleaned.rsplit('/').next().unwrap_or("");
    if last_segment.eq_ignore_ascii_case("Clipmaid") {
        cleaned.to_string()
    } else {
        format!("{cleaned}/Clipmaid")
    }
}

fn strip_verbatim_prefix(raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    if normalized.len() >= 8 && normalized[..8].eq_ignore_ascii_case("//?/UNC/") {
        format!("//{}", &normalized[8..])
    } else if let Some(rest) = normalized.strip_prefix("//?/") {
        rest.to_string()
    } else {
        normalized
    }
}

/// Normalizes a clip file path into a consistent map key across slashes and platforms.
pub fn normalize_metadata_key(path: &Path) -> String {
    let raw = strip_verbatim_prefix(&path.to_string_lossy());
    #[cfg(target_os = "windows")]
    {
        raw.to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        raw
    }
}

fn settings_file_path_in(dir: &Path) -> PathBuf {
    dir.join("settings.json")
}

fn metadata_file_path_in(dir: &Path) -> PathBuf {
    dir.join("metadata.json")
}

fn probe_cache_file_path_in(dir: &Path) -> PathBuf {
    dir.join("probe_cache.json")
}

pub fn projects_dir() -> PathBuf {
    config_dir().join("projects")
}

fn is_windows_reserved_device_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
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

fn sanitize_project_id(project_id: &str) -> Result<String, String> {
    let trimmed = project_id.trim();
    if trimmed.is_empty() {
        return Err("Invalid editor project ID".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("Invalid editor project ID: '{trimmed}'"));
    }
    if is_windows_reserved_device_name(trimmed) {
        return Err(format!("Invalid editor project ID (reserved name): '{trimmed}'"));
    }
    Ok(trimmed.to_string())
}

fn make_unique_temp_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("clipmaid_file");
    let pid = std::process::id();
    let seq = TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    path.with_file_name(format!("{file_name}.{pid}.{seq}.tmp"))
}

struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn write_text_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            format!(
                "Failed to create directory '{}': {e}",
                parent.display()
            )
        })?;
    }

    let tmp_path = make_unique_temp_path(path);
    let mut guard = TempFileGuard::new(tmp_path.clone());

    {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temp file '{}': {e}", tmp_path.display()))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("Failed to write temp file '{}': {e}", tmp_path.display()))?;
        file.sync_all()
            .map_err(|e| format!("Failed to sync temp file '{}': {e}", tmp_path.display()))?;
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };

        let src: Vec<u16> = tmp_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let dst: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        unsafe {
            MoveFileExW(
                PCWSTR(src.as_ptr()),
                PCWSTR(dst.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        }
        .map_err(|e| format!("Failed to finalize file '{}': {e}", path.display()))?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        fs::rename(&tmp_path, path)
            .map_err(|e| format!("Failed to finalize file '{}': {e}", path.display()))?;
    }

    guard.disarm();
    Ok(())
}

fn backup_corrupt_file(path: &Path) {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file.json");
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let seq = CORRUPT_BACKUP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut backup_path = path.with_file_name(format!("{file_name}.corrupt.{ts}.bak"));
    if backup_path.exists() {
        backup_path = path.with_file_name(format!("{file_name}.corrupt.{ts}.{seq}.bak"));
    }
    if let Err(err) = fs::copy(path, &backup_path) {
        eprintln!(
            "[Clipmaid] Failed to back up corrupt file '{}' to '{}': {err}",
            path.display(),
            backup_path.display()
        );
    } else {
        eprintln!(
            "[Clipmaid] Backed up corrupt file '{}' to '{}'",
            path.display(),
            backup_path.display()
        );
    }
}

fn load_json_or_default<T>(path: &Path, label: &str) -> T
where
    T: DeserializeOwned + Default,
{
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return T::default();
        }
        Err(err) => {
            eprintln!(
                "[Clipmaid] Failed to read {label} file '{}': {err}",
                path.display()
            );
            return T::default();
        }
    };

    if raw.trim().is_empty() {
        return T::default();
    }

    match serde_json::from_str::<T>(&raw) {
        Ok(value) => value,
        Err(err) => {
            eprintln!(
                "[Clipmaid] Failed to parse {label} JSON '{}': {err}",
                path.display()
            );
            backup_corrupt_file(path);
            T::default()
        }
    }
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value)
        .map_err(|e| format!("Failed to serialize JSON for '{}': {e}", path.display()))?;
    write_text_atomic(path, &json)
}

pub fn load_settings_from(dir: &Path) -> ClipmaidSettings {
    let path = settings_file_path_in(dir);
    let mut loaded: ClipmaidSettings = load_json_or_default(&path, "settings");
    merge_default_auto_clip_games(&mut loaded.auto_clip_config);
    loaded
}

pub fn save_settings_to(dir: &Path, settings: &ClipmaidSettings) -> Result<(), String> {
    write_json_atomic(&settings_file_path_in(dir), settings)
}

pub fn load_metadata_from(dir: &Path) -> MetadataStore {
    let path = metadata_file_path_in(dir);
    load_json_or_default(&path, "metadata")
}

pub fn save_metadata_to(dir: &Path, metadata: &MetadataStore) -> Result<(), String> {
    write_json_atomic(&metadata_file_path_in(dir), metadata)
}

pub fn load_settings() -> ClipmaidSettings {
    load_settings_from(&config_dir())
}

pub fn save_settings(settings: &ClipmaidSettings) -> Result<(), String> {
    save_settings_to(&config_dir(), settings)
}

pub fn load_metadata() -> MetadataStore {
    load_metadata_from(&config_dir())
}

pub fn save_metadata(metadata: &MetadataStore) -> Result<(), String> {
    save_metadata_to(&config_dir(), metadata)
}

pub fn load_probe_cache_from(dir: &Path) -> ProbeCacheStore {
    let path = probe_cache_file_path_in(dir);
    load_json_or_default(&path, "probe cache")
}

pub fn save_probe_cache_to(dir: &Path, cache: &ProbeCacheStore) -> Result<(), String> {
    write_json_atomic(&probe_cache_file_path_in(dir), cache)
}

pub fn load_probe_cache() -> ProbeCacheStore {
    load_probe_cache_from(&config_dir())
}

pub fn save_probe_cache(cache: &ProbeCacheStore) -> Result<(), String> {
    save_probe_cache_to(&config_dir(), cache)
}

pub fn save_editor_project_json_in(
    dir: &Path,
    project_id: &str,
    project_json: &str,
) -> Result<String, String> {
    let safe_id = sanitize_project_id(project_id)?;
    serde_json::from_str::<serde_json::Value>(project_json)
        .map_err(|e| format!("Invalid editor project JSON: {e}"))?;
    let path = dir.join(format!("{safe_id}.json"));
    write_text_atomic(&path, project_json)?;
    Ok(path.to_string_lossy().to_string())
}

pub fn load_editor_project_json_in(
    dir: &Path,
    project_id: &str,
) -> Result<Option<String>, String> {
    let safe_id = sanitize_project_id(project_id)?;
    let path = dir.join(format!("{safe_id}.json"));
    match fs::read_to_string(&path) {
        Ok(content) => Ok(Some(content)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!(
            "Failed to read editor project '{}': {err}",
            path.display()
        )),
    }
}

pub fn save_editor_project_json(project_id: &str, project_json: &str) -> Result<String, String> {
    save_editor_project_json_in(&projects_dir(), project_id, project_json)
}

pub fn load_editor_project_json(project_id: &str) -> Result<Option<String>, String> {
    load_editor_project_json_in(&projects_dir(), project_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_test_dir(suffix: &str) -> PathBuf {
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("clipmaid_settings_test_{pid}_{suffix}"));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn default_settings_have_expected_values() {
        let settings = ClipmaidSettings::default();
        assert!(!settings.clips_folder.is_empty());
        assert_eq!(settings.fps, 60);
        assert_eq!(settings.replay_buffer_seconds, 60);
        assert!(settings.auto_clip_enabled);
        assert!(settings.desktop_capture_enabled);
        assert!(settings.capture_cursor);
    }

    #[test]
    fn legacy_settings_json_deserializes_with_defaults() {
        let legacy_json = r#"{
            "clips_folder": "D:/Clips",
            "max_storage_gb": 100.0,
            "auto_delete_days": 14,
            "format": "MP4 (H.264)",
            "resolution": "1080p",
            "fps": 30,
            "encoder": "NVENC H.264",
            "auto_clip_enabled": true,
            "hotkey": "F8",
            "replay_buffer_seconds": 30
        }"#;
        let parsed: ClipmaidSettings =
            serde_json::from_str(legacy_json).expect("legacy JSON should parse");
        assert_eq!(parsed.clips_folder, "D:/Clips");
        assert!(parsed.desktop_capture_enabled);
        assert!(parsed.capture_cursor);
        assert_eq!(parsed.video_quality, "Hoch");
        assert_eq!(parsed.mic_mute_hotkey, "Alt+M");
        assert_eq!(parsed.recording_hotkey, "Alt+R");
        assert_eq!(parsed.screenshot_hotkey, "F9");
        assert_eq!(parsed.ui_theme, "arctic");
        assert_eq!(parsed.ui_font, "modern");
        assert_eq!(parsed.overlay_position, "top-right");
        assert!(parsed.sound_enabled);
        assert!(parsed.custom_clip_sound_path.is_empty());
        assert_eq!(parsed.ui_radius, "rounded");
        assert_eq!(parsed.ui_border_style, "crisp");
        assert_eq!(parsed.ui_density, "comfortable");
        assert_eq!(parsed.clip_hotkeys.len(), 3);
    }

    #[test]
    fn settings_roundtrip_in_temp_dir() {
        let dir = unique_test_dir("settings");
        let custom = ClipmaidSettings {
            clips_folder: "D:/Captures/Games".to_string(),
            max_storage_gb: 500.0,
            auto_delete_days: 14,
            resolution: "1080p".to_string(),
            fps: 120,
            encoder: "NVENC HEVC".to_string(),
            auto_clip_enabled: false,
            hotkey: "F9".to_string(),
            replay_buffer_seconds: 90,
            desktop_capture_enabled: true,
            selected_monitor_id: "monitor-1".to_string(),
            capture_cursor: false,
            video_quality: "Ultra".to_string(),
            record_microphone: true,
            game_audio_device: "speakers-1".to_string(),
            chat_audio_device: "chat-1".to_string(),
            mic_audio_device: "HyperX".to_string(),
            mic_mute_hotkey: "Alt+M".to_string(),
            desktop_capture_hotkey: "Alt+P".to_string(),
            tracked_audio_apps: vec!["Spotify".to_string(), "Discord".to_string()],
            autostart_with_windows: true,
            clip_hotkeys: vec![ClipHotkeyPreset {
                id: "c1".to_string(),
                label: "45s".to_string(),
                hotkey: "Ctrl+F7".to_string(),
                duration_sec: 45,
            }],
            recording_hotkey: "Ctrl+R".to_string(),
            screenshot_hotkey: "F10".to_string(),
            bookmark_hotkey: "Alt+B".to_string(),
            ui_theme: "cyber".to_string(),
            ui_font: "esports".to_string(),
            overlay_position: "top-left".to_string(),
            sound_enabled: false,
            custom_clip_sound_path: "D:/Sounds/clip.wav".to_string(),
            ui_radius: "pill".to_string(),
            ui_border_style: "soft".to_string(),
            ui_density: "compact".to_string(),
            auto_clip_config: AutoClipConfig::default(),
        };

        save_settings_to(&dir, &custom).expect("save_settings_to should succeed");
        let loaded = load_settings_from(&dir);
        assert_eq!(loaded, custom);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn metadata_store_roundtrip_in_temp_dir() {
        let dir = unique_test_dir("meta");
        let mut store = MetadataStore::new();
        store.insert(
            normalize_metadata_key(Path::new("D:\\Clips\\match.mp4")),
            ClipUserMetadata {
                title: Some("Clutch Play".to_string()),
                game: Some("Valorant".to_string()),
                category: Some("gaming".to_string()),
                is_favorite: true,
                trim_start_sec: Some(5.0),
                trim_end_sec: Some(25.0),
                badges: vec!["F8".to_string()],
                description: Some("Ace on A-Site".to_string()),
                aspect_ratio: Some("9:16".to_string()),
                game_volume_pct: Some(90),
                chat_volume_pct: Some(75),
                mic_volume_pct: Some(110),
                game_muted: false,
                chat_muted: false,
                mic_muted: true,
                audio_track_roles: vec!["game".to_string(), "mic".to_string()],
                track_volumes: HashMap::new(),
                track_mutes: HashMap::new(),
                bookmarks: Vec::new(),
            },
        );

        save_metadata_to(&dir, &store).expect("save_metadata_to should succeed");
        let loaded = load_metadata_from(&dir);
        assert_eq!(loaded, store);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_integer_trim_metadata_deserializes_as_float() {
        let legacy_meta = r#"{
            "d:/clips/match.mp4": {
                "trim_start_sec": 3,
                "trim_end_sec": 18
            }
        }"#;
        let parsed: MetadataStore =
            serde_json::from_str(legacy_meta).expect("legacy integer trim metadata should parse");
        let entry = parsed.get("d:/clips/match.mp4").expect("entry exists");
        assert_eq!(entry.trim_start_sec, Some(3.0));
        assert_eq!(entry.trim_end_sec, Some(18.0));
    }

    #[test]
    fn editor_project_json_roundtrip_and_sanitization() {
        let dir = unique_test_dir("projects");
        let json = r#"{"id":"proj_1","version":1,"name":"Clutch"}"#;
        let saved_path = save_editor_project_json_in(&dir, "proj_1", json)
            .expect("save_editor_project_json_in should succeed");
        assert!(Path::new(&saved_path).is_file());

        let loaded = load_editor_project_json_in(&dir, "proj_1")
            .expect("load should succeed")
            .expect("project should exist");
        assert_eq!(loaded, json);

        assert_eq!(
            load_editor_project_json_in(&dir, "missing_proj").expect("missing ok"),
            None
        );

        // Traversal characters are stripped cleanly, empty ID errors
        assert!(save_editor_project_json_in(&dir, "../../..", json).is_err());
        assert!(save_editor_project_json_in(&dir, "proj_1", "not-json").is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_clips_folder_structure_creates_subfolders_and_hides_internal_dirs() {
        let dir = unique_test_dir("folder_structure");
        let buf = dir.join(".clipmaid_buffer");
        let thumbs = dir.join(".clipmaid_thumbs");
        fs::create_dir_all(&buf).expect("create buffer dir");
        fs::create_dir_all(&thumbs).expect("create thumbs dir");

        ensure_clips_folder_structure(&dir);

        for sub in ["Clips", "Aufnahmen", "Exports", "Screenshots"] {
            assert!(dir.join(sub).is_dir(), "expected {sub} directory to exist");
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows::Win32::Storage::FileSystem::{
                GetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, INVALID_FILE_ATTRIBUTES,
            };
            use windows_core::PCWSTR;

            for p in [&buf, &thumbs] {
                let wide: Vec<u16> = p
                    .as_os_str()
                    .encode_wide()
                    .chain(std::iter::once(0))
                    .collect();
                let attrs = unsafe { GetFileAttributesW(PCWSTR(wide.as_ptr())) };
                assert_ne!(attrs, INVALID_FILE_ATTRIBUTES);
                assert_ne!(
                    attrs & FILE_ATTRIBUTE_HIDDEN.0,
                    0,
                    "expected {} to have FILE_ATTRIBUTE_HIDDEN",
                    p.display()
                );
            }
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalizes_clipmaid_folder_to_always_end_in_clipmaid() {
        assert_eq!(normalize_clipmaid_folder(r"E:\"), "E:/Clipmaid");
        assert_eq!(normalize_clipmaid_folder("E:/"), "E:/Clipmaid");
        assert_eq!(normalize_clipmaid_folder("E:"), "E:/Clipmaid");
        assert_eq!(normalize_clipmaid_folder("D:/Games"), "D:/Games/Clipmaid");
        assert_eq!(normalize_clipmaid_folder("E:/Clipmaid"), "E:/Clipmaid");
        assert_eq!(
            normalize_clipmaid_folder("C:/Users/jamie/Videos/Clipmaid/"),
            "C:/Users/jamie/Videos/Clipmaid"
        );
    }

    #[test]
    fn corrupt_json_creates_backup_and_falls_back_to_default() {
        let dir = unique_test_dir("corrupt_backup");
        fs::create_dir_all(&dir).expect("create dir");

        let settings_path = settings_file_path_in(&dir);
        fs::write(&settings_path, "{not valid json").expect("write corrupt settings");
        let loaded_settings = load_settings_from(&dir);
        assert_eq!(loaded_settings.fps, 60);

        let meta_path = metadata_file_path_in(&dir);
        fs::write(&meta_path, "[broken").expect("write corrupt metadata");
        let loaded_meta = load_metadata_from(&dir);
        assert!(loaded_meta.is_empty());

        let probe_path = probe_cache_file_path_in(&dir);
        fs::write(&probe_path, "corrupt!").expect("write corrupt probe cache");
        let loaded_probe = load_probe_cache_from(&dir);
        assert!(loaded_probe.is_empty());

        let entries: Vec<String> = fs::read_dir(&dir)
            .expect("read dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();

        assert!(
            entries
                .iter()
                .any(|n| n.starts_with("settings.json.corrupt.") && n.ends_with(".bak")),
            "expected settings corrupt backup in {entries:?}"
        );
        assert!(
            entries
                .iter()
                .any(|n| n.starts_with("metadata.json.corrupt.") && n.ends_with(".bak")),
            "expected metadata corrupt backup in {entries:?}"
        );
        assert!(
            entries
                .iter()
                .any(|n| n.starts_with("probe_cache.json.corrupt.") && n.ends_with(".bak")),
            "expected probe_cache corrupt backup in {entries:?}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_json_falls_back_without_corrupt_backup() {
        let dir = unique_test_dir("empty_json");
        fs::create_dir_all(&dir).expect("create dir");

        fs::write(settings_file_path_in(&dir), "   \n").expect("write empty settings");
        let loaded = load_settings_from(&dir);
        assert_eq!(loaded.fps, 60);

        let backups: Vec<String> = fs::read_dir(&dir)
            .expect("read dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains(".corrupt."))
            .collect();
        assert!(backups.is_empty(), "did not expect backups: {backups:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_text_atomic_cleans_up_temp_files_and_supports_concurrent_writes() {
        let dir = unique_test_dir("atomic_concurrent");
        fs::create_dir_all(&dir).expect("create dir");

        let target = dir.join("shared.json");
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let p = target.clone();
                std::thread::spawn(move || {
                    for j in 0..5 {
                        let content = format!(r#"{{"worker":{i},"iter":{j}}}"#);
                        let _ = write_text_atomic(&p, &content);
                    }
                })
            })
            .collect();

        for h in handles {
            h.join().expect("thread join");
        }

        // Write one final valid JSON value and verify it is intact and no .tmp files remain.
        write_text_atomic(&target, r#"{"final":true}"#).expect("final write");
        assert_eq!(fs::read_to_string(&target).expect("read"), r#"{"final":true}"#);

        let left_tmp: Vec<String> = fs::read_dir(&dir)
            .expect("read dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(left_tmp.is_empty(), "stale temp files left behind: {left_tmp:?}");

        // Rename onto an existing directory must fail and clean up its temp file.
        let dir_target = dir.join("target_dir");
        fs::create_dir_all(&dir_target).expect("create target dir");
        assert!(write_text_atomic(&dir_target, r#"{"fail":true}"#).is_err());

        let left_tmp_after_err: Vec<String> = fs::read_dir(&dir)
            .expect("read dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(
            left_tmp_after_err.is_empty(),
            "temp file leaked after rename error: {left_tmp_after_err:?}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalize_metadata_key_strips_verbatim_prefixes_and_folds_unicode() {
        let verbatim_local = normalize_metadata_key(Path::new(r"\\?\C:\Videos\Äpfel_Öl_Übung.mp4"));
        let normal_local = normalize_metadata_key(Path::new(r"C:\Videos\Äpfel_Öl_Übung.mp4"));
        assert_eq!(verbatim_local, normal_local);
        assert!(!verbatim_local.starts_with("//?/"));

        let verbatim_unc = normalize_metadata_key(Path::new(r"\\?\UNC\Server\Share\Clip.mp4"));
        let normal_unc = normalize_metadata_key(Path::new(r"\\Server\Share\Clip.mp4"));
        assert_eq!(verbatim_unc, normal_unc);
        assert!(verbatim_unc.starts_with("//"));

        #[cfg(target_os = "windows")]
        {
            assert_eq!(verbatim_local, "c:/videos/äpfel_öl_übung.mp4");
            assert_eq!(verbatim_unc, "//server/share/clip.mp4");
        }
    }

    #[test]
    fn sanitize_project_id_rejects_invalid_chars_and_reserved_names() {
        assert_eq!(sanitize_project_id("proj_1-abc").unwrap(), "proj_1-abc");
        assert!(sanitize_project_id("").is_err());
        assert!(sanitize_project_id("   ").is_err());
        assert!(sanitize_project_id("a/b").is_err());
        assert!(sanitize_project_id("a\\b").is_err());
        assert!(sanitize_project_id("a..b").is_err());
        assert!(sanitize_project_id("proj name").is_err());
        assert!(sanitize_project_id("proj:1").is_err());

        for reserved in [
            "CON", "con", "PRN", "AUX", "NUL", "COM1", "com9", "LPT1", "lpt9",
        ] {
            assert!(
                sanitize_project_id(reserved).is_err(),
                "expected reserved name '{reserved}' to be rejected"
            );
        }
    }
}
