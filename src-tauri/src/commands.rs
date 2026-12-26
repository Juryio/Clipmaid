use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(target_os = "windows")]
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::autoclip::AutoClipManager;
use crate::capture::{
    self, AudioAppSession, AudioDevicesSnapshot, CaptureStatus, DriveInfo, ManualRecorder,
    ManualRecordingStatus, MonitorInfo, ReplayBufferManager, ScreenshotResult,
};
use crate::ffmpeg::{
    self,
    studio_export::{
        self, FilmstripLodTile, ImportedMediaInfo, TimelineExportPayload, WaveformLodData,
    },
    ExportResult, TrimExportParams,
};
use crate::hotkeys::HotkeysManager;
use crate::notify;
use crate::settings::{
    self, ClipUserMetadata, ClipmaidSettings, MetadataStore, ProbeCacheEntry, ProbeCacheStore,
};
use crate::sound::{self, SoundKind};

#[derive(Debug, Clone, Serialize)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
    pub capture_backend: String,
    pub ffmpeg_available: bool,
    pub ffprobe_available: bool,
    pub available_encoders: Vec<String>,
}

pub struct AppState {
    pub settings: Arc<Mutex<ClipmaidSettings>>,
    pub metadata: Arc<Mutex<MetadataStore>>,
    pub probe_cache: Arc<Mutex<ProbeCacheStore>>,
    pub capture: Arc<Mutex<ReplayBufferManager>>,
    pub manual_recorder: Arc<Mutex<ManualRecorder>>,
    pub hotkeys: Arc<Mutex<HotkeysManager>>,
    pub autoclip: Arc<Mutex<AutoClipManager>>,
    pub streamdeck: Arc<Mutex<crate::streamdeck::StreamDeckServer>>,
    pub pending_bookmarks: Arc<Mutex<Vec<u64>>>,
    pub cache_dir: Arc<Mutex<PathBuf>>,
    pub allowed_media_paths: Arc<Mutex<HashSet<PathBuf>>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            settings: Arc::new(Mutex::new(settings::load_settings())),
            metadata: Arc::new(Mutex::new(settings::load_metadata())),
            probe_cache: Arc::new(Mutex::new(settings::load_probe_cache())),
            capture: Arc::new(Mutex::new(ReplayBufferManager::new())),
            manual_recorder: Arc::new(Mutex::new(ManualRecorder::new())),
            hotkeys: Arc::new(Mutex::new(HotkeysManager::new())),
            autoclip: Arc::new(Mutex::new(AutoClipManager::new())),
            streamdeck: Arc::new(Mutex::new(crate::streamdeck::StreamDeckServer::new())),
            pending_bookmarks: Arc::new(Mutex::new(Vec::new())),
            cache_dir: Arc::new(Mutex::new(
                std::env::temp_dir().join("clipmaid_editor"),
            )),
            allowed_media_paths: Arc::new(Mutex::new(HashSet::new())),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct StorageStats {
    pub folder: String,
    pub used_bytes: u64,
    pub max_bytes: u64,
    pub clip_count: usize,
    pub folder_exists: bool,
    pub disk_total_bytes: u64,
    pub disk_free_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClipRecord {
    pub id: String,
    pub file_name: String,
    pub file_path: String,
    pub thumbnail_path: Option<String>,
    pub title: String,
    pub game: String,
    pub category: String,
    pub size_bytes: u64,
    pub modified_epoch_secs: u64,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub resolution: String,
    pub fps: u32,
    pub audio_tracks: usize,
    pub is_favorite: bool,
    pub trim_start_sec: f64,
    pub trim_end_sec: f64,
    pub badges: Vec<String>,
    pub description: String,
    pub aspect_ratio: String,
    pub game_volume_pct: u32,
    pub chat_volume_pct: u32,
    pub mic_volume_pct: u32,
    pub game_muted: bool,
    pub chat_muted: bool,
    pub mic_muted: bool,
    pub audio_track_roles: Vec<String>,
    pub track_volumes: HashMap<String, u32>,
    pub track_mutes: HashMap<String, bool>,
    pub bookmarks: Vec<f64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateClipMetadataRequest {
    pub file_path: String,
    pub title: Option<String>,
    pub game: Option<String>,
    pub is_favorite: Option<bool>,
    pub trim_start_sec: Option<f64>,
    pub trim_end_sec: Option<f64>,
    pub description: Option<String>,
    pub aspect_ratio: Option<String>,
    pub game_volume_pct: Option<u32>,
    pub chat_volume_pct: Option<u32>,
    pub mic_volume_pct: Option<u32>,
    pub game_muted: Option<bool>,
    pub chat_muted: Option<bool>,
    pub mic_muted: Option<bool>,
    pub track_volumes: Option<HashMap<String, u32>>,
    pub track_mutes: Option<HashMap<String, bool>>,
    #[serde(default)]
    pub bookmarks: Option<Vec<f64>>,
}

fn default_volume_pct() -> u32 {
    100
}

fn default_one() -> f64 {
    1.0
}

fn default_zoom_pct() -> f64 {
    100.0
}

#[derive(Debug, Clone, Deserialize)]
pub struct TrimExportRequest {
    pub file_path: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub preset: String,
    #[serde(default)]
    pub aspect_ratio: String,
    pub game_volume_pct: u32,
    #[serde(default)]
    pub game_muted: bool,
    #[serde(default = "default_volume_pct")]
    pub chat_volume_pct: u32,
    #[serde(default)]
    pub chat_muted: bool,
    pub mic_volume_pct: u32,
    pub mic_muted: bool,
    #[serde(default)]
    pub track_volumes: HashMap<String, u32>,
    #[serde(default)]
    pub track_mutes: HashMap<String, bool>,
    #[serde(default)]
    pub segments: Vec<ffmpeg::ExportSegment>,
    #[serde(default)]
    pub text_overlays: Vec<ffmpeg::ExportTextOverlay>,
    #[serde(default)]
    pub filter_preset: String,
    #[serde(default)]
    pub brightness: f64,
    #[serde(default = "default_one")]
    pub contrast: f64,
    #[serde(default = "default_one")]
    pub saturation: f64,
    #[serde(default = "default_one")]
    pub speed: f64,
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    #[serde(default = "default_zoom_pct")]
    pub zoom_pct: f64,
    #[serde(default)]
    pub flip_h: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CleanupResult {
    pub deleted_count: usize,
    pub freed_bytes: u64,
}

fn is_supported_video_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "mp4" | "mkv" | "webm" | "mov"
            )
        })
        .unwrap_or(false)
}

fn classify_media_kind(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "mkv" | "webm" | "mov" => Some("video"),
        "mp3" | "wav" | "ogg" | "flac" | "m4a" | "aac" => Some("audio"),
        "png" | "jpg" | "jpeg" | "webp" => Some("image"),
        _ => None,
    }
}

fn format_resolution_label(width: u32, height: u32) -> String {
    if height > 0 {
        format!("{height}p")
    } else if width > 0 {
        format!("{width}w")
    } else {
        "—".to_string()
    }
}

fn collect_video_files(clips_dir: &Path) -> Vec<(PathBuf, bool)> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    if !clips_dir.exists() {
        return files;
    }

    let mut scan_dir = |dir: &Path, is_exported: bool| {
        if !dir.is_dir() {
            return;
        }
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && is_supported_video_file(&path) {
                    let key = settings::normalize_metadata_key(&path);
                    if seen.insert(key) {
                        files.push((path, is_exported));
                    }
                }
            }
        }
    };

    // Legacy root clips
    scan_dir(clips_dir, false);

    // Structured Clips/ and Aufnahmen/ plus 1-level <Game>/ subfolders
    for parent_name in ["Clips", "Aufnahmen"] {
        let parent = clips_dir.join(parent_name);
        if !parent.is_dir() {
            continue;
        }
        scan_dir(&parent, false);
        if let Ok(entries) = fs::read_dir(&parent) {
            for entry in entries.flatten() {
                let sub = entry.path();
                if sub.is_dir() {
                    let name = sub
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("");
                    if !name.is_empty() && !name.starts_with('.') {
                        scan_dir(&sub, false);
                    }
                }
            }
        }
    }

    // Exports (plus lowercase fallback for case-sensitive filesystems)
    scan_dir(&clips_dir.join("Exports"), true);
    scan_dir(&clips_dir.join("exports"), true);

    files
}

fn infer_game_from_path(path: &Path) -> Option<String> {
    let parent = path.parent()?;
    let grandparent = parent.parent()?;
    let gp_name = grandparent.file_name().and_then(|n| n.to_str())?;
    if !gp_name.eq_ignore_ascii_case("Clips") && !gp_name.eq_ignore_ascii_case("Aufnahmen") {
        return None;
    }
    let game = parent.file_name().and_then(|n| n.to_str())?;
    if game.is_empty() || game.starts_with('.') {
        None
    } else {
        Some(game.to_string())
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotRecord {
    pub id: String,
    pub file_name: String,
    pub file_path: String,
    pub game: String,
    pub size_bytes: u64,
    pub modified_epoch_secs: u64,
}

fn is_supported_image_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp"
            )
        })
}

fn collect_screenshot_files(clips_dir: &Path) -> Vec<(PathBuf, String)> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    let shots_root = clips_dir.join("Screenshots");
    if !shots_root.is_dir() {
        return files;
    }

    let mut scan_dir = |dir: &Path, game: &str| {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && is_supported_image_file(&path) {
                    let key = settings::normalize_metadata_key(&path);
                    if seen.insert(key) {
                        files.push((path, game.to_string()));
                    }
                }
            }
        }
    };

    // Legacy screenshots directly inside Screenshots/
    scan_dir(&shots_root, "Desktop");

    // 1-level Screenshots/<Game>/ subfolders
    if let Ok(entries) = fs::read_dir(&shots_root) {
        for entry in entries.flatten() {
            let sub = entry.path();
            if sub.is_dir() {
                let name = sub.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if !name.is_empty() && !name.starts_with('.') {
                    scan_dir(&sub, name);
                }
            }
        }
    }

    files
}

pub fn allow_clips_folder_scope(app_handle: &AppHandle, clips_folder: &str) {
    if !clips_folder.trim().is_empty() {
        let _ = app_handle
            .asset_protocol_scope()
            .allow_directory(Path::new(clips_folder), true);
    }
}

fn is_path_within_folder(candidate: &Path, folder: &Path) -> bool {
    let Ok(canon_folder) = fs::canonicalize(folder) else {
        return false;
    };
    let Ok(canon_candidate) = fs::canonicalize(candidate) else {
        return false;
    };
    canon_candidate.starts_with(&canon_folder)
}

fn validate_clip_path(file_path: &str, clips_folder: &str) -> Result<PathBuf, String> {
    let target = PathBuf::from(file_path);
    if !target.is_file() {
        return Err("Clip-Datei wurde nicht gefunden.".to_string());
    }
    if !is_path_within_folder(&target, Path::new(clips_folder)) {
        return Err(
            "Sicherheitsprüfung fehlgeschlagen: Datei liegt außerhalb des Clipping-Ordners."
                .to_string(),
        );
    }
    Ok(target)
}

fn is_unc_path(path: &Path) -> bool {
    let s = path.to_string_lossy();
    let lower = s.to_ascii_lowercase();
    lower.starts_with(r"\\?\unc\")
        || lower.starts_with("//?/unc/")
        || (s.starts_with(r"\\") && !s.starts_with(r"\\?\") && !s.starts_with(r"\\.\"))
        || (s.starts_with("//") && !s.starts_with("//?/") && !s.starts_with("//./"))
}

fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('/', "\\");
    if let Some(rest) = raw
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| raw.strip_prefix(r"\\?\unc\"))
    {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw
    }
}

fn is_supported_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "wav" | "mp3" | "ogg" | "flac" | "m4a" | "aac"
            )
        })
}

fn validate_custom_sound_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let path = PathBuf::from(trimmed);
    if is_unc_path(&path) {
        return Err("UNC-Netzwerkpfade sind für benutzerdefinierte Sounds nicht erlaubt.".to_string());
    }
    if !is_supported_audio_file(&path) {
        return Err("Nur lokale Audiodateien (wav, mp3, ogg, flac, m4a, aac) sind erlaubt.".to_string());
    }
    if !path.is_file() {
        return Err("Benutzerdefinierte Sound-Datei wurde nicht gefunden.".to_string());
    }
    let canon = fs::canonicalize(&path)
        .map_err(|_| "Benutzerdefinierte Sound-Datei konnte nicht aufgelöst werden.".to_string())?;
    if is_unc_path(&canon) {
        return Err("UNC-Netzwerkpfade sind für benutzerdefinierte Sounds nicht erlaubt.".to_string());
    }
    Ok(strip_windows_verbatim_prefix(&canon).replace('\\', "/"))
}

const MAX_OVERLAY_PNG_BYTES: usize = 16 * 1024 * 1024;
const MAX_EDITOR_PROJECT_BYTES: usize = 16 * 1024 * 1024;
const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

fn validate_png_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("PNG payload is empty".to_string());
    }
    if bytes.len() > MAX_OVERLAY_PNG_BYTES {
        return Err(format!(
            "PNG payload exceeds maximum allowed size ({MAX_OVERLAY_PNG_BYTES} bytes)"
        ));
    }
    if bytes.len() < PNG_MAGIC.len() || bytes[..PNG_MAGIC.len()] != PNG_MAGIC {
        return Err("Invalid PNG header signature".to_string());
    }
    Ok(())
}

fn validate_editor_project_json(project_json: &str) -> Result<(), String> {
    if project_json.is_empty() {
        return Err("Editor project payload is empty".to_string());
    }
    if project_json.len() > MAX_EDITOR_PROJECT_BYTES {
        return Err(format!(
            "Editor project exceeds maximum allowed size ({MAX_EDITOR_PROJECT_BYTES} bytes)"
        ));
    }
    Ok(())
}

const EDITOR_CACHE_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const EDITOR_CACHE_MAX_AGE_SECS: u64 = 14 * 86_400;
const OVERLAY_PNG_MAX_AGE_SECS: u64 = 3_600;
const CACHE_PRUNE_INTERVAL_SECS: u64 = 600;
static LAST_CACHE_PRUNE_EPOCH: AtomicU64 = AtomicU64::new(0);

fn collect_cache_files_recursive(
    root: &Path,
    dir: &Path,
    out: &mut Vec<(PathBuf, u64, SystemTime)>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if path != root {
                collect_cache_files_recursive(root, &path, out);
            }
        } else if file_type.is_file() {
            if let Ok(meta) = entry.metadata() {
                let modified = meta.modified().unwrap_or(UNIX_EPOCH);
                out.push((path, meta.len(), modified));
            }
        }
    }
}

fn remove_empty_cache_subdirs(root: &Path, dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() && !ft.is_symlink() {
            remove_empty_cache_subdirs(root, &path);
            if path != root {
                let _ = fs::remove_dir(&path);
            }
        }
    }
}

/// Prunes stale overlays, age-expired files, and enforces a bounded LRU size cap
/// on `<app_cache_dir>/clipmaid_editor`.
pub fn prune_editor_cache(
    cache_dir: &Path,
    max_bytes: u64,
    max_age_secs: u64,
    evict_all_overlays: bool,
) -> (usize, u64) {
    if !cache_dir.is_dir() {
        return (0, 0);
    }

    let now = SystemTime::now();
    let max_age = std::time::Duration::from_secs(max_age_secs);
    let overlay_max_age = std::time::Duration::from_secs(OVERLAY_PNG_MAX_AGE_SECS);
    let mut files = Vec::new();
    collect_cache_files_recursive(cache_dir, cache_dir, &mut files);

    let mut removed_count = 0usize;
    let mut freed_bytes = 0u64;
    let mut remaining = Vec::with_capacity(files.len());

    for (path, size, modified) in files {
        let age = now.duration_since(modified).unwrap_or_default();
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let in_overlays = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("overlays"));
        let is_overlay_png = (in_overlays || file_name.starts_with("overlay_"))
            && file_name.ends_with(".png");

        let should_evict = (is_overlay_png && (evict_all_overlays || age > overlay_max_age))
            || age > max_age;

        if should_evict {
            if fs::remove_file(&path).is_ok() {
                removed_count += 1;
                freed_bytes = freed_bytes.saturating_add(size);
            }
        } else {
            remaining.push((path, size, modified));
        }
    }

    let mut total_bytes: u64 = remaining.iter().map(|(_, s, _)| *s).sum();
    if total_bytes > max_bytes {
        // Oldest first (LRU eviction by modification time).
        remaining.sort_by_key(|(_, _, m)| *m);
        for (path, size, _) in remaining {
            if total_bytes <= max_bytes {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                total_bytes = total_bytes.saturating_sub(size);
                removed_count += 1;
                freed_bytes = freed_bytes.saturating_add(size);
            }
        }
    }

    remove_empty_cache_subdirs(cache_dir, cache_dir);
    (removed_count, freed_bytes)
}

fn maybe_prune_editor_cache(cache_dir: &Path) {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let last = LAST_CACHE_PRUNE_EPOCH.load(Ordering::Relaxed);
    let is_first_run = last == 0;
    if !is_first_run && now_secs.saturating_sub(last) < CACHE_PRUNE_INTERVAL_SECS {
        return;
    }
    if LAST_CACHE_PRUNE_EPOCH
        .compare_exchange(last, now_secs.max(1), Ordering::Relaxed, Ordering::Relaxed)
        .is_ok()
    {
        let _ = prune_editor_cache(
            cache_dir,
            EDITOR_CACHE_MAX_BYTES,
            EDITOR_CACHE_MAX_AGE_SECS,
            is_first_run,
        );
    }
}

pub fn validate_media_path(
    file_path: &str,
    clips_folder: &str,
    allowed_media_paths: &HashSet<PathBuf>,
    cache_dir: &Path,
) -> Result<PathBuf, String> {
    let target = PathBuf::from(file_path);
    let raw_is_unc = is_unc_path(&target);
    if !target.is_file() {
        return Err("Mediendatei wurde nicht gefunden.".to_string());
    }
    let canon_target = fs::canonicalize(&target)
        .map_err(|_| "Mediendatei konnte nicht aufgelöst werden.".to_string())?;
    let is_allowed_explicit = allowed_media_paths.contains(&canon_target);

    if (raw_is_unc || is_unc_path(&canon_target)) && !is_allowed_explicit {
        return Err(
            "Sicherheitsprüfung fehlgeschlagen: UNC-Netzwerkpfade müssen über den Dateidialog ausgewählt werden."
                .to_string(),
        );
    }

    if is_allowed_explicit
        || (!clips_folder.trim().is_empty()
            && is_path_within_folder(&canon_target, Path::new(clips_folder)))
        || is_path_within_folder(&canon_target, cache_dir)
    {
        return Ok(canon_target);
    }

    Err(
        "Sicherheitsprüfung fehlgeschlagen: Datei liegt außerhalb autorisierter Ordner."
            .to_string(),
    )
}

fn validate_state_media_path(
    file_path: &str,
    state: &State<'_, AppState>,
) -> Result<PathBuf, String> {
    let clips_folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();
    let cache_dir = state
        .cache_dir
        .lock()
        .map_err(|_| "Failed to acquire cache dir lock".to_string())?
        .clone();
    let allowed_paths = state
        .allowed_media_paths
        .lock()
        .map_err(|_| "Failed to acquire allowed media paths lock".to_string())?;
    validate_media_path(file_path, &clips_folder, &allowed_paths, &cache_dir)
}

fn register_allowed_media_path(
    path: &Path,
    app_handle: &AppHandle,
    state: &State<'_, AppState>,
) -> Result<PathBuf, String> {
    let canon = fs::canonicalize(path)
        .map_err(|e| format!("Datei '{}' konnte nicht aufgelöst werden: {e}", path.display()))?;
    if !canon.is_file() {
        return Err(format!("Datei '{}' existiert nicht.", path.display()));
    }
    {
        let mut guard = state
            .allowed_media_paths
            .lock()
            .map_err(|_| "Failed to acquire allowed media paths lock".to_string())?;
        guard.insert(canon.clone());
    }
    let _ = app_handle.asset_protocol_scope().allow_file(&canon);
    Ok(canon)
}

fn probe_media_file_info(
    path: &Path,
    meta_store: &MetadataStore,
) -> Result<ImportedMediaInfo, String> {
    let kind = classify_media_kind(path).ok_or_else(|| {
        format!(
            "Nicht unterstütztes Dateiformat: '{}'",
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("unbekannt")
        )
    })?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("media")
        .to_string();
    let file_path = path.to_string_lossy().to_string();
    let key = settings::normalize_metadata_key(path);
    let audio_track_roles = meta_store
        .get(&key)
        .map(|m| m.audio_track_roles.clone())
        .unwrap_or_default();

    if kind == "image" {
        let (width, height) = studio_export::probe_image_dimensions(path).unwrap_or((1920, 1080));
        return Ok(ImportedMediaInfo {
            file_path,
            file_name,
            kind: kind.to_string(),
            duration_sec: 5.0,
            width,
            height,
            fps: 0,
            audio_tracks: 0,
            audio_track_roles,
        });
    }

    let probe = ffmpeg::probe_video(path).unwrap_or(ffmpeg::VideoProbe {
        duration_sec: 0.0,
        width: 0,
        height: 0,
        fps: 0,
        video_codec: String::new(),
        audio_tracks: usize::from(kind == "audio"),
    });

    Ok(ImportedMediaInfo {
        file_path,
        file_name,
        kind: kind.to_string(),
        duration_sec: probe.duration_sec.max(0.0),
        width: if kind == "audio" { 0 } else { probe.width },
        height: if kind == "audio" { 0 } else { probe.height },
        fps: if kind == "audio" { 0 } else { probe.fps },
        audio_tracks: if kind == "audio" {
            probe.audio_tracks.max(1)
        } else {
            probe.audio_tracks
        },
        audio_track_roles,
    })
}

fn is_cached_asset_for_stem(file_name: &str, stem: &str) -> bool {
    let Some(rest) = file_name
        .strip_prefix(stem)
        .and_then(|s| s.strip_prefix('_'))
    else {
        return false;
    };
    let Some((size_part, after_size)) = rest.split_once('_') else {
        return false;
    };
    if size_part.is_empty() || !size_part.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let digit_len = after_size
        .bytes()
        .take_while(|b| b.is_ascii_digit())
        .count();
    if digit_len == 0 {
        return false;
    }
    let suffix = &after_size[digit_len..];
    if suffix == ".jpg" {
        return true;
    }
    if let Some(strip_rest) = suffix
        .strip_prefix("_strip_")
        .and_then(|s| s.strip_suffix(".jpg"))
    {
        return !strip_rest.is_empty() && strip_rest.bytes().all(|b| b.is_ascii_digit());
    }
    if let Some(audio_rest) = suffix
        .strip_prefix("_a")
        .and_then(|s| s.strip_suffix("_v2.m4a"))
    {
        return !audio_rest.is_empty() && audio_rest.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

fn remove_cached_thumbnails_for(video_path: &Path, thumb_dir: &Path) {
    let exact = ffmpeg::cached_thumbnail_path(video_path, thumb_dir);
    let _ = fs::remove_file(exact);

    if let Some(stem) = video_path.file_stem().and_then(|s| s.to_str()) {
        if let Ok(entries) = fs::read_dir(thumb_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if is_cached_asset_for_stem(name, stem) {
                        let _ = fs::remove_file(p);
                    }
                }
            }
        }
    }
}

fn build_clip_record(
    path: &Path,
    is_export: bool,
    thumb_dir: &Path,
    probe_enabled: bool,
    ffmpeg_enabled: bool,
    meta_store: &MetadataStore,
    probe_cache: &ProbeCacheStore,
) -> Option<(ClipRecord, Option<(String, ProbeCacheEntry)>)> {
    let file_meta = fs::metadata(path).ok()?;
    let size_bytes = file_meta.len();
    let modified_epoch_secs = file_meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let file_name = path.file_name()?.to_string_lossy().to_string();
    let default_title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Clip")
        .to_string();
    let file_path = path.to_string_lossy().to_string();

    let key = settings::normalize_metadata_key(path);
    let user_meta = meta_store.get(&key);

    let cached_probe = probe_cache
        .get(&key)
        .filter(|entry| {
            entry.size_bytes == size_bytes && entry.modified_epoch_secs == modified_epoch_secs
        })
        .map(|entry| entry.probe.clone());

    let mut new_probe_entry = None;
    let probe = if let Some(hit) = cached_probe {
        Some(hit)
    } else if probe_enabled {
        let probed = ffmpeg::probe_video(path).ok();
        if let Some(ref p) = probed {
            new_probe_entry = Some((
                key.clone(),
                ProbeCacheEntry {
                    size_bytes,
                    modified_epoch_secs,
                    probe: p.clone(),
                },
            ));
        }
        probed
    } else {
        None
    };

    let duration_sec = probe
        .as_ref()
        .map(|p| (p.duration_sec.max(0.0) * 10.0).round() / 10.0)
        .unwrap_or(0.0);
    let width = probe.as_ref().map(|p| p.width).unwrap_or(0);
    let height = probe.as_ref().map(|p| p.height).unwrap_or(0);
    let fps = probe.as_ref().map(|p| p.fps).unwrap_or(0);
    let audio_tracks = probe.as_ref().map(|p| p.audio_tracks).unwrap_or(0);

    let thumbnail_path = if ffmpeg_enabled {
        let dur_f = probe.as_ref().map(|p| p.duration_sec).unwrap_or(0.0);
        ffmpeg::generate_thumbnail(path, thumb_dir, dur_f)
            .ok()
            .map(|p| p.to_string_lossy().to_string())
    } else {
        let cached = ffmpeg::cached_thumbnail_path(path, thumb_dir);
        if cached.is_file() {
            Some(cached.to_string_lossy().to_string())
        } else {
            None
        }
    };

    let trim_start_sec = user_meta
        .and_then(|m| m.trim_start_sec)
        .unwrap_or(0.0)
        .clamp(0.0, duration_sec.max(0.0));
    let trim_end_sec = user_meta
        .and_then(|m| m.trim_end_sec)
        .filter(|&end| end > trim_start_sec && (duration_sec <= 0.0 || end <= duration_sec))
        .unwrap_or(duration_sec);

    let mut badges = user_meta.map(|m| m.badges.clone()).unwrap_or_default();
    if badges.is_empty() {
        badges.push(if is_export {
            "Export".to_string()
        } else {
            "Lokal".to_string()
        });
    }

    let record = ClipRecord {
        id: key,
        file_name,
        file_path,
        thumbnail_path,
        title: user_meta
            .and_then(|m| m.title.clone())
            .unwrap_or(default_title),
        game: user_meta.and_then(|m| m.game.clone()).unwrap_or_else(|| {
            if is_export {
                "Exportierter Clip".to_string()
            } else {
                infer_game_from_path(path).unwrap_or_else(|| "Lokaler Clip".to_string())
            }
        }),
        category: user_meta
            .and_then(|m| m.category.clone())
            .unwrap_or_else(|| "gaming".to_string()),
        size_bytes: file_meta.len(),
        modified_epoch_secs,
        duration_sec,
        width,
        height,
        resolution: format_resolution_label(width, height),
        fps,
        audio_tracks,
        is_favorite: user_meta.map(|m| m.is_favorite).unwrap_or(false),
        trim_start_sec,
        trim_end_sec,
        badges,
        description: user_meta
            .and_then(|m| m.description.clone())
            .unwrap_or_default(),
        aspect_ratio: user_meta
            .and_then(|m| m.aspect_ratio.clone())
            .unwrap_or_else(|| "original".to_string()),
        game_volume_pct: user_meta.and_then(|m| m.game_volume_pct).unwrap_or(100),
        chat_volume_pct: user_meta.and_then(|m| m.chat_volume_pct).unwrap_or(100),
        mic_volume_pct: user_meta.and_then(|m| m.mic_volume_pct).unwrap_or(100),
        game_muted: user_meta.map(|m| m.game_muted).unwrap_or(false),
        chat_muted: user_meta.map(|m| m.chat_muted).unwrap_or(false),
        mic_muted: user_meta.map(|m| m.mic_muted).unwrap_or(false),
        audio_track_roles: user_meta
            .map(|m| m.audio_track_roles.clone())
            .unwrap_or_default(),
        track_volumes: user_meta
            .map(|m| m.track_volumes.clone())
            .unwrap_or_default(),
        track_mutes: user_meta
            .map(|m| m.track_mutes.clone())
            .unwrap_or_default(),
        bookmarks: user_meta
            .map(|m| m.bookmarks.clone())
            .unwrap_or_default(),
    };

    Some((record, new_probe_entry))
}

#[tauri::command]
pub async fn get_app_info() -> Result<AppInfo, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let ffmpeg_available = ffmpeg::is_available();
        let ffprobe_available = ffmpeg::ffprobe_available();
        let available_encoders = if ffmpeg_available {
            ffmpeg::detect_hardware_encoders()
        } else {
            vec!["Software (x264)".to_string()]
        };

        AppInfo {
            name: "Clipmaid".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            platform: std::env::consts::OS.to_string(),
            capture_backend: capture::backend_name().to_string(),
            ffmpeg_available,
            ffprobe_available,
            available_encoders,
        }
    })
    .await
    .map_err(|e| format!("Failed to inspect system capabilities: {e}"))
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<ClipmaidSettings, String> {
    state
        .settings
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| "Failed to acquire settings lock".to_string())
}

fn apply_windows_autostart(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let run_key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("Failed to locate executable for autostart: {e}"))?;
            let exe_quoted = format!("\"{}\"", exe.display());
            let status = std::process::Command::new("reg")
                .args([
                    "add",
                    run_key,
                    "/v",
                    "Clipmaid",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &exe_quoted,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("Failed to update Windows autostart registry key: {e}"))?;
            if !status.success() {
                return Err("Windows-Autostart konnte nicht aktiviert werden.".to_string());
            }
        } else {
            let _ = std::process::Command::new("reg")
                .args(["delete", run_key, "/v", "Clipmaid", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
    }
    Ok(())
}

fn move_file_safe(src: &Path, dst: &Path) -> Result<PathBuf, String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            format!(
                "Zielordner '{}' konnte nicht erstellt werden: {e}",
                parent.display()
            )
        })?;
    }

    let mut target = dst.to_path_buf();
    if target.exists() {
        let stem = dst
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("file");
        let ext = dst.extension().and_then(|e| e.to_str()).unwrap_or("");
        let parent = dst.parent().unwrap_or_else(|| Path::new("."));
        let mut idx = 1u32;
        loop {
            let name = if ext.is_empty() {
                format!("{stem}_{idx}")
            } else {
                format!("{stem}_{idx}.{ext}")
            };
            let candidate = parent.join(name);
            if !candidate.exists() {
                target = candidate;
                break;
            }
            idx += 1;
        }
    }

    if fs::rename(src, &target).is_ok() {
        return Ok(target);
    }

    // Cross-drive fallback: copy, verify size, then remove source
    let src_len = fs::metadata(src)
        .map_err(|e| format!("Quelldatei '{}' nicht lesbar: {e}", src.display()))?
        .len();
    fs::copy(src, &target).map_err(|e| {
        format!(
            "Datei '{}' konnte nicht nach '{}' kopiert werden: {e}",
            src.display(),
            target.display()
        )
    })?;
    let dst_len = fs::metadata(&target)
        .map_err(|e| format!("Zieldatei '{}' nicht lesbar: {e}", target.display()))?
        .len();
    if dst_len != src_len {
        let _ = fs::remove_file(&target);
        return Err(format!(
            "Kopierprüfung fehlgeschlagen für '{}' (Größe stimmt nicht überein).",
            src.display()
        ));
    }
    fs::remove_file(src).map_err(|e| {
        format!(
            "Quelldatei '{}' konnte nach dem Kopieren nicht entfernt werden: {e}",
            src.display()
        )
    })?;
    Ok(target)
}

fn move_dir_contents(
    src_dir: &Path,
    dst_dir: &Path,
    skip_dir: &Path,
    moved_paths: &mut Vec<(PathBuf, PathBuf)>,
) -> Result<(), String> {
    if !src_dir.is_dir() {
        return Ok(());
    }
    let skip_key = settings::normalize_metadata_key(skip_dir);
    let entries = fs::read_dir(src_dir)
        .map_err(|e| format!("Ordner '{}' konnte nicht gelesen werden: {e}", src_dir.display()))?;

    for entry in entries.flatten() {
        let path = entry.path();
        if settings::normalize_metadata_key(&path) == skip_key {
            continue;
        }
        let Some(name) = path.file_name() else {
            continue;
        };
        let target = dst_dir.join(name);
        if path.is_dir() {
            fs::create_dir_all(&target).map_err(|e| {
                format!(
                    "Zielordner '{}' konnte nicht erstellt werden: {e}",
                    target.display()
                )
            })?;
            move_dir_contents(&path, &target, skip_dir, moved_paths)?;
            let _ = fs::remove_dir(&path);
        } else if path.is_file() {
            let actual_target = move_file_safe(&path, &target)?;
            moved_paths.push((path, actual_target));
        }
    }
    Ok(())
}

fn migrate_clips_folder(old_dir: &Path, new_dir: &Path) -> Result<Vec<(PathBuf, PathBuf)>, String> {
    if !old_dir.is_dir() {
        return Ok(Vec::new());
    }
    let old_key = settings::normalize_metadata_key(old_dir);
    let new_key = settings::normalize_metadata_key(new_dir);
    if old_key == new_key {
        return Ok(Vec::new());
    }

    fs::create_dir_all(new_dir).map_err(|e| {
        format!(
            "Neuer Clipmaid-Ordner '{}' konnte nicht erstellt werden: {e}",
            new_dir.display()
        )
    })?;

    let mut moved_paths = Vec::new();

    // 1. Move all Clipmaid-managed subfolders
    for sub in [
        "Clips",
        "Aufnahmen",
        "Exports",
        "exports",
        "Screenshots",
        ".clipmaid_thumbs",
    ] {
        let src_sub = old_dir.join(sub);
        if src_sub.is_dir() {
            let dst_sub = new_dir.join(sub);
            fs::create_dir_all(&dst_sub).map_err(|e| {
                format!(
                    "Zielordner '{}' konnte nicht erstellt werden: {e}",
                    dst_sub.display()
                )
            })?;
            move_dir_contents(&src_sub, &dst_sub, new_dir, &mut moved_paths)?;
            let _ = fs::remove_dir(&src_sub);
        }
    }

    // 2. Move any loose legacy video files directly inside old_dir root
    if let Ok(entries) = fs::read_dir(old_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() && is_supported_video_file(&path) {
                if let Some(name) = path.file_name() {
                    let actual_target = move_file_safe(&path, &new_dir.join(name))?;
                    moved_paths.push((path, actual_target));
                }
            }
        }
    }

    // 3. Remove temporary buffer directory (fresh buffer will live in new_dir)
    let old_buffer = old_dir.join(".clipmaid_buffer");
    if old_buffer.is_dir() {
        let _ = fs::remove_dir_all(&old_buffer);
    }

    // 4. Remove old_dir only if completely empty (never touch unrelated user files)
    let _ = fs::remove_dir(old_dir);

    Ok(moved_paths)
}

fn rewrite_store_path_prefixes(
    old_dir: &Path,
    new_dir: &Path,
    moved_paths: &[(PathBuf, PathBuf)],
    meta: &mut MetadataStore,
    probe_cache: &mut ProbeCacheStore,
) {
    let exact_map: HashMap<String, String> = moved_paths
        .iter()
        .map(|(old_p, new_p)| {
            (
                settings::normalize_metadata_key(old_p),
                settings::normalize_metadata_key(new_p),
            )
        })
        .collect();

    let old_prefix = settings::normalize_metadata_key(old_dir)
        .trim_end_matches('/')
        .to_string();
    let new_prefix = settings::normalize_metadata_key(new_dir)
        .trim_end_matches('/')
        .to_string();
    let old_with_slash = format!("{old_prefix}/");

    let map_key = |k: String| -> String {
        if let Some(new_k) = exact_map.get(&k) {
            return new_k.clone();
        }
        if !old_prefix.is_empty() && old_prefix != new_prefix {
            if let Some(rest) = k.strip_prefix(&old_with_slash) {
                return format!("{new_prefix}/{rest}");
            }
        }
        k
    };

    let old_meta = std::mem::take(meta);
    for (k, v) in old_meta {
        meta.insert(map_key(k), v);
    }

    let old_cache = std::mem::take(probe_cache);
    for (k, v) in old_cache {
        probe_cache.insert(map_key(k), v);
    }
}

#[tauri::command]
pub async fn save_settings(
    mut new_settings: ClipmaidSettings,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<ClipmaidSettings, String> {
    new_settings.clips_folder = settings::normalize_clipmaid_folder(&new_settings.clips_folder);
    new_settings.custom_clip_sound_path =
        validate_custom_sound_path(&new_settings.custom_clip_sound_path)?;
    let old_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let old_folder = old_settings.clips_folder.clone();
    let folder_changed = !old_folder.trim().is_empty()
        && settings::normalize_metadata_key(Path::new(&old_folder))
            != settings::normalize_metadata_key(Path::new(&new_settings.clips_folder))
        && Path::new(&old_folder).is_dir();

    let mut was_armed = false;
    if folder_changed {
        let capture_arc = Arc::clone(&state.capture);
        was_armed = tauri::async_runtime::spawn_blocking(move || {
            if let Ok(mut manager) = capture_arc.lock() {
                let armed = manager.status().is_armed;
                if armed {
                    manager.stop();
                }
                armed
            } else {
                false
            }
        })
        .await
        .unwrap_or(false);

        let old_path = PathBuf::from(&old_folder);
        let new_path = PathBuf::from(&new_settings.clips_folder);
        let old_for_move = old_path.clone();
        let new_for_move = new_path.clone();
        let migrate_res = tauri::async_runtime::spawn_blocking(move || {
            migrate_clips_folder(&old_for_move, &new_for_move)
        })
        .await
        .map_err(|e| format!("Fehler beim Verschieben des Ordners: {e}"))
        .and_then(|r| r);

        let moved_paths = match migrate_res {
            Ok(paths) => paths,
            Err(err) => {
                if was_armed {
                    let capture_arc = Arc::clone(&state.capture);
                    let old_for_restart = old_settings.clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        if let Ok(mut manager) = capture_arc.lock() {
                            let _ = manager.start(&old_for_restart);
                        }
                    })
                    .await;
                }
                return Err(err);
            }
        };

        let mut meta_guard = state
            .metadata
            .lock()
            .map_err(|_| "Failed to acquire metadata lock".to_string())?;
        let mut cache_guard = state
            .probe_cache
            .lock()
            .map_err(|_| "Failed to acquire probe cache lock".to_string())?;
        rewrite_store_path_prefixes(
            &old_path,
            &new_path,
            &moved_paths,
            &mut meta_guard,
            &mut cache_guard,
        );
        let _ = settings::save_metadata(&meta_guard);
        let _ = settings::save_probe_cache(&cache_guard);
    }

    settings::save_settings(&new_settings)?;
    let _ = apply_windows_autostart(new_settings.autostart_with_windows);
    {
        let mut guard = state
            .settings
            .lock()
            .map_err(|_| "Failed to acquire settings lock".to_string())?;
        *guard = new_settings.clone();
    }
    allow_clips_folder_scope(&app_handle, &new_settings.clips_folder);
    settings::ensure_clips_folder_structure(Path::new(&new_settings.clips_folder));
    if let Ok(mut hk) = state.hotkeys.lock() {
        hk.start(app_handle, &new_settings);
    }

    let capture_arc = Arc::clone(&state.capture);
    let settings_for_capture = new_settings.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(mut manager) = capture_arc.lock() {
            if was_armed {
                let _ = manager.start(&settings_for_capture);
            } else {
                let _ = manager.apply_settings(&settings_for_capture);
            }
        }
    })
    .await
    .map_err(|e| format!("Failed to apply capture settings: {e}"))?;

    Ok(new_settings)
}

#[tauri::command]
pub fn set_hotkeys_paused(
    paused: bool,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let mut hk = state
        .hotkeys
        .lock()
        .map_err(|_| "Failed to acquire hotkeys lock".to_string())?;
    if paused {
        hk.stop();
    } else {
        hk.start(app_handle, &current_settings);
    }
    Ok(())
}

#[tauri::command]
pub fn get_storage_stats(state: State<'_, AppState>) -> Result<StorageStats, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();

    let path = PathBuf::from(&current_settings.clips_folder);
    let max_bytes = (current_settings.max_storage_gb * 1_073_741_824.0) as u64;
    let (disk_free_bytes, disk_total_bytes) = capture::get_disk_space(&path).unwrap_or((0, 0));

    if !path.exists() {
        return Ok(StorageStats {
            folder: current_settings.clips_folder,
            used_bytes: 0,
            max_bytes,
            clip_count: 0,
            folder_exists: false,
            disk_total_bytes,
            disk_free_bytes,
        });
    }

    let video_files = collect_video_files(&path);
    let mut used_bytes: u64 = 0;
    let mut clip_count: usize = 0;

    for (file_path, _) in video_files {
        if let Ok(meta) = fs::metadata(&file_path) {
            used_bytes = used_bytes.saturating_add(meta.len());
            clip_count += 1;
        }
    }

    Ok(StorageStats {
        folder: current_settings.clips_folder,
        used_bytes,
        max_bytes,
        clip_count,
        folder_exists: true,
        disk_total_bytes,
        disk_free_bytes,
    })
}

#[tauri::command]
pub async fn list_monitors(
    include_previews: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Vec<MonitorInfo>, String> {
    let folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();

    let with_previews = include_previews.unwrap_or(false);

    tauri::async_runtime::spawn_blocking(move || {
        let preview_dir = if with_previews {
            Some(PathBuf::from(&folder).join(".clipmaid_thumbs"))
        } else {
            None
        };
        capture::list_monitors(preview_dir.as_deref())
    })
    .await
    .map_err(|e| format!("Failed to list monitors: {e}"))
}

#[tauri::command]
pub async fn list_audio_devices() -> Result<AudioDevicesSnapshot, String> {
    tauri::async_runtime::spawn_blocking(capture::list_audio_devices)
        .await
        .map_err(|e| format!("Failed to enumerate audio devices: {e}"))
}

#[tauri::command]
pub async fn list_audio_sessions() -> Result<Vec<AudioAppSession>, String> {
    tauri::async_runtime::spawn_blocking(capture::list_audio_sessions)
        .await
        .map_err(|e| format!("Failed to enumerate audio sessions: {e}"))
}

#[tauri::command]
pub async fn list_drives() -> Result<Vec<DriveInfo>, String> {
    tauri::async_runtime::spawn_blocking(capture::list_drives)
        .await
        .map_err(|e| format!("Failed to enumerate drives: {e}"))
}

#[tauri::command]
pub async fn pick_clips_folder(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let initial = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();

    // Run IFileOpenDialog on a dedicated STA OS thread so it never collides with
    // an existing MTA apartment on Tokio's blocking thread pool.
    let handle = std::thread::spawn(move || {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows::core::{w, PCWSTR};
            use windows::Win32::Foundation::{ERROR_CANCELLED, S_FALSE, S_OK};
            use windows::Win32::System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            };
            use windows::Win32::UI::Shell::{
                FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
                FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
            };

            struct ComGuard {
                should_uninit: bool,
            }

            impl Drop for ComGuard {
                fn drop(&mut self) {
                    if self.should_uninit {
                        unsafe {
                            CoUninitialize();
                        }
                    }
                }
            }

            unsafe {
                let hr_init = CoInitializeEx(
                    None,
                    COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
                );
                if hr_init != S_OK && hr_init != S_FALSE {
                    return Err(format!("COM-Initialisierung fehlgeschlagen: {hr_init:?}"));
                }
                let _com_guard = ComGuard {
                    should_uninit: true,
                };

                let dialog: IFileOpenDialog =
                    CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                        .map_err(|e| format!("Ordner-Dialog konnte nicht erstellt werden: {e}"))?;

                let opts = dialog
                    .GetOptions()
                    .map_err(|e| format!("Dialog-Optionen konnten nicht gelesen werden: {e}"))?;
                dialog
                    .SetOptions(
                        opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST,
                    )
                    .map_err(|e| format!("Dialog-Optionen konnten nicht gesetzt werden: {e}"))?;
                dialog
                    .SetTitle(w!("Speicherort für Clipmaid auswählen"))
                    .map_err(|e| format!("Dialog-Titel konnte nicht gesetzt werden: {e}"))?;

                let initial_win = initial.replace('/', "\\");
                if !initial_win.is_empty() && Path::new(&initial_win).is_dir() {
                    let wide: Vec<u16> = std::ffi::OsStr::new(&initial_win)
                        .encode_wide()
                        .chain(std::iter::once(0))
                        .collect();
                    if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(
                        PCWSTR(wide.as_ptr()),
                        None,
                    ) {
                        let _ = dialog.SetFolder(&item);
                    }
                }

                match dialog.Show(None) {
                    Ok(()) => {
                        let item = dialog
                            .GetResult()
                            .map_err(|e| format!("Auswahl konnte nicht gelesen werden: {e}"))?;
                        let raw_ptr = item
                            .GetDisplayName(SIGDN_FILESYSPATH)
                            .map_err(|e| format!("Ordnerpfad nicht lesbar: {e}"))?;
                        let path_str = raw_ptr.to_string().unwrap_or_default();
                        CoTaskMemFree(Some(raw_ptr.0 as *const std::ffi::c_void));
                        if path_str.trim().is_empty() {
                            Ok(None)
                        } else {
                            Ok(Some(settings::normalize_clipmaid_folder(&path_str)))
                        }
                    }
                    Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => Ok(None),
                    Err(e) => Err(format!("Ordner-Dialog Fehler: {e}")),
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = initial;
            Ok(None)
        }
    });

    tauri::async_runtime::spawn_blocking(move || {
        handle
            .join()
            .map_err(|_| "Folder picker thread panicked".to_string())?
    })
    .await
    .map_err(|e| format!("Folder picker failed: {e}"))?
}

#[tauri::command]
pub async fn pick_custom_sound_file() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            let script = "Add-Type -AssemblyName System.Windows.Forms; \
                 $dlg = New-Object System.Windows.Forms.OpenFileDialog; \
                 $dlg.Title = 'Eigenen Clip-Sound auswählen'; \
                 $dlg.Filter = 'Audio-Dateien (*.wav;*.mp3;*.ogg;*.flac;*.m4a)|*.wav;*.mp3;*.ogg;*.flac;*.m4a'; \
                 $dlg.Multiselect = $false; \
                 if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { \
                   [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
                   [Console]::Out.Write($dlg.FileName) \
                 }";
            let mut cmd = Command::new("powershell");
            ffmpeg::configure_no_window(&mut cmd);
            let out = cmd
                .args(["-NoProfile", "-STA", "-Command", script])
                .output()
                .map_err(|e| format!("Audio-Dialog konnte nicht geöffnet werden: {e}"))?;
            let chosen = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if chosen.is_empty() {
                return Ok(None);
            }

            let src = PathBuf::from(&chosen);
            let ext = src
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .filter(|e| !e.is_empty())
                .unwrap_or_else(|| "wav".to_string());
            let sounds_dir = settings::config_dir().join("sounds");
            fs::create_dir_all(&sounds_dir).map_err(|e| {
                format!(
                    "Sound-Ordner '{}' konnte nicht erstellt werden: {e}",
                    sounds_dir.display()
                )
            })?;
            let dest = sounds_dir.join(format!("custom_clip_sound.{ext}"));
            let same_file = fs::canonicalize(&src)
                .ok()
                .zip(fs::canonicalize(&dest).ok())
                .map(|(a, b)| a == b)
                .unwrap_or(false);
            if !same_file {
                fs::copy(&src, &dest).map_err(|e| {
                    format!(
                        "Sound-Datei konnte nicht nach '{}' kopiert werden: {e}",
                        dest.display()
                    )
                })?;
            }

            Ok(Some(dest.to_string_lossy().replace('\\', "/")))
        }
        #[cfg(not(target_os = "windows"))]
        {
            Ok(None)
        }
    })
    .await
    .map_err(|e| format!("Sound picker failed: {e}"))?
}

#[tauri::command]
pub async fn list_clips(state: State<'_, AppState>) -> Result<Vec<ClipRecord>, String> {
    let folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();
    let meta_store = state
        .metadata
        .lock()
        .map_err(|_| "Failed to acquire metadata lock".to_string())?
        .clone();
    let probe_cache_arc = Arc::clone(&state.probe_cache);
    let probe_cache_snapshot = probe_cache_arc
        .lock()
        .map_err(|_| "Failed to acquire probe cache lock".to_string())?
        .clone();

    tauri::async_runtime::spawn_blocking(move || {
        let clips_dir = PathBuf::from(&folder);
        if !clips_dir.exists() {
            return Vec::new();
        }

        let thumb_dir = clips_dir.join(".clipmaid_thumbs");
        let ffmpeg_enabled = ffmpeg::is_available();
        let probe_enabled = ffmpeg::ffprobe_available();
        let video_files = collect_video_files(&clips_dir);

        let mut records = Vec::with_capacity(video_files.len());
        let mut new_entries = Vec::new();

        if !video_files.is_empty() {
            let worker_count = video_files.len().min(4);
            let chunk_size = video_files.len().div_ceil(worker_count);
            let meta_ref = &meta_store;
            let cache_ref = &probe_cache_snapshot;
            let thumb_ref = &thumb_dir;

            std::thread::scope(|scope| {
                let handles: Vec<_> = video_files
                    .chunks(chunk_size)
                    .map(|chunk| {
                        scope.spawn(move || {
                            chunk
                                .iter()
                                .filter_map(|(path, is_export)| {
                                    build_clip_record(
                                        path,
                                        *is_export,
                                        thumb_ref,
                                        probe_enabled,
                                        ffmpeg_enabled,
                                        meta_ref,
                                        cache_ref,
                                    )
                                })
                                .collect::<Vec<_>>()
                        })
                    })
                    .collect();

                for handle in handles {
                    if let Ok(chunk_results) = handle.join() {
                        for (record, new_probe) in chunk_results {
                            records.push(record);
                            if let Some(entry) = new_probe {
                                new_entries.push(entry);
                            }
                        }
                    }
                }
            });
        }

        if !new_entries.is_empty() {
            if let Ok(mut guard) = probe_cache_arc.lock() {
                guard.extend(new_entries);
                let _ = settings::save_probe_cache(&guard);
            }
        }

        records.sort_by_key(|a| std::cmp::Reverse(a.modified_epoch_secs));
        records
    })
    .await
    .map_err(|e| format!("Failed to list clips: {e}"))
}

#[tauri::command]
pub fn delete_clip(file_path: String, state: State<'_, AppState>) -> Result<(), String> {
    let clips_folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();

    let clips_dir = PathBuf::from(&clips_folder);
    let target = validate_clip_path(&file_path, &clips_folder)?;
    if !is_supported_video_file(&target) {
        return Err("Nur unterstützte Videodateien dürfen gelöscht werden.".to_string());
    }

    fs::remove_file(&target).map_err(|e| format!("Clip konnte nicht gelöscht werden: {e}"))?;

    let thumb_dir = clips_dir.join(".clipmaid_thumbs");
    remove_cached_thumbnails_for(&target, &thumb_dir);

    let key = settings::normalize_metadata_key(&target);
    let mut meta_guard = state
        .metadata
        .lock()
        .map_err(|_| "Failed to acquire metadata lock".to_string())?;
    if meta_guard.remove(&key).is_some() {
        settings::save_metadata(&meta_guard)?;
    }
    if let Ok(mut cache_guard) = state.probe_cache.lock() {
        if cache_guard.remove(&key).is_some() {
            let _ = settings::save_probe_cache(&cache_guard);
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn list_screenshots(state: State<'_, AppState>) -> Result<Vec<ScreenshotRecord>, String> {
    let folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();

    tauri::async_runtime::spawn_blocking(move || {
        let clips_dir = PathBuf::from(&folder);
        if !clips_dir.exists() {
            return Vec::new();
        }
        let mut items: Vec<ScreenshotRecord> = collect_screenshot_files(&clips_dir)
            .into_iter()
            .filter_map(|(path, game)| {
                let meta = fs::metadata(&path).ok()?;
                let modified_epoch_secs = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let file_name = path.file_name()?.to_string_lossy().to_string();
                let file_path = path.to_string_lossy().to_string();
                let id = settings::normalize_metadata_key(&path);
                Some(ScreenshotRecord {
                    id,
                    file_name,
                    file_path,
                    game,
                    size_bytes: meta.len(),
                    modified_epoch_secs,
                })
            })
            .collect();
        items.sort_by_key(|a| std::cmp::Reverse(a.modified_epoch_secs));
        items
    })
    .await
    .map_err(|e| format!("Failed to list screenshots: {e}"))
}

#[tauri::command]
pub fn delete_screenshot(file_path: String, state: State<'_, AppState>) -> Result<(), String> {
    let clips_folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();
    let target = PathBuf::from(&file_path);
    if !is_path_within_folder(&target, Path::new(&clips_folder)) {
        return Err("Zugriff verweigert: Screenshot liegt außerhalb des Clips-Ordners.".to_string());
    }
    if target.is_file() {
        fs::remove_file(&target)
            .map_err(|e| format!("Screenshot konnte nicht gelöscht werden: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn update_clip_metadata(
    request: UpdateClipMetadataRequest,
    state: State<'_, AppState>,
) -> Result<ClipUserMetadata, String> {
    let clips_folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();
    let target = validate_clip_path(&request.file_path, &clips_folder)?;
    if !is_supported_video_file(&target) {
        return Err("Metadaten können nur für unterstützte Videodateien aktualisiert werden.".to_string());
    }

    if let Some(start) = request.trim_start_sec {
        if !start.is_finite() || start < 0.0 {
            return Err("Ungültiger trim_start_sec Wert.".to_string());
        }
    }
    if let Some(end) = request.trim_end_sec {
        if !end.is_finite() || end < 0.0 {
            return Err("Ungültiger trim_end_sec Wert.".to_string());
        }
    }
    if let (Some(start), Some(end)) = (request.trim_start_sec, request.trim_end_sec) {
        if end < start {
            return Err("trim_end_sec darf nicht kleiner als trim_start_sec sein.".to_string());
        }
    }

    let key = settings::normalize_metadata_key(&target);
    let mut meta_guard = state
        .metadata
        .lock()
        .map_err(|_| "Failed to acquire metadata lock".to_string())?;

    let entry = meta_guard.entry(key).or_default();

    if let Some(title) = request.title {
        let trimmed = title.trim().to_string();
        entry.title = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
    }
    if let Some(game) = request.game {
        let trimmed = game.trim().to_string();
        entry.game = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
    }
    if let Some(fav) = request.is_favorite {
        entry.is_favorite = fav;
    }
    if request.trim_start_sec.is_some() {
        entry.trim_start_sec = request.trim_start_sec;
    }
    if request.trim_end_sec.is_some() {
        entry.trim_end_sec = request.trim_end_sec;
    }
    if let Some(desc) = request.description {
        let trimmed = desc.trim().to_string();
        entry.description = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
    }
    if let Some(ratio) = request.aspect_ratio {
        entry.aspect_ratio = Some(ratio);
    }
    let has_vols = request.track_volumes.is_some();
    let has_mutes = request.track_mutes.is_some();

    if let Some(vol) = request.game_volume_pct {
        entry.game_volume_pct = Some(vol);
        if !has_vols
            && (entry.audio_track_roles.iter().any(|r| r == "game")
                || entry.track_volumes.contains_key("game"))
        {
            entry.track_volumes.insert("game".to_string(), vol);
        }
    }
    if let Some(vol) = request.chat_volume_pct {
        entry.chat_volume_pct = Some(vol);
        if !has_vols
            && (entry.audio_track_roles.iter().any(|r| r == "chat")
                || entry.track_volumes.contains_key("chat"))
        {
            entry.track_volumes.insert("chat".to_string(), vol);
        }
    }
    if let Some(vol) = request.mic_volume_pct {
        entry.mic_volume_pct = Some(vol);
        if !has_vols
            && (entry.audio_track_roles.iter().any(|r| r == "mic")
                || entry.track_volumes.contains_key("mic"))
        {
            entry.track_volumes.insert("mic".to_string(), vol);
        }
    }
    if let Some(muted) = request.game_muted {
        entry.game_muted = muted;
        if !has_mutes
            && (entry.audio_track_roles.iter().any(|r| r == "game")
                || entry.track_mutes.contains_key("game"))
        {
            entry.track_mutes.insert("game".to_string(), muted);
        }
    }
    if let Some(muted) = request.chat_muted {
        entry.chat_muted = muted;
        if !has_mutes
            && (entry.audio_track_roles.iter().any(|r| r == "chat")
                || entry.track_mutes.contains_key("chat"))
        {
            entry.track_mutes.insert("chat".to_string(), muted);
        }
    }
    if let Some(muted) = request.mic_muted {
        entry.mic_muted = muted;
        if !has_mutes
            && (entry.audio_track_roles.iter().any(|r| r == "mic")
                || entry.track_mutes.contains_key("mic"))
        {
            entry.track_mutes.insert("mic".to_string(), muted);
        }
    }
    if let Some(vols) = request.track_volumes {
        if request.game_volume_pct.is_none() {
            if let Some(&v) = vols.get("game") {
                entry.game_volume_pct = Some(v);
            }
        }
        if request.chat_volume_pct.is_none() {
            if let Some(&v) = vols.get("chat") {
                entry.chat_volume_pct = Some(v);
            }
        }
        if request.mic_volume_pct.is_none() {
            if let Some(&v) = vols.get("mic") {
                entry.mic_volume_pct = Some(v);
            }
        }
        entry.track_volumes = vols;
    }
    if let Some(mutes) = request.track_mutes {
        if request.game_muted.is_none() {
            if let Some(&m) = mutes.get("game") {
                entry.game_muted = m;
            }
        }
        if request.chat_muted.is_none() {
            if let Some(&m) = mutes.get("chat") {
                entry.chat_muted = m;
            }
        }
        if request.mic_muted.is_none() {
            if let Some(&m) = mutes.get("mic") {
                entry.mic_muted = m;
            }
        }
        entry.track_mutes = mutes;
    }
    if let Some(bookmarks) = request.bookmarks {
        let mut cleaned: Vec<f64> = bookmarks
            .into_iter()
            .filter(|t| t.is_finite() && *t >= 0.0)
            .collect();
        cleaned.sort_by(|a, b| a.total_cmp(b));
        entry.bookmarks = cleaned;
    }

    let updated = entry.clone();
    settings::save_metadata(&meta_guard)?;
    Ok(updated)
}

fn cleanup_old_clips_in(
    clips_dir: &Path,
    auto_delete_days: u32,
    meta_store: &mut MetadataStore,
    probe_cache: &mut ProbeCacheStore,
) -> (CleanupResult, Vec<String>) {
    if !clips_dir.exists() {
        return (
            CleanupResult {
                deleted_count: 0,
                freed_bytes: 0,
            },
            Vec::new(),
        );
    }

    let max_age_secs = u64::from(auto_delete_days.max(1)) * 86_400;
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let thumb_dir = clips_dir.join(".clipmaid_thumbs");
    let mut deleted_count: usize = 0;
    let mut freed_bytes: u64 = 0;
    let mut removed_keys = Vec::new();

    for (path, _) in collect_video_files(clips_dir) {
        let key = settings::normalize_metadata_key(&path);
        let is_favorite = meta_store.get(&key).map(|m| m.is_favorite).unwrap_or(false);
        if is_favorite {
            continue;
        }

        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        let modified_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(now_secs);

        if now_secs.saturating_sub(modified_secs) > max_age_secs {
            let file_len = meta.len();
            if fs::remove_file(&path).is_ok() {
                remove_cached_thumbnails_for(&path, &thumb_dir);
                deleted_count += 1;
                freed_bytes = freed_bytes.saturating_add(file_len);
                removed_keys.push(key);
            }
        }
    }

    for key in &removed_keys {
        meta_store.remove(key);
        probe_cache.remove(key);
    }

    (
        CleanupResult {
            deleted_count,
            freed_bytes,
        },
        removed_keys,
    )
}

#[tauri::command]
pub async fn cleanup_old_clips(state: State<'_, AppState>) -> Result<CleanupResult, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let meta_arc = Arc::clone(&state.metadata);
    let probe_cache_arc = Arc::clone(&state.probe_cache);

    tauri::async_runtime::spawn_blocking(move || {
        let clips_dir = PathBuf::from(&current_settings.clips_folder);
        let mut meta_snapshot = meta_arc
            .lock()
            .map_err(|_| "Failed to acquire metadata lock".to_string())?
            .clone();
        let mut dummy_cache = ProbeCacheStore::new();

        let (result, removed_keys) = cleanup_old_clips_in(
            &clips_dir,
            current_settings.auto_delete_days,
            &mut meta_snapshot,
            &mut dummy_cache,
        );

        if !removed_keys.is_empty() {
            let mut meta_guard = meta_arc
                .lock()
                .map_err(|_| "Failed to acquire metadata lock".to_string())?;
            for key in &removed_keys {
                meta_guard.remove(key);
            }
            settings::save_metadata(&meta_guard)?;

            if let Ok(mut cache_guard) = probe_cache_arc.lock() {
                for key in &removed_keys {
                    cache_guard.remove(key);
                }
                let _ = settings::save_probe_cache(&cache_guard);
            }
        }

        Ok(result)
    })
    .await
    .map_err(|e| format!("Cleanup task failed: {e}"))?
}

#[tauri::command]
pub async fn get_clip_waveform(
    file_path: String,
    bars: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<u8>, String> {
    let target = validate_state_media_path(&file_path, &state)?;
    let bar_count = bars.unwrap_or(32);

    tauri::async_runtime::spawn_blocking(move || {
        if !ffmpeg::is_available() {
            return Ok(Vec::new());
        }
        ffmpeg::extract_waveform(&target, bar_count)
    })
    .await
    .map_err(|e| format!("Waveform extraction task failed: {e}"))?
}

#[tauri::command]
pub async fn get_clip_track_waveforms(
    file_path: String,
    track_count: Option<usize>,
    bars: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<Vec<u8>>, String> {
    let target = validate_state_media_path(&file_path, &state)?;
    let count = track_count.unwrap_or(0);
    let bar_count = bars.unwrap_or(64);

    tauri::async_runtime::spawn_blocking(move || {
        if !ffmpeg::is_available() {
            return Ok(Vec::new());
        }
        ffmpeg::extract_track_waveforms(&target, count, bar_count)
    })
    .await
    .map_err(|e| format!("Track waveform extraction failed: {e}"))?
}

#[tauri::command]
pub async fn get_clip_filmstrip(
    file_path: String,
    frames: Option<usize>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let clips_folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();
    let target = validate_state_media_path(&file_path, &state)?;
    let thumb_dir = PathBuf::from(&clips_folder).join(".clipmaid_thumbs");
    let frame_count = frames.unwrap_or(10);

    tauri::async_runtime::spawn_blocking(move || {
        if !ffmpeg::is_available() {
            return Err("FFmpeg is not available".to_string());
        }
        let duration_sec = ffmpeg::probe_video(&target)
            .map(|p| p.duration_sec)
            .unwrap_or(0.0);
        ffmpeg::generate_filmstrip(&target, &thumb_dir, duration_sec, frame_count)
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Filmstrip generation task failed: {e}"))?
}

#[tauri::command]
pub async fn get_clip_audio_preview_tracks(
    file_path: String,
    track_count: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<Option<String>>, String> {
    let clips_folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();
    let target = validate_state_media_path(&file_path, &state)?;
    let cache_dir = PathBuf::from(&clips_folder).join(".clipmaid_thumbs");
    let count = track_count.unwrap_or(0);

    tauri::async_runtime::spawn_blocking(move || {
        if !ffmpeg::is_available() {
            return Ok(Vec::new());
        }
        ffmpeg::extract_audio_preview_tracks(&target, &cache_dir, count)
    })
    .await
    .map_err(|e| format!("Audio preview extraction failed: {e}"))?
}

#[tauri::command]
pub async fn capture_frame_snapshot(
    file_path: String,
    timestamp_sec: f64,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let output_dir = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();
    let target = validate_state_media_path(&file_path, &state)?;

    tauri::async_runtime::spawn_blocking(move || {
        ffmpeg::capture_frame_snapshot(&target, timestamp_sec, Path::new(&output_dir))
    })
    .await
    .map_err(|e| format!("Snapshot task failed: {e}"))?
}

#[tauri::command]
pub async fn trim_and_export_clip(
    request: TrimExportRequest,
    state: State<'_, AppState>,
) -> Result<ExportResult, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let target = validate_clip_path(&request.file_path, &current_settings.clips_folder)?;
    let key = settings::normalize_metadata_key(&target);
    let audio_track_roles = state
        .metadata
        .lock()
        .map_err(|_| "Failed to acquire metadata lock".to_string())?
        .get(&key)
        .map(|m| m.audio_track_roles.clone())
        .unwrap_or_default();

    let params = TrimExportParams {
        input_path: target,
        output_dir: PathBuf::from(&current_settings.clips_folder),
        start_sec: request.start_sec,
        end_sec: request.end_sec,
        preset: request.preset,
        aspect_ratio: if request.aspect_ratio.is_empty() {
            "original".to_string()
        } else {
            request.aspect_ratio
        },
        game_volume_pct: request.game_volume_pct,
        game_muted: request.game_muted,
        chat_volume_pct: request.chat_volume_pct,
        chat_muted: request.chat_muted,
        mic_volume_pct: request.mic_volume_pct,
        mic_muted: request.mic_muted,
        audio_track_roles,
        track_volumes: request.track_volumes,
        track_mutes: request.track_mutes,
        encoder: current_settings.encoder,
        segments: request.segments,
        text_overlays: request.text_overlays,
        filter_preset: request.filter_preset,
        brightness: request.brightness,
        contrast: request.contrast,
        saturation: request.saturation,
        speed: request.speed,
        fade_in_sec: request.fade_in_sec,
        fade_out_sec: request.fade_out_sec,
        zoom_pct: request.zoom_pct,
        flip_h: request.flip_h,
    };

    tauri::async_runtime::spawn_blocking(move || ffmpeg::trim_and_export(&params))
        .await
        .map_err(|e| format!("Export task failed: {e}"))?
}

#[tauri::command]
pub async fn start_replay_buffer(state: State<'_, AppState>) -> Result<CaptureStatus, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let capture_arc = Arc::clone(&state.capture);

    tauri::async_runtime::spawn_blocking(move || {
        let mut manager = capture_arc
            .lock()
            .map_err(|_| "Failed to acquire capture lock".to_string())?;
        manager.start(&current_settings)
    })
    .await
    .map_err(|e| format!("Failed to start replay buffer: {e}"))?
}

#[tauri::command]
pub async fn stop_replay_buffer(state: State<'_, AppState>) -> Result<CaptureStatus, String> {
    let capture_arc = Arc::clone(&state.capture);

    tauri::async_runtime::spawn_blocking(move || {
        let mut manager = capture_arc
            .lock()
            .map_err(|_| "Failed to acquire capture lock".to_string())?;
        Ok(manager.stop())
    })
    .await
    .map_err(|e| format!("Failed to stop replay buffer: {e}"))?
}

#[tauri::command]
pub async fn set_desktop_capture_mode(
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<CaptureStatus, String> {
    let updated_settings = {
        let mut guard = state
            .settings
            .lock()
            .map_err(|_| "Failed to acquire settings lock".to_string())?;
        guard.desktop_capture_enabled = enabled;
        guard.clone()
    };
    settings::save_settings(&updated_settings)?;

    let capture_arc = Arc::clone(&state.capture);
    tauri::async_runtime::spawn_blocking(move || {
        let mut manager = capture_arc
            .lock()
            .map_err(|_| "Failed to acquire capture lock".to_string())?;
        manager.set_desktop_capture(enabled, &updated_settings)
    })
    .await
    .map_err(|e| format!("Failed to update desktop capture mode: {e}"))?
}

#[tauri::command]
pub async fn toggle_mic_mute(state: State<'_, AppState>) -> Result<CaptureStatus, String> {
    let capture_arc = Arc::clone(&state.capture);
    let recorder_arc = Arc::clone(&state.manual_recorder);
    tauri::async_runtime::spawn_blocking(move || {
        let status = {
            let mut manager = capture_arc
                .lock()
                .map_err(|_| "Failed to acquire capture lock".to_string())?;
            manager.toggle_mic_mute()?
        };
        if let Ok(recorder) = recorder_arc.lock() {
            recorder.set_mic_muted(status.is_mic_muted);
        }
        Ok(status)
    })
    .await
    .map_err(|e| format!("Failed to toggle microphone mute: {e}"))?
}

pub fn extract_relative_bookmarks(
    timestamps: &[u64],
    clip_start_epoch: u64,
    clip_duration_sec: f64,
) -> Vec<f64> {
    if clip_duration_sec <= 0.0 || !clip_duration_sec.is_finite() {
        return Vec::new();
    }
    let clip_end_epoch = clip_start_epoch.saturating_add(clip_duration_sec.ceil() as u64);
    let mut rel: Vec<f64> = timestamps
        .iter()
        .copied()
        .filter(|&ts| ts >= clip_start_epoch && ts <= clip_end_epoch)
        .map(|ts| (ts - clip_start_epoch) as f64)
        .collect();
    rel.sort_by(|a, b| a.total_cmp(b));

    let mut deduped: Vec<f64> = Vec::with_capacity(rel.len());
    for t in rel {
        if deduped.last().is_none_or(|prev| (t - *prev).abs() > 0.5) {
            deduped.push(t);
        }
    }
    deduped
}

pub(crate) fn finalize_recorded_file(
    saved_path: &Path,
    clips_dir: &Path,
    game_label: String,
    category: &str,
    badge: String,
    audio_roles: Vec<String>,
    bookmarks: Vec<f64>,
    meta_arc: &Arc<Mutex<MetadataStore>>,
    probe_cache_arc: &Arc<Mutex<ProbeCacheStore>>,
) -> Result<ClipRecord, String> {
    let key = settings::normalize_metadata_key(saved_path);
    {
        let mut meta_guard = meta_arc
            .lock()
            .map_err(|_| "Failed to acquire metadata lock".to_string())?;
        meta_guard.insert(
            key,
            ClipUserMetadata {
                title: None,
                game: Some(game_label),
                category: Some(category.to_string()),
                is_favorite: false,
                trim_start_sec: None,
                trim_end_sec: None,
                badges: vec![badge],
                audio_track_roles: audio_roles,
                bookmarks,
                ..Default::default()
            },
        );
        settings::save_metadata(&meta_guard)?;
    }

    let meta_snapshot = meta_arc
        .lock()
        .map_err(|_| "Failed to acquire metadata lock".to_string())?
        .clone();
    let thumb_dir = clips_dir.join(".clipmaid_thumbs");
    let ffmpeg_enabled = ffmpeg::is_available();
    let probe_enabled = ffmpeg::ffprobe_available();
    let probe_cache_snapshot = probe_cache_arc
        .lock()
        .map_err(|_| "Failed to acquire probe cache lock".to_string())?
        .clone();

    let (record, new_probe) = build_clip_record(
        saved_path,
        false,
        &thumb_dir,
        probe_enabled,
        ffmpeg_enabled,
        &meta_snapshot,
        &probe_cache_snapshot,
    )
    .ok_or_else(|| "Gespeicherter Clip konnte nicht eingelesen werden.".to_string())?;

    if let Some((k, v)) = new_probe {
        if let Ok(mut guard) = probe_cache_arc.lock() {
            guard.insert(k, v);
            let _ = settings::save_probe_cache(&guard);
        }
    }

    Ok(record)
}

#[tauri::command]
pub async fn save_replay_clip(
    duration_sec: Option<u32>,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<ClipRecord, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let capture_arc = Arc::clone(&state.capture);
    let meta_arc = Arc::clone(&state.metadata);
    let probe_cache_arc = Arc::clone(&state.probe_cache);

    let clip_duration = duration_sec.unwrap_or(current_settings.replay_buffer_seconds);
    let clips_dir = PathBuf::from(&current_settings.clips_folder);

    // Prepare the clip snapshot on a blocking thread (fast buffer validation + manifest write)
    // so we never block a Tokio async worker on the capture mutex.
    let capture_for_prepare = Arc::clone(&capture_arc);
    let clips_dir_for_prepare = clips_dir.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let mut manager = capture_for_prepare
            .lock()
            .map_err(|_| "Failed to acquire capture lock".to_string())?;
        manager.prepare_clip_save(&clips_dir_for_prepare, clip_duration, None)
    })
    .await
    .map_err(|e| format!("Failed to prepare replay clip: {e}"))??;

    if current_settings.sound_enabled {
        sound::play_sound_with_custom(
            SoundKind::Clip,
            Some(&current_settings.custom_clip_sound_path),
        );
    }
    notify::show_overlay(
        &app_handle,
        &current_settings,
        "Clipmaid hat geclippt!",
        &format!("{}s · {} (wird gespeichert…)", clip_duration, prepared.game_name),
        "clip",
    );

    let hotkey_badge = current_settings
        .clip_hotkeys
        .iter()
        .find(|p| p.duration_sec == clip_duration)
        .map(|p| p.hotkey.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            current_settings
                .hotkey
                .split('/')
                .next()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| format!("{clip_duration}s"));

    let category = if prepared.is_game {
        "gaming"
    } else {
        "desktop"
    };
    let end_epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let start_epoch = end_epoch.saturating_sub(u64::from(clip_duration));
    let clip_bookmarks = state
        .pending_bookmarks
        .lock()
        .map(|guard| extract_relative_bookmarks(&guard, start_epoch, f64::from(clip_duration)))
        .unwrap_or_default();

    let record = tauri::async_runtime::spawn_blocking(move || {
        let saved_path = capture::ReplayBufferManager::execute_prepared_clip_save(&prepared)?;
        if let Ok(mut manager) = capture_arc.lock() {
            manager.record_saved_clip(prepared.epoch);
        }

        finalize_recorded_file(
            &saved_path,
            &clips_dir,
            prepared.game_name,
            category,
            hotkey_badge,
            prepared.audio_roles,
            clip_bookmarks,
            &meta_arc,
            &probe_cache_arc,
        )
    })
    .await
    .map_err(|e| format!("Failed to save replay clip: {e}"))??;

    Ok(record)
}

#[tauri::command]
pub async fn start_manual_recording(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<ManualRecordingStatus, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let recorder_arc = Arc::clone(&state.manual_recorder);
    let settings_for_notify = current_settings.clone();

    let status = tauri::async_runtime::spawn_blocking(move || {
        let mut recorder = recorder_arc
            .lock()
            .map_err(|_| "Failed to acquire recorder lock".to_string())?;
        recorder.start(&current_settings)
    })
    .await
    .map_err(|e| format!("Failed to start manual recording: {e}"))??;

    if settings_for_notify.sound_enabled {
        sound::play_sound(SoundKind::RecordStart);
    }
    notify::show_overlay(
        &app_handle,
        &settings_for_notify,
        "Aufnahme gestartet",
        "Durchgehende Bildschirmaufnahme läuft",
        "record_start",
    );

    Ok(status)
}

#[tauri::command]
pub async fn stop_manual_recording(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<ClipRecord, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let recorder_arc = Arc::clone(&state.manual_recorder);
    let meta_arc = Arc::clone(&state.metadata);
    let probe_cache_arc = Arc::clone(&state.probe_cache);
    let settings_for_notify = current_settings.clone();

    let pending_bookmarks_arc = Arc::clone(&state.pending_bookmarks);
    let record = tauri::async_runtime::spawn_blocking(move || {
        let clips_dir = PathBuf::from(&current_settings.clips_folder);
        let (started_at_opt, saved_path, audio_roles, game_label, is_game) = {
            let mut recorder = recorder_arc
                .lock()
                .map_err(|_| "Failed to acquire recorder lock".to_string())?;
            let started_at_opt = recorder.status().started_at_epoch_secs;
            let (saved_path, audio_roles, game_label, is_game) = recorder.stop()?;
            (started_at_opt, saved_path, audio_roles, game_label, is_game)
        };
        let end_epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let clip_bookmarks = started_at_opt
            .and_then(|start| {
                let dur = end_epoch.saturating_sub(start) as f64;
                pending_bookmarks_arc
                    .lock()
                    .ok()
                    .map(|guard| extract_relative_bookmarks(&guard, start, dur))
            })
            .unwrap_or_default();

        let category = if is_game { "gaming" } else { "desktop" };
        finalize_recorded_file(
            &saved_path,
            &clips_dir,
            game_label,
            category,
            "Aufnahme".to_string(),
            audio_roles,
            clip_bookmarks,
            &meta_arc,
            &probe_cache_arc,
        )
    })
    .await
    .map_err(|e| format!("Failed to stop manual recording: {e}"))??;

    if settings_for_notify.sound_enabled {
        sound::play_sound(SoundKind::RecordStop);
    }
    notify::show_overlay(
        &app_handle,
        &settings_for_notify,
        "Aufnahme gespeichert!",
        &format!("{} · {}", record.file_name, record.resolution),
        "record_stop",
    );

    Ok(record)
}

#[tauri::command]
pub async fn get_manual_recording_status(
    state: State<'_, AppState>,
) -> Result<ManualRecordingStatus, String> {
    let recorder_arc = Arc::clone(&state.manual_recorder);
    tauri::async_runtime::spawn_blocking(move || {
        let mut recorder = recorder_arc
            .lock()
            .map_err(|_| "Failed to acquire recorder lock".to_string())?;
        Ok(recorder.status())
    })
    .await
    .map_err(|e| format!("Failed to get manual recording status: {e}"))?
}

#[tauri::command]
pub async fn take_screenshot(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<ScreenshotResult, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let settings_for_notify = current_settings.clone();

    let result =
        tauri::async_runtime::spawn_blocking(move || capture::capture_4k_screenshot(&current_settings))
            .await
            .map_err(|e| format!("Screenshot task failed: {e}"))??;

    if settings_for_notify.sound_enabled {
        sound::play_sound(SoundKind::Screenshot);
    }
    let subtitle = if result.copied_to_clipboard {
        format!("In Zwischenablage · {}", result.file_name)
    } else {
        format!("Gespeichert · {}", result.file_name)
    };
    notify::show_overlay(
        &app_handle,
        &settings_for_notify,
        "4K Screenshot erstellt!",
        &subtitle,
        "screenshot",
    );

    Ok(result)
}

#[tauri::command]
pub fn add_bookmark(app_handle: AppHandle, state: State<'_, AppState>) -> Result<u64, String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    {
        let mut guard = state
            .pending_bookmarks
            .lock()
            .map_err(|_| "Failed to acquire bookmarks lock".to_string())?;
        guard.push(now);
        guard.retain(|ts| now.saturating_sub(*ts) <= 1200);
    }

    let current_settings = state
        .settings
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    if current_settings.sound_enabled {
        sound::play_sound(SoundKind::Screenshot);
    }
    notify::show_overlay(
        &app_handle,
        &current_settings,
        "Lesezeichen gesetzt!",
        "Highlight markiert · wird im Clip gespeichert",
        "clip",
    );
    Ok(now)
}

#[tauri::command]
pub async fn copy_file_to_clipboard(
    file_path: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let validated = validate_state_media_path(&file_path, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            use std::process::Stdio;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let clean_path = strip_windows_verbatim_prefix(&validated);
            let ps_script = "Add-Type -AssemblyName System.Windows.Forms; $list = New-Object System.Collections.Specialized.StringCollection; [void]$list.Add($env:CLIPMAID_CLIP_FILE); [System.Windows.Forms.Clipboard]::SetFileDropList($list)";
            let status = Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", ps_script])
                .env("CLIPMAID_CLIP_FILE", &clean_path)
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            Ok(status.is_ok_and(|s| s.success()))
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = validated;
            Ok(false)
        }
    })
    .await
    .map_err(|e| format!("Failed to copy file to clipboard: {e}"))?
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub release_notes: String,
}

const GITHUB_REPO_PREFIX: &str = "https://github.com/Juryio/Clipmaid/";
const GITHUB_RELEASES_FALLBACK: &str = "https://github.com/Juryio/Clipmaid/releases";
const GITHUB_LATEST_RELEASE_API: &str = "https://api.github.com/repos/Juryio/Clipmaid/releases/latest";

fn parse_semver_triplet(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next().unwrap_or(trimmed);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver_triplet(current), parse_semver_triplet(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => false,
    }
}

fn validate_release_url(url: &str) -> Result<(), String> {
    if !url.starts_with(GITHUB_REPO_PREFIX)
        || url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\')
        || url.contains("..")
    {
        return Err("Ungültige Release-URL.".to_string());
    }
    Ok(())
}

pub fn parse_github_release_json(body: &str, current_version: &str) -> Result<UpdateCheckResult, String> {
    let val: serde_json::Value =
        serde_json::from_str(body).map_err(|e| format!("Invalid GitHub release JSON: {e}"))?;
    let raw_tag = val
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing tag_name in release response".to_string())?;
    let latest_version = raw_tag.trim().trim_start_matches(['v', 'V']).to_string();
    let raw_url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let release_url = if validate_release_url(raw_url).is_ok() {
        raw_url.to_string()
    } else {
        GITHUB_RELEASES_FALLBACK.to_string()
    };
    let release_notes: String = val
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(600)
        .collect();

    Ok(UpdateCheckResult {
        current_version: current_version.to_string(),
        update_available: is_newer_version(current_version, &latest_version),
        latest_version,
        release_url,
        release_notes,
    })
}

fn no_update_fallback(current_version: &str) -> UpdateCheckResult {
    UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: current_version.to_string(),
        update_available: false,
        release_url: GITHUB_RELEASES_FALLBACK.to_string(),
        release_notes: String::new(),
    }
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let curl_bin = if cfg!(target_os = "windows") {
            "curl.exe"
        } else {
            "curl"
        };
        let mut cmd = std::process::Command::new(curl_bin);
        cmd.args([
            "-fsSL",
            "--max-time",
            "6",
            "-H",
            "Accept: application/vnd.github+json",
            "-H",
            "User-Agent: Clipmaid",
            GITHUB_LATEST_RELEASE_API,
        ]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let Ok(output) = cmd.output() else {
            return no_update_fallback(&current);
        };
        if !output.status.success() {
            return no_update_fallback(&current);
        }
        let body = String::from_utf8_lossy(&output.stdout);
        parse_github_release_json(&body, &current).unwrap_or_else(|_| no_update_fallback(&current))
    })
    .await
    .map_err(|e| format!("Update check task failed: {e}"))
}

#[tauri::command]
pub fn open_release_url(url: String) -> Result<(), String> {
    validate_release_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("explorer")
            .arg(&url)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Link konnte nicht geöffnet werden: {e}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = url;
    }
    Ok(())
}

#[tauri::command]
pub fn install_gsi_config(
    game_id: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let port = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .auto_clip_config
        .gsi_port;
    crate::autoclip::install_gsi_config(&game_id, port)
}

#[tauri::command]
pub fn test_auto_clip(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    if current_settings.sound_enabled {
        sound::play_sound_with_custom(
            SoundKind::Clip,
            Some(&current_settings.custom_clip_sound_path),
        );
    }
    notify::show_overlay(
        &app_handle,
        &current_settings,
        "Auto-Clip ausgelöst!",
        "Test · Counter-Strike 2 · Triple Kill",
        "clip",
    );
    Ok("Auto-Clip Test-Benachrichtigung angezeigt.".to_string())
}

#[tauri::command]
pub fn test_notification_overlay(app_handle: AppHandle, state: State<'_, AppState>) {
    let current_settings = state
        .settings
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    if current_settings.sound_enabled {
        sound::play_sound_with_custom(
            SoundKind::Clip,
            Some(&current_settings.custom_clip_sound_path),
        );
    }
    notify::show_overlay(
        &app_handle,
        &current_settings,
        "Clipmaid hat geclippt!",
        "Test-Benachrichtigung & Sound aktiv",
        "clip",
    );
}

#[tauri::command]
pub async fn get_capture_status(state: State<'_, AppState>) -> Result<CaptureStatus, String> {
    let capture_arc = Arc::clone(&state.capture);
    tauri::async_runtime::spawn_blocking(move || {
        let mut manager = capture_arc
            .lock()
            .map_err(|_| "Failed to acquire capture lock".to_string())?;
        Ok(manager.status())
    })
    .await
    .map_err(|e| format!("Failed to get capture status: {e}"))?
}

#[tauri::command]
pub fn open_clips_folder(state: State<'_, AppState>) -> Result<String, String> {
    let folder = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clips_folder
        .clone();

    let path = PathBuf::from(&folder);
    if !path.exists() {
        fs::create_dir_all(&path)
            .map_err(|e| format!("Failed to create clips folder '{folder}': {e}"))?;
    }
    settings::ensure_clips_folder_structure(&path);

    #[cfg(target_os = "windows")]
    {
        let win_path = path.to_string_lossy().replace('/', "\\");
        let clean_path = win_path.strip_prefix(r"\\?\").unwrap_or(&win_path);
        Command::new("explorer")
            .arg(clean_path)
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        Ok(folder)
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(folder)
    }
}

#[tauri::command]
pub fn reveal_file(file_path: String, state: State<'_, AppState>) -> Result<(), String> {
    let target = validate_state_media_path(&file_path, &state)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        let win_path = target.to_string_lossy().replace('/', "\\");
        let clean_path = win_path.strip_prefix(r"\\?\").unwrap_or(&win_path);
        Command::new("explorer")
            .raw_arg(format!("/select,\"{clean_path}\""))
            .spawn()
            .map_err(|e| format!("Explorer konnte nicht geöffnet werden: {e}"))?;
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = target;
        Ok(())
    }
}

static OVERLAY_PNG_SEQ: AtomicU64 = AtomicU64::new(1);

#[tauri::command]
pub async fn pick_media_files(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<ImportedMediaInfo>, String> {
    let raw_paths = tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        {
            let script = "Add-Type -AssemblyName System.Windows.Forms; \
                 $dlg = New-Object System.Windows.Forms.OpenFileDialog; \
                 $dlg.Title = 'Medien für Clipmaid Studio importieren'; \
                 $dlg.Filter = 'Mediendateien (*.mp4;*.mkv;*.webm;*.mov;*.mp3;*.wav;*.ogg;*.flac;*.m4a;*.aac;*.png;*.jpg;*.jpeg;*.webp)|*.mp4;*.mkv;*.webm;*.mov;*.mp3;*.wav;*.ogg;*.flac;*.m4a;*.aac;*.png;*.jpg;*.jpeg;*.webp'; \
                 $dlg.Multiselect = $true; \
                 if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { \
                   [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
                   foreach ($f in $dlg.FileNames) { [Console]::Out.WriteLine($f) } \
                 }";
            let mut cmd = Command::new("powershell");
            ffmpeg::configure_no_window(&mut cmd);
            let out = cmd
                .args(["-NoProfile", "-STA", "-Command", script])
                .output()
                .map_err(|e| format!("Medien-Dialog konnte nicht geöffnet werden: {e}"))?;
            let text = String::from_utf8_lossy(&out.stdout);
            Ok::<Vec<String>, String>(
                text.lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect(),
            )
        }
        #[cfg(not(target_os = "windows"))]
        {
            Ok::<Vec<String>, String>(Vec::new())
        }
    })
    .await
    .map_err(|e| format!("Media picker failed: {e}"))??;

    if raw_paths.is_empty() {
        return Ok(Vec::new());
    }

    let mut canon_paths = Vec::with_capacity(raw_paths.len());
    for raw in raw_paths {
        if let Ok(canon) = register_allowed_media_path(Path::new(&raw), &app_handle, &state) {
            canon_paths.push(canon);
        }
    }

    let meta_snapshot = state
        .metadata
        .lock()
        .map_err(|_| "Failed to acquire metadata lock".to_string())?
        .clone();

    tauri::async_runtime::spawn_blocking(move || {
        let mut results = Vec::with_capacity(canon_paths.len());
        for path in canon_paths {
            if let Ok(info) = probe_media_file_info(&path, &meta_snapshot) {
                results.push(info);
            }
        }
        Ok(results)
    })
    .await
    .map_err(|e| format!("Failed to probe selected media files: {e}"))?
}

#[tauri::command]
pub async fn probe_media_asset(
    file_path: String,
    state: State<'_, AppState>,
) -> Result<ImportedMediaInfo, String> {
    let raw = PathBuf::from(&file_path);
    if classify_media_kind(&raw).is_none() {
        return Err("Nicht unterstütztes Medienformat.".to_string());
    }
    let canon = validate_state_media_path(&file_path, &state)?;
    let meta_snapshot = state
        .metadata
        .lock()
        .map_err(|_| "Failed to acquire metadata lock".to_string())?
        .clone();

    tauri::async_runtime::spawn_blocking(move || probe_media_file_info(&canon, &meta_snapshot))
        .await
        .map_err(|e| format!("Media probe task failed: {e}"))?
}

#[tauri::command]
pub async fn get_clip_filmstrip_lod(
    file_path: String,
    interval_sec: f64,
    timestamp_sec: f64,
    state: State<'_, AppState>,
) -> Result<FilmstripLodTile, String> {
    let target = validate_state_media_path(&file_path, &state)?;
    let cache_dir = state
        .cache_dir
        .lock()
        .map_err(|_| "Failed to acquire cache dir lock".to_string())?
        .clone();

    tauri::async_runtime::spawn_blocking(move || {
        maybe_prune_editor_cache(&cache_dir);
        studio_export::generate_filmstrip_lod_tile(&target, &cache_dir, interval_sec, timestamp_sec)
    })
    .await
    .map_err(|e| format!("Filmstrip LOD task failed: {e}"))?
}

#[tauri::command]
pub async fn get_clip_waveform_lod(
    file_path: String,
    stream_index: Option<usize>,
    samples_per_peak: Option<usize>,
    state: State<'_, AppState>,
) -> Result<WaveformLodData, String> {
    let target = validate_state_media_path(&file_path, &state)?;
    let cache_dir = state
        .cache_dir
        .lock()
        .map_err(|_| "Failed to acquire cache dir lock".to_string())?
        .clone();
    let s_idx = stream_index.unwrap_or(0);
    let spp = samples_per_peak.unwrap_or(256);

    tauri::async_runtime::spawn_blocking(move || {
        maybe_prune_editor_cache(&cache_dir);
        studio_export::extract_waveform_lod_peaks(&target, &cache_dir, s_idx, spp)
    })
    .await
    .map_err(|e| format!("Waveform LOD task failed: {e}"))?
}

#[tauri::command]
pub async fn generate_reversed_proxy(
    file_path: String,
    start_sec: f64,
    end_sec: f64,
    include_audio: Option<bool>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let target = validate_state_media_path(&file_path, &state)?;
    let cache_dir = state
        .cache_dir
        .lock()
        .map_err(|_| "Failed to acquire cache dir lock".to_string())?
        .clone();
    let with_audio = include_audio.unwrap_or(true);

    tauri::async_runtime::spawn_blocking(move || {
        maybe_prune_editor_cache(&cache_dir);
        studio_export::generate_reversed_proxy(&target, &cache_dir, start_sec, end_sec, with_audio)
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Reverse proxy task failed: {e}"))?
}

#[tauri::command]
pub async fn write_temp_overlay_png(
    file_name_hint: String,
    png_bytes: Vec<u8>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    validate_png_bytes(&png_bytes)?;
    let cache_dir = state
        .cache_dir
        .lock()
        .map_err(|_| "Failed to acquire cache dir lock".to_string())?
        .clone();

    tauri::async_runtime::spawn_blocking(move || {
        maybe_prune_editor_cache(&cache_dir);
        let overlay_dir = cache_dir.join("overlays");
        fs::create_dir_all(&overlay_dir)
            .map_err(|e| format!("Failed to create overlay cache dir: {e}"))?;
        let clean_hint: String = file_name_hint
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(32)
            .collect();
        let stem = if clean_hint.is_empty() {
            "txt"
        } else {
            clean_hint.as_str()
        };
        let seq = OVERLAY_PNG_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = overlay_dir.join(format!("tmp_{stem}_{}_{}.png", std::process::id(), seq));
        fs::write(&path, &png_bytes)
            .map_err(|e| format!("Failed to write temp overlay PNG: {e}"))?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Overlay write task failed: {e}"))?
}

#[tauri::command]
pub async fn export_timeline_project(
    mut payload: TimelineExportPayload,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<ExportResult, String> {
    let current_settings = state
        .settings
        .lock()
        .map_err(|_| "Failed to acquire settings lock".to_string())?
        .clone();
    let cache_dir = state
        .cache_dir
        .lock()
        .map_err(|_| "Failed to acquire cache dir lock".to_string())?
        .clone();
    let allowed_paths = state
        .allowed_media_paths
        .lock()
        .map_err(|_| "Failed to acquire allowed media paths lock".to_string())?
        .clone();

    for input in &mut payload.inputs {
        let validated = validate_media_path(
            &input.file_path,
            &current_settings.clips_folder,
            &allowed_paths,
            &cache_dir,
        )?;
        input.file_path = validated.to_string_lossy().to_string();
    }
    for clip in &mut payload.clips {
        if let Some(png) = &clip.raster_png_path {
            let validated = validate_media_path(
                png,
                &current_settings.clips_folder,
                &allowed_paths,
                &cache_dir,
            )?;
            clip.raster_png_path = Some(validated.to_string_lossy().to_string());
        }
    }

    let output_dir = PathBuf::from(&current_settings.clips_folder);
    let encoder = current_settings.encoder.clone();
    let emitter = app_handle.clone();

    tauri::async_runtime::spawn_blocking(move || {
        studio_export::export_timeline_with_progress(
            &payload,
            &output_dir,
            &encoder,
            &cache_dir,
            |progress| {
                let _ = emitter.emit("clipmaid://export-progress", progress);
            },
        )
    })
    .await
    .map_err(|e| format!("Studio export task failed: {e}"))?
}

#[tauri::command]
pub async fn save_editor_project(
    project_id: String,
    project_json: String,
) -> Result<String, String> {
    validate_editor_project_json(&project_json)?;
    tauri::async_runtime::spawn_blocking(move || {
        settings::save_editor_project_json(&project_id, &project_json)
    })
    .await
    .map_err(|e| format!("Save editor project failed: {e}"))?
}

#[tauri::command]
pub async fn load_editor_project(project_id: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || settings::load_editor_project_json(&project_id))
        .await
        .map_err(|e| format!("Load editor project failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_supported_video_extensions() {
        assert!(is_supported_video_file(Path::new("highlight.mp4")));
        assert!(is_supported_video_file(Path::new("match.MKV")));
        assert!(is_supported_video_file(Path::new("clip.webm")));
        assert!(!is_supported_video_file(Path::new("notes.txt")));
    }

    #[test]
    fn formats_resolution_labels_cleanly() {
        assert_eq!(format_resolution_label(2560, 1440), "1440p");
        assert_eq!(format_resolution_label(1920, 1080), "1080p");
        assert_eq!(format_resolution_label(0, 0), "—");
    }

    #[test]
    fn is_path_within_folder_rejects_outside_and_traversal_paths() {
        let pid = std::process::id();
        let root = std::env::temp_dir().join(format!("clipmaid_path_test_{pid}"));
        let clips_dir = root.join("clips");
        let outside_dir = root.join("outside");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(clips_dir.join("exports")).expect("create clips/exports");
        fs::create_dir_all(&outside_dir).expect("create outside");

        let valid_clip = clips_dir.join("match.mp4");
        let valid_export = clips_dir.join("exports").join("export.mp4");
        let outside_file = outside_dir.join("secret.mp4");
        fs::write(&valid_clip, b"ok").expect("write valid_clip");
        fs::write(&valid_export, b"ok").expect("write valid_export");
        fs::write(&outside_file, b"no").expect("write outside_file");

        assert!(is_path_within_folder(&valid_clip, &clips_dir));
        assert!(is_path_within_folder(&valid_export, &clips_dir));
        assert!(!is_path_within_folder(&outside_file, &clips_dir));

        let traversal = clips_dir.join("..").join("outside").join("secret.mp4");
        assert!(!is_path_within_folder(&traversal, &clips_dir));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn collect_video_files_scans_structured_subfolders_without_duplicates() {
        let pid = std::process::id();
        let clips_dir = std::env::temp_dir().join(format!("clipmaid_folders_test_{pid}"));
        let _ = fs::remove_dir_all(&clips_dir);

        for sub in [
            "Clips/Farming Simulator 25",
            "Aufnahmen/REPO",
            "Exports",
            ".clipmaid_buffer",
            ".clipmaid_thumbs",
            "Screenshots/Farming Simulator 25",
            "Screenshots/REPO",
        ] {
            fs::create_dir_all(clips_dir.join(sub)).expect("create subfolder");
        }

        fs::write(clips_dir.join("legacy.mp4"), b"1").expect("write legacy");
        fs::write(clips_dir.join("Clips").join("replay.mp4"), b"2").expect("write replay");
        fs::write(
            clips_dir
                .join("Clips")
                .join("Farming Simulator 25")
                .join("Farming Simulator 25_001.mp4"),
            b"2b",
        )
        .expect("write fs25 clip");
        fs::write(
            clips_dir
                .join("Aufnahmen")
                .join("REPO")
                .join("REPO_001.mp4"),
            b"3",
        )
        .expect("write manual");
        fs::write(clips_dir.join("Exports").join("edited.mp4"), b"4").expect("write export");
        fs::write(clips_dir.join(".clipmaid_buffer").join("seg.mp4"), b"5").expect("write buf");
        fs::write(clips_dir.join(".clipmaid_thumbs").join("thumb.mp4"), b"6")
            .expect("write thumb");

        let mut found: Vec<(String, bool)> = collect_video_files(&clips_dir)
            .into_iter()
            .map(|(p, exported)| {
                let name = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                (name, exported)
            })
            .collect();
        found.sort();

        assert_eq!(
            found,
            vec![
                ("Farming Simulator 25_001.mp4".to_string(), false),
                ("REPO_001.mp4".to_string(), false),
                ("edited.mp4".to_string(), true),
                ("legacy.mp4".to_string(), false),
                ("replay.mp4".to_string(), false),
            ]
        );

        assert_eq!(
            infer_game_from_path(
                &clips_dir
                    .join("Clips")
                    .join("Farming Simulator 25")
                    .join("Farming Simulator 25_001.mp4")
            ),
            Some("Farming Simulator 25".to_string())
        );

        fs::write(clips_dir.join("Screenshots").join("legacy.png"), b"p1").expect("write s1");
        fs::write(
            clips_dir
                .join("Screenshots")
                .join("Farming Simulator 25")
                .join("Farming Simulator 25_001.png"),
            b"p2",
        )
        .expect("write s2");
        fs::write(
            clips_dir
                .join("Screenshots")
                .join("REPO")
                .join("REPO_001.png"),
            b"p3",
        )
        .expect("write s3");
        let mut shots: Vec<(String, String)> = collect_screenshot_files(&clips_dir)
            .into_iter()
            .map(|(p, game)| {
                (
                    p.file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_string(),
                    game,
                )
            })
            .collect();
        shots.sort();
        assert_eq!(
            shots,
            vec![
                (
                    "Farming Simulator 25_001.png".to_string(),
                    "Farming Simulator 25".to_string()
                ),
                ("REPO_001.png".to_string(), "REPO".to_string()),
                ("legacy.png".to_string(), "Desktop".to_string()),
            ]
        );

        let _ = fs::remove_dir_all(&clips_dir);
    }

    #[test]
    fn migrate_clips_folder_moves_all_media_and_rewrites_metadata() {
        let pid = std::process::id();
        let root = std::env::temp_dir().join(format!("clipmaid_migrate_test_{pid}"));
        let old_dir = root.join("old").join("Clipmaid");
        let new_dir = root.join("new").join("Clipmaid");
        let _ = fs::remove_dir_all(&root);

        fs::create_dir_all(old_dir.join("Clips").join("REPO")).expect("create Clips/REPO");
        fs::create_dir_all(old_dir.join("Screenshots").join("REPO"))
            .expect("create Screenshots/REPO");
        fs::create_dir_all(old_dir.join("Exports")).expect("create Exports");
        fs::create_dir_all(old_dir.join(".clipmaid_buffer")).expect("create buffer");

        let old_clip = old_dir.join("Clips").join("REPO").join("REPO_001.mp4");
        let old_shot = old_dir.join("Screenshots").join("REPO").join("REPO_001.png");
        let old_exp = old_dir.join("Exports").join("exp.mp4");
        let old_legacy = old_dir.join("legacy.mp4");
        fs::write(&old_clip, b"clip-data").expect("write clip");
        fs::write(&old_shot, b"shot-data").expect("write shot");
        fs::write(&old_exp, b"exp-data").expect("write exp");
        fs::write(&old_legacy, b"legacy-data").expect("write legacy");
        fs::write(old_dir.join(".clipmaid_buffer").join("seg.ts"), b"tmp").expect("write buf");

        let moved = migrate_clips_folder(&old_dir, &new_dir).expect("migrate should succeed");
        assert_eq!(moved.len(), 4);
        assert!(new_dir
            .join("Clips")
            .join("REPO")
            .join("REPO_001.mp4")
            .is_file());
        assert!(new_dir
            .join("Screenshots")
            .join("REPO")
            .join("REPO_001.png")
            .is_file());
        assert!(new_dir.join("Exports").join("exp.mp4").is_file());
        assert!(new_dir.join("legacy.mp4").is_file());
        assert!(!old_dir.exists(), "empty source dir should be removed");

        let mut meta = MetadataStore::new();
        let mut cache = ProbeCacheStore::new();
        let old_key = settings::normalize_metadata_key(&old_clip);
        let new_key =
            settings::normalize_metadata_key(&new_dir.join("Clips").join("REPO").join("REPO_001.mp4"));
        meta.insert(old_key.clone(), ClipUserMetadata::default());
        cache.insert(
            old_key,
            ProbeCacheEntry {
                size_bytes: 9,
                modified_epoch_secs: 1,
                probe: ffmpeg::VideoProbe {
                    duration_sec: 1.0,
                    width: 1920,
                    height: 1080,
                    fps: 60,
                    audio_tracks: 1,
                    video_codec: "h264".to_string(),
                },
            },
        );
        rewrite_store_path_prefixes(&old_dir, &new_dir, &moved, &mut meta, &mut cache);
        assert!(meta.contains_key(&new_key));
        assert!(cache.contains_key(&new_key));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migrate_clips_folder_preserves_metadata_on_collision_rename() {
        let pid = std::process::id();
        let root = std::env::temp_dir().join(format!("clipmaid_migrate_collision_{pid}"));
        let old_dir = root.join("old");
        let new_dir = root.join("new");
        let _ = fs::remove_dir_all(&root);

        fs::create_dir_all(old_dir.join("Clips")).expect("create old Clips");
        fs::create_dir_all(new_dir.join("Clips")).expect("create new Clips");
        let old_clip = old_dir.join("Clips").join("match.mp4");
        let existing = new_dir.join("Clips").join("match.mp4");
        fs::write(&old_clip, b"old-data").expect("write old");
        fs::write(&existing, b"existing-data").expect("write existing");

        let moved = migrate_clips_folder(&old_dir, &new_dir).expect("migrate should succeed");
        assert_eq!(moved.len(), 1);
        let renamed_target = new_dir.join("Clips").join("match_1.mp4");
        assert!(renamed_target.is_file());

        let mut meta = MetadataStore::new();
        let mut cache = ProbeCacheStore::new();
        let old_key = settings::normalize_metadata_key(&old_clip);
        let renamed_key = settings::normalize_metadata_key(&renamed_target);
        meta.insert(
            old_key,
            ClipUserMetadata {
                is_favorite: true,
                ..Default::default()
            },
        );
        rewrite_store_path_prefixes(&old_dir, &new_dir, &moved, &mut meta, &mut cache);
        assert!(meta.get(&renamed_key).is_some_and(|m| m.is_favorite));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cleanup_old_clips_preserves_favorites_and_recent_files() {
        let pid = std::process::id();
        let clips_dir = std::env::temp_dir().join(format!("clipmaid_cleanup_test_{pid}"));
        let _ = fs::remove_dir_all(&clips_dir);
        fs::create_dir_all(&clips_dir).expect("create clips_dir");

        let old_clip = clips_dir.join("old_non_fav.mp4");
        let old_fav = clips_dir.join("old_fav.mp4");
        let recent_clip = clips_dir.join("recent.mp4");
        fs::write(&old_clip, vec![1u8; 1024]).expect("write old_clip");
        fs::write(&old_fav, vec![2u8; 2048]).expect("write old_fav");
        fs::write(&recent_clip, vec![3u8; 512]).expect("write recent_clip");

        let old_time = SystemTime::now() - std::time::Duration::from_secs(40 * 86_400);
        fs::OpenOptions::new()
            .write(true)
            .open(&old_clip)
            .expect("open old_clip")
            .set_modified(old_time)
            .expect("backdate old_clip");
        fs::OpenOptions::new()
            .write(true)
            .open(&old_fav)
            .expect("open old_fav")
            .set_modified(old_time)
            .expect("backdate old_fav");

        let mut meta_store = MetadataStore::new();
        let old_key = settings::normalize_metadata_key(&old_clip);
        let fav_key = settings::normalize_metadata_key(&old_fav);
        meta_store.insert(old_key.clone(), ClipUserMetadata::default());
        meta_store.insert(
            fav_key.clone(),
            ClipUserMetadata {
                is_favorite: true,
                ..Default::default()
            },
        );

        let mut probe_cache = ProbeCacheStore::new();
        let dummy_probe = crate::ffmpeg::VideoProbe {
            duration_sec: 10.0,
            width: 1920,
            height: 1080,
            fps: 60,
            video_codec: "h264".to_string(),
            audio_tracks: 1,
        };
        probe_cache.insert(
            old_key.clone(),
            ProbeCacheEntry {
                size_bytes: 1024,
                modified_epoch_secs: 1,
                probe: dummy_probe.clone(),
            },
        );
        probe_cache.insert(
            fav_key.clone(),
            ProbeCacheEntry {
                size_bytes: 2048,
                modified_epoch_secs: 1,
                probe: dummy_probe,
            },
        );

        let (result, removed_keys) =
            cleanup_old_clips_in(&clips_dir, 30, &mut meta_store, &mut probe_cache);

        assert_eq!(result.deleted_count, 1);
        assert_eq!(result.freed_bytes, 1024);
        assert_eq!(removed_keys, vec![old_key.clone()]);
        assert!(!old_clip.exists());
        assert!(old_fav.exists());
        assert!(recent_clip.exists());
        assert!(!meta_store.contains_key(&old_key));
        assert!(meta_store.contains_key(&fav_key));
        assert!(!probe_cache.contains_key(&old_key));
        assert!(probe_cache.contains_key(&fav_key));

        let _ = fs::remove_dir_all(&clips_dir);
    }

    #[test]
    fn trim_export_request_preserves_zero_chat_volume_and_defaults_missing_to_100() {
        let zero_json = r#"{
            "file_path": "clip.mp4",
            "start_sec": 0.0,
            "end_sec": 5.0,
            "preset": "discord_10mb",
            "game_volume_pct": 100,
            "chat_volume_pct": 0,
            "chat_muted": false,
            "mic_volume_pct": 100,
            "mic_muted": false
        }"#;
        let parsed_zero: TrimExportRequest =
            serde_json::from_str(zero_json).expect("zero chat_volume_pct JSON should parse");
        assert_eq!(parsed_zero.chat_volume_pct, 0);

        let missing_json = r#"{
            "file_path": "clip.mp4",
            "start_sec": 0.0,
            "end_sec": 5.0,
            "preset": "discord_10mb",
            "game_volume_pct": 100,
            "mic_volume_pct": 100,
            "mic_muted": false
        }"#;
        let parsed_missing: TrimExportRequest =
            serde_json::from_str(missing_json).expect("missing chat_volume_pct JSON should parse");
        assert_eq!(parsed_missing.chat_volume_pct, 100);
    }

    #[test]
    fn validate_media_path_authorizes_clips_cache_and_allowed_set_and_rejects_others() {
        let pid = std::process::id();
        let root = std::env::temp_dir().join(format!("clipmaid_media_auth_test_{pid}"));
        let clips_dir = root.join("clips");
        let cache_dir = root.join("cache");
        let external_dir = root.join("external");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&clips_dir).expect("create clips");
        fs::create_dir_all(&cache_dir).expect("create cache");
        fs::create_dir_all(&external_dir).expect("create external");

        let clip_file = clips_dir.join("game.mp4");
        let cache_file = cache_dir.join("tmp_txt.png");
        let imported_file = external_dir.join("song.mp3");
        let forbidden_file = external_dir.join("secret.mp4");
        fs::write(&clip_file, b"ok").expect("write clip");
        fs::write(&cache_file, b"ok").expect("write cache");
        fs::write(&imported_file, b"ok").expect("write imported");
        fs::write(&forbidden_file, b"no").expect("write forbidden");

        let mut allowed = HashSet::new();
        allowed.insert(fs::canonicalize(&imported_file).expect("canon imported"));

        let clips_str = clips_dir.to_string_lossy().to_string();
        assert!(validate_media_path(
            &clip_file.to_string_lossy(),
            &clips_str,
            &allowed,
            &cache_dir
        )
        .is_ok());
        assert!(validate_media_path(
            &cache_file.to_string_lossy(),
            &clips_str,
            &allowed,
            &cache_dir
        )
        .is_ok());
        assert!(validate_media_path(
            &imported_file.to_string_lossy(),
            &clips_str,
            &allowed,
            &cache_dir
        )
        .is_ok());
        assert!(validate_media_path(
            &forbidden_file.to_string_lossy(),
            &clips_str,
            &allowed,
            &cache_dir
        )
        .is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn extracts_and_deduplicates_relative_bookmarks() {
        let raw = vec![90, 100, 112, 112, 159, 160, 161, 200];
        let out = extract_relative_bookmarks(&raw, 100, 60.0);
        assert_eq!(out, vec![0.0, 12.0, 59.0, 60.0]);
        assert!(extract_relative_bookmarks(&raw, 100, 0.0).is_empty());
    }

    #[test]
    fn compares_semver_and_parses_github_release_json() {
        assert!(is_newer_version("0.2.0", "v0.2.1"));
        assert!(is_newer_version("0.2.0", "0.3.0-beta.1"));
        assert!(!is_newer_version("0.2.0", "v0.2.0"));
        assert!(!is_newer_version("0.3.0", "0.2.9"));
        assert!(!is_newer_version("0.2.0", "invalid"));

        let newer = parse_github_release_json(
            r#"{"tag_name":"v0.3.0","html_url":"https://github.com/Juryio/Clipmaid/releases/tag/v0.3.0","body":"New release"}"#,
            "0.2.0",
        )
        .expect("valid release JSON");
        assert!(newer.update_available);
        assert_eq!(newer.latest_version, "0.3.0");
        assert_eq!(
            newer.release_url,
            "https://github.com/Juryio/Clipmaid/releases/tag/v0.3.0"
        );

        let evil = parse_github_release_json(
            r#"{"tag_name":"v0.3.0","html_url":"https://evil.example/payload","body":"x"}"#,
            "0.2.0",
        )
        .expect("evil URL should fall back safely");
        assert_eq!(evil.release_url, GITHUB_RELEASES_FALLBACK);

        assert!(parse_github_release_json("{}", "0.2.0").is_err());
    }

    #[test]
    fn validates_release_urls_and_rejects_traversal_and_backslashes() {
        assert!(validate_release_url("https://github.com/Juryio/Clipmaid/releases/tag/v1.0.0").is_ok());
        assert!(validate_release_url("https://github.com/Juryio/Clipmaid/releases/../evil").is_err());
        assert!(validate_release_url(r"https://github.com/Juryio/Clipmaid/releases\evil").is_err());
        assert!(validate_release_url("https://github.com/Juryio/Clipmaid/releases\nevil").is_err());
        assert!(validate_release_url("https://evil.example/Juryio/Clipmaid/releases").is_err());
    }

    #[test]
    fn validates_png_magic_header_and_size_caps() {
        let valid_png = [0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];
        assert!(validate_png_bytes(&valid_png).is_ok());
        assert!(validate_png_bytes(&[]).is_err());
        assert!(validate_png_bytes(b"not a png image").is_err());
        assert!(validate_png_bytes(&valid_png[..4]).is_err());

        let mut oversized = vec![0u8; MAX_OVERLAY_PNG_BYTES + 1];
        oversized[..PNG_MAGIC.len()].copy_from_slice(&PNG_MAGIC);
        assert!(validate_png_bytes(&oversized).is_err());

        assert!(validate_editor_project_json("{}").is_ok());
        assert!(validate_editor_project_json("").is_err());
    }

    #[test]
    fn detects_unc_paths_and_strips_verbatim_prefixes() {
        assert!(is_unc_path(Path::new(r"\\server\share\video.mp4")));
        assert!(is_unc_path(Path::new(r"\\?\UNC\server\share\video.mp4")));
        assert!(is_unc_path(Path::new("//server/share/video.mp4")));
        assert!(!is_unc_path(Path::new(r"C:\Users\demo\video.mp4")));
        assert!(!is_unc_path(Path::new(r"\\?\C:\Users\demo\video.mp4")));

        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Clips\game.mp4")),
            r"C:\Clips\game.mp4"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\server\share\game.mp4")),
            r"\\server\share\game.mp4"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new("C:/Clips/game.mp4")),
            r"C:\Clips\game.mp4"
        );
    }

    #[test]
    fn matches_exact_cached_asset_suffixes_without_sibling_collision() {
        assert!(is_cached_asset_for_stem("clip_1024_1700000000.jpg", "clip"));
        assert!(is_cached_asset_for_stem("clip_1024_1700000000_strip_10.jpg", "clip"));
        assert!(is_cached_asset_for_stem("clip_1024_1700000000_a0_v2.m4a", "clip"));
        assert!(!is_cached_asset_for_stem("clip_2_1024_1700000000.jpg", "clip"));
        assert!(!is_cached_asset_for_stem("clip_other.jpg", "clip"));
        assert!(!is_cached_asset_for_stem("clip_1024_1700000000.png", "clip"));
    }

    #[test]
    fn validates_custom_sound_path_restrictions() {
        assert_eq!(validate_custom_sound_path("").expect("empty ok"), "");
        assert_eq!(validate_custom_sound_path("   ").expect("whitespace ok"), "");
        assert!(validate_custom_sound_path(r"\\server\share\sound.wav").is_err());

        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("clipmaid_sound_val_{pid}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create dir");
        let wav = dir.join("clip.wav");
        let exe = dir.join("clip.exe");
        fs::write(&wav, b"RIFF").expect("write wav");
        fs::write(&exe, b"MZ").expect("write exe");

        assert!(validate_custom_sound_path(&wav.to_string_lossy()).is_ok());
        assert!(validate_custom_sound_path(&exe.to_string_lossy()).is_err());
        assert!(validate_custom_sound_path(&dir.join("missing.wav").to_string_lossy()).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prunes_editor_cache_by_overlay_age_and_lru_size_cap() {
        let pid = std::process::id();
        let cache_dir = std::env::temp_dir().join(format!("clipmaid_cache_prune_{pid}"));
        let _ = fs::remove_dir_all(&cache_dir);
        fs::create_dir_all(cache_dir.join("overlays")).expect("create overlays");

        let overlay = cache_dir.join("overlays").join("tmp_txt_1.png");
        let stale_proxy = cache_dir.join("old_proxy.mp4");
        let newer_proxy = cache_dir.join("new_proxy.mp4");
        fs::write(&overlay, vec![1u8; 100]).expect("write overlay");
        fs::write(&stale_proxy, vec![2u8; 600]).expect("write stale");
        fs::write(&newer_proxy, vec![3u8; 600]).expect("write newer");

        let old_time = SystemTime::now() - std::time::Duration::from_secs(3600);
        fs::OpenOptions::new()
            .write(true)
            .open(&stale_proxy)
            .expect("open stale")
            .set_modified(old_time)
            .expect("backdate stale");

        let (removed, freed) = prune_editor_cache(&cache_dir, 700, 14 * 86_400, true);
        assert_eq!(removed, 2);
        assert_eq!(freed, 700);
        assert!(!overlay.exists());
        assert!(!stale_proxy.exists());
        assert!(newer_proxy.exists());

        let _ = fs::remove_dir_all(&cache_dir);
    }
}
