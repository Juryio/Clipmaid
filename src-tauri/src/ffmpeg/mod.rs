//! FFmpeg CLI / sidecar integration for video probing, hardware encoder
//! detection, thumbnail caching, multi-track audio waveform extraction,
//! lossless & vertical 9:16 trimming, multi-track audio mixing, and Discord exports.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VideoProbe {
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub video_codec: String,
    pub audio_tracks: usize,
}

#[derive(Debug, Clone)]
pub struct TrimExportParams {
    pub input_path: PathBuf,
    pub output_dir: PathBuf,
    pub start_sec: f64,
    pub end_sec: f64,
    pub preset: String,
    pub aspect_ratio: String,
    pub game_volume_pct: u32,
    pub game_muted: bool,
    pub chat_volume_pct: u32,
    pub chat_muted: bool,
    pub mic_volume_pct: u32,
    pub mic_muted: bool,
    pub audio_track_roles: Vec<String>,
    pub track_volumes: HashMap<String, u32>,
    pub track_mutes: HashMap<String, bool>,
    pub encoder: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportResult {
    pub output_path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub duration_sec: f64,
}

/// Applies `CREATE_NO_WINDOW` on Windows so background FFmpeg invocations
/// do not flash a console window over games or the desktop UI.
pub fn configure_no_window(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = cmd;
    }
}

/// Resolves a bundled sidecar binary next to the executable first, falling back
/// to the system `PATH` for development environments.
pub fn resolve_binary(name: &str) -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            #[cfg(target_os = "windows")]
            let candidates = [
                exe_dir.join("binaries").join(format!("{name}.exe")),
                exe_dir
                    .join("binaries")
                    .join(format!("{name}-x86_64-pc-windows-msvc.exe")),
                exe_dir.join(format!("{name}.exe")),
            ];

            #[cfg(not(target_os = "windows"))]
            let candidates = [exe_dir.join("binaries").join(name), exe_dir.join(name)];

            for candidate in candidates {
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
    }

    PathBuf::from(name)
}

fn new_command(binary_name: &str) -> Command {
    let mut cmd = Command::new(resolve_binary(binary_name));
    configure_no_window(&mut cmd);
    cmd
}

/// Checks whether `ffmpeg` is available via sidecar or `PATH`.
pub fn is_available() -> bool {
    new_command("ffmpeg")
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Checks whether `ffprobe` is available via sidecar or `PATH`.
pub fn ffprobe_available() -> bool {
    new_command("ffprobe")
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Checks (and caches) whether the local FFmpeg build includes the Windows
/// DXGI Desktop Duplication (`ddagrab`) filter.
pub fn supports_ddagrab() -> bool {
    static CACHED: OnceLock<bool> = OnceLock::new();
    *CACHED.get_or_init(|| {
        #[cfg(target_os = "windows")]
        {
            if let Ok(output) = new_command("ffmpeg")
                .args(["-hide_banner", "-filters"])
                .stdin(Stdio::null())
                .output()
            {
                if output.status.success() {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    return stdout.contains(" ddagrab ");
                }
            }
            false
        }
        #[cfg(not(target_os = "windows"))]
        {
            false
        }
    })
}

/// Parses a target capture resolution setting (e.g. `"1080p"`, `"1440p"`, `"2160p"`, `"4K"`)
/// into a target pixel height, or `None` for native/original resolution.
pub fn parse_target_height(resolution: &str) -> Option<u32> {
    let lower = resolution.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.contains("nativ") || lower.contains("original") {
        return None;
    }
    if lower.contains("4k") || lower.contains("2160") {
        return Some(2160);
    }
    if lower.contains("1440") {
        return Some(1440);
    }
    if lower.contains("1080") {
        return Some(1080);
    }
    if lower.contains("720") {
        return Some(720);
    }
    let digits: String = lower.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits
        .parse::<u32>()
        .ok()
        .filter(|&h| (360..=4320).contains(&h))
}

/// Parses FFmpeg DirectShow device list output and returns all `(audio)` capture device names.
pub fn parse_dshow_audio_devices(stderr_text: &str) -> Vec<String> {
    let mut devices = Vec::new();
    for line in stderr_text.lines() {
        if !line.contains("(audio)") {
            continue;
        }
        if let (Some(first_quote), Some(last_quote)) = (line.find('"'), line.rfind('"')) {
            if last_quote > first_quote {
                let name = line[first_quote + 1..last_quote].trim().to_string();
                if !name.is_empty() && !devices.iter().any(|d| d == &name) {
                    devices.push(name);
                }
            }
        }
    }
    devices
}

/// Enumerates DirectShow audio capture devices (microphones / virtual inputs) via FFmpeg.
pub fn list_dshow_audio_devices() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        if !is_available() {
            return Vec::new();
        }
        let Ok(output) = new_command("ffmpeg")
            .args([
                "-hide_banner",
                "-list_devices",
                "true",
                "-f",
                "dshow",
                "-i",
                "dummy",
            ])
            .stdin(Stdio::null())
            .output()
        else {
            return Vec::new();
        };
        let stderr_text = String::from_utf8_lossy(&output.stderr);
        parse_dshow_audio_devices(&stderr_text)
    }

    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

const ENCODER_CANDIDATES: &[(&str, &str)] = &[
    ("av1_nvenc", "NVENC AV1"),
    ("hevc_nvenc", "NVENC HEVC"),
    ("h264_nvenc", "NVENC H.264"),
    ("av1_amf", "AMD AMF AV1"),
    ("hevc_amf", "AMD AMF HEVC"),
    ("h264_amf", "AMD AMF"),
    ("av1_qsv", "Intel QuickSync AV1"),
    ("hevc_qsv", "Intel QuickSync HEVC"),
    ("h264_qsv", "Intel QuickSync"),
];

/// Parses `ffmpeg -hide_banner -encoders` and returns human-readable encoder labels,
/// always including a software `x264` fallback.
pub fn detect_hardware_encoders() -> Vec<String> {
    let mut detected = Vec::new();

    if let Ok(output) = new_command("ffmpeg")
        .args(["-hide_banner", "-encoders"])
        .stdin(Stdio::null())
        .output()
    {
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for (codec, label) in ENCODER_CANDIDATES {
                if stdout.contains(codec) && !detected.iter().any(|item| item == label) {
                    detected.push((*label).to_string());
                }
            }
        }
    }

    detected.push("Software (x264)".to_string());
    detected
}

/// Maps a human-readable encoder label from settings to an FFmpeg video codec,
/// verifying availability and falling back safely to `libx264`.
pub fn map_encoder_label_to_codec(label: &str, available: &[String]) -> &'static str {
    let normalized = label.to_ascii_lowercase();

    let preferred: &[(&str, &str)] = if normalized.contains("nvenc") && normalized.contains("av1") {
        &[
            ("av1_nvenc", "NVENC AV1"),
            ("hevc_nvenc", "NVENC HEVC"),
            ("h264_nvenc", "NVENC H.264"),
        ]
    } else if normalized.contains("nvenc")
        && (normalized.contains("hevc") || normalized.contains("265"))
    {
        &[("hevc_nvenc", "NVENC HEVC"), ("h264_nvenc", "NVENC H.264")]
    } else if normalized.contains("nvenc") {
        &[("h264_nvenc", "NVENC H.264"), ("hevc_nvenc", "NVENC HEVC")]
    } else if normalized.contains("amf") && normalized.contains("av1") {
        &[("av1_amf", "AMD AMF AV1"), ("h264_amf", "AMD AMF")]
    } else if normalized.contains("amf")
        && (normalized.contains("hevc") || normalized.contains("265"))
    {
        &[("hevc_amf", "AMD AMF HEVC"), ("h264_amf", "AMD AMF")]
    } else if normalized.contains("amf") {
        &[("h264_amf", "AMD AMF"), ("hevc_amf", "AMD AMF HEVC")]
    } else if normalized.contains("quicksync") || normalized.contains("qsv") {
        if normalized.contains("av1") {
            &[
                ("av1_qsv", "Intel QuickSync AV1"),
                ("h264_qsv", "Intel QuickSync"),
            ]
        } else if normalized.contains("hevc") || normalized.contains("265") {
            &[
                ("hevc_qsv", "Intel QuickSync HEVC"),
                ("h264_qsv", "Intel QuickSync"),
            ]
        } else {
            &[
                ("h264_qsv", "Intel QuickSync"),
                ("hevc_qsv", "Intel QuickSync HEVC"),
            ]
        }
    } else {
        &[]
    };

    for (codec, candidate_label) in preferred {
        if available.iter().any(|entry| {
            entry.eq_ignore_ascii_case(candidate_label) || entry.eq_ignore_ascii_case(codec)
        }) {
            return codec;
        }
    }

    "libx264"
}

/// Parses an FFprobe frame-rate string like `"60/1"` or `"59.94"` into rounded integer FPS.
pub fn parse_frame_rate(raw: &str) -> u32 {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "0/0" {
        return 0;
    }

    if let Some((num_str, den_str)) = trimmed.split_once('/') {
        let num = num_str.trim().parse::<f64>().unwrap_or(0.0);
        let den = den_str.trim().parse::<f64>().unwrap_or(0.0);
        if den > 0.0 {
            return (num / den).round().max(0.0) as u32;
        }
        return 0;
    }

    trimmed
        .parse::<f64>()
        .map(|val| val.round().max(0.0) as u32)
        .unwrap_or(0)
}

/// Probes duration, dimensions, FPS, video codec, and audio track count using `ffprobe`.
pub fn probe_video(path: &Path) -> Result<VideoProbe, String> {
    if !path.is_file() {
        return Err(format!("Video file does not exist: '{}'", path.display()));
    }

    let output = new_command("ffprobe")
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to execute ffprobe: {e}"))?;

    if !output.status.success() {
        return Err("ffprobe exited with a non-zero status".to_string());
    }

    let json: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Failed to parse ffprobe JSON output: {e}"))?;

    let format_duration = json
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let mut width: u32 = 0;
    let mut height: u32 = 0;
    let mut fps: u32 = 0;
    let mut video_codec = String::new();
    let mut audio_tracks: usize = 0;
    let mut stream_duration: f64 = 0.0;

    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
        for stream in streams {
            let codec_type = stream
                .get("codec_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");

            match codec_type {
                "video" if width == 0 => {
                    width = stream.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    height = stream.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    video_codec = stream
                        .get("codec_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();

                    let avg_rate = stream
                        .get("avg_frame_rate")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let r_rate = stream
                        .get("r_frame_rate")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    fps = parse_frame_rate(avg_rate);
                    if fps == 0 {
                        fps = parse_frame_rate(r_rate);
                    }

                    if let Some(dur) = stream
                        .get("duration")
                        .and_then(|v| v.as_str())
                        .and_then(|s| s.parse::<f64>().ok())
                    {
                        stream_duration = dur;
                    }
                }
                "audio" => {
                    audio_tracks += 1;
                }
                _ => {}
            }
        }
    }

    let duration_sec = if format_duration > 0.0 {
        format_duration
    } else {
        stream_duration
    };

    Ok(VideoProbe {
        duration_sec,
        width,
        height,
        fps,
        video_codec,
        audio_tracks,
    })
}

fn cached_asset_path(video_path: &Path, cache_dir: &Path, suffix: &str) -> PathBuf {
    let stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("clip");

    let (size, mtime) = fs::metadata(video_path)
        .map(|meta| {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            (meta.len(), mtime)
        })
        .unwrap_or((0, 0));

    cache_dir.join(format!("{stem}_{size}_{mtime}{suffix}"))
}

static TEMP_ASSET_SEQ: AtomicU64 = AtomicU64::new(1);

fn unique_temp_asset_path(cache_dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let seq = TEMP_ASSET_SEQ.fetch_add(1, Ordering::Relaxed);
    let clean_ext = ext.trim_start_matches('.');
    cache_dir.join(format!(
        ".tmp_{stem}_{}_{}.{clean_ext}",
        std::process::id(),
        seq
    ))
}

fn finalize_temp_asset(tmp_path: &Path, final_path: &Path) -> Result<(), String> {
    if fs::rename(tmp_path, final_path).is_ok() {
        return Ok(());
    }
    if fs::metadata(final_path).is_ok_and(|m| m.len() > 0) {
        let _ = fs::remove_file(tmp_path);
        return Ok(());
    }
    let _ = fs::remove_file(final_path);
    fs::rename(tmp_path, final_path).map_err(|e| {
        let _ = fs::remove_file(tmp_path);
        format!(
            "Failed to finalize cached asset '{}': {e}",
            final_path.display()
        )
    })
}

/// Computes the deterministic thumbnail cache file path for a given video file.
pub fn cached_thumbnail_path(video_path: &Path, thumb_dir: &Path) -> PathBuf {
    cached_asset_path(video_path, thumb_dir, ".jpg")
}

/// Generates (or returns a cached) 640px-wide JPEG thumbnail for `video_path`.
pub fn generate_thumbnail(
    video_path: &Path,
    thumb_dir: &Path,
    duration_sec: f64,
) -> Result<PathBuf, String> {
    if !video_path.is_file() {
        return Err(format!("Video file not found: '{}'", video_path.display()));
    }

    fs::create_dir_all(thumb_dir)
        .map_err(|e| format!("Failed to create thumbnail directory: {e}"))?;

    let thumb_path = cached_thumbnail_path(video_path, thumb_dir);
    if let Ok(meta) = fs::metadata(&thumb_path) {
        if meta.len() > 0 {
            return Ok(thumb_path);
        }
    }

    let seek = if duration_sec > 1.0 {
        (duration_sec * 0.15).clamp(0.5, 5.0)
    } else {
        0.0
    };

    let run_extract = |seek_sec: f64| -> Result<bool, String> {
        let seek_str = format!("{seek_sec:.3}");
        let tmp_path = unique_temp_asset_path(thumb_dir, "thumb", "jpg");
        let status = new_command("ffmpeg")
            .args(["-v", "error", "-y", "-ss", &seek_str, "-i"])
            .arg(video_path)
            .args(["-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "3"])
            .arg(&tmp_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("Failed to run ffmpeg for thumbnail: {e}")
            })?;

        let non_empty = fs::metadata(&tmp_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);
        if status.success() && non_empty {
            finalize_temp_asset(&tmp_path, &thumb_path)?;
            Ok(true)
        } else {
            let _ = fs::remove_file(&tmp_path);
            Ok(false)
        }
    };

    if run_extract(seek)? {
        return Ok(thumb_path);
    }

    if seek > 0.0 && run_extract(0.0)? {
        return Ok(thumb_path);
    }

    Err(format!(
        "FFmpeg could not extract thumbnail for '{}'",
        video_path.display()
    ))
}

/// Generates (or returns a cached) horizontal JPEG filmstrip (`frames` tiles) for timeline scrubbing.
pub fn generate_filmstrip(
    video_path: &Path,
    thumb_dir: &Path,
    duration_sec: f64,
    frames: usize,
) -> Result<PathBuf, String> {
    if !video_path.is_file() {
        return Err(format!("Video file not found: '{}'", video_path.display()));
    }

    fs::create_dir_all(thumb_dir)
        .map_err(|e| format!("Failed to create thumbnail directory: {e}"))?;

    let count = frames.clamp(4, 16);
    let strip_path = cached_asset_path(video_path, thumb_dir, &format!("_strip_{count}.jpg"));
    if let Ok(meta) = fs::metadata(&strip_path) {
        if meta.len() > 0 {
            return Ok(strip_path);
        }
    }

    let safe_duration = if duration_sec > 0.2 {
        duration_sec
    } else {
        probe_video(video_path)
            .map(|p| p.duration_sec)
            .unwrap_or(1.0)
            .max(0.5)
    };
    let sample_fps = (count as f64) / safe_duration;
    let vf = format!("fps={sample_fps:.6},scale=160:-2:flags=fast_bilinear,tile={count}x1");

    let tmp_path = unique_temp_asset_path(thumb_dir, "strip", "jpg");
    let status = new_command("ffmpeg")
        .args(["-v", "error", "-y", "-i"])
        .arg(video_path)
        .args(["-vf", &vf, "-frames:v", "1", "-q:v", "5"])
        .arg(&tmp_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("Failed to run ffmpeg for filmstrip: {e}")
        })?;

    let non_empty = fs::metadata(&tmp_path)
        .map(|m| m.len() > 0)
        .unwrap_or(false);
    if status.success() && non_empty {
        finalize_temp_asset(&tmp_path, &strip_path)?;
        Ok(strip_path)
    } else {
        let _ = fs::remove_file(&tmp_path);
        Err(format!(
            "FFmpeg could not generate filmstrip for '{}'",
            video_path.display()
        ))
    }
}

/// Captures a fast 320px-wide JPEG snapshot of a monitor region for settings preview.
pub fn capture_monitor_preview(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    output_path: &Path,
) -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        if width == 0 || height == 0 {
            return Err("Invalid monitor dimensions".to_string());
        }
        if let Some(parent) = output_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create monitor preview dir: {e}"))?;
        }
        let size_arg = format!("{width}x{height}");
        let status = new_command("ffmpeg")
            .args([
                "-v",
                "error",
                "-y",
                "-f",
                "gdigrab",
                "-offset_x",
                &x.to_string(),
                "-offset_y",
                &y.to_string(),
                "-video_size",
                &size_arg,
                "-i",
                "desktop",
                "-frames:v",
                "1",
                "-vf",
                "scale=320:-2",
                "-q:v",
                "5",
            ])
            .arg(output_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("Failed to capture monitor preview: {e}"))?;

        if status.success() && output_path.is_file() {
            Ok(output_path.to_path_buf())
        } else {
            Err("Monitor preview capture failed".to_string())
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (x, y, width, height, output_path);
        Err("Monitor preview capture is only supported on Windows".to_string())
    }
}

/// Captures a high-resolution PNG frame snapshot from `video_path` at `timestamp_sec`.
pub fn capture_frame_snapshot(
    video_path: &Path,
    timestamp_sec: f64,
    output_dir: &Path,
) -> Result<String, String> {
    if !video_path.is_file() {
        return Err(format!("Video file not found: '{}'", video_path.display()));
    }
    if !is_available() {
        return Err("FFmpeg is not available".to_string());
    }

    let snapshots_dir = output_dir.join("snapshots");
    fs::create_dir_all(&snapshots_dir)
        .map_err(|e| format!("Failed to create snapshots directory: {e}"))?;

    let stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("clip");
    let epoch = current_epoch_secs();

    let mut out_path = snapshots_dir.join(format!("{stem}_frame_{epoch}.png"));
    let mut suffix = 1u32;
    while out_path.exists() {
        out_path = snapshots_dir.join(format!("{stem}_frame_{epoch}_{suffix}.png"));
        suffix += 1;
    }

    let ts = format!("{:.3}", timestamp_sec.max(0.0));
    let output = new_command("ffmpeg")
        .args(["-v", "error", "-y", "-ss", &ts, "-i"])
        .arg(video_path)
        .args(["-frames:v", "1"])
        .arg(&out_path)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to capture frame snapshot: {e}"))?;

    if output.status.success() && out_path.is_file() {
        Ok(out_path.to_string_lossy().to_string())
    } else {
        let err = String::from_utf8_lossy(&output.stderr);
        Err(format!("Snapshot failed: {}", err.trim()))
    }
}

fn pcm_bytes_to_peaks(bytes: &[u8], bars: usize) -> Vec<u8> {
    if bytes.len() < 2 {
        return Vec::new();
    }

    let bar_count = bars.clamp(8, 120);
    let samples: Vec<i16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&pair| i16::from_le_bytes(pair))
        .collect();

    if samples.is_empty() {
        return Vec::new();
    }

    let mut raw_peaks = Vec::with_capacity(bar_count);
    for idx in 0..bar_count {
        let start = idx * samples.len() / bar_count;
        let end = ((idx + 1) * samples.len() / bar_count)
            .max(start + 1)
            .min(samples.len());
        let peak = samples[start..end]
            .iter()
            .map(|s| s.unsigned_abs())
            .max()
            .unwrap_or(0);
        raw_peaks.push(peak);
    }

    let global_max = raw_peaks.iter().copied().max().unwrap_or(0);
    if global_max == 0 {
        return vec![0; bar_count];
    }

    raw_peaks
        .into_iter()
        .map(|peak| {
            let scaled = (f64::from(peak) / f64::from(global_max)) * 100.0;
            scaled.round().clamp(0.0, 100.0) as u8
        })
        .collect()
}

/// Extracts normalized audio peak bars (`0..=100`) from the combined audio of `video_path`.
pub fn extract_waveform(video_path: &Path, bars: usize) -> Result<Vec<u8>, String> {
    if !video_path.is_file() {
        return Err(format!("Video file not found: '{}'", video_path.display()));
    }

    let output = new_command("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(video_path)
        .args(["-ac", "1", "-ar", "2000", "-f", "s16le", "-vn", "-"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to run ffmpeg waveform extraction: {e}"))?;

    Ok(pcm_bytes_to_peaks(&output.stdout, bars))
}

/// Extracts normalized audio peak bars (`0..=100`) separately for each audio stream (`0..min(track_count, 3)`).
pub fn extract_track_waveforms(
    video_path: &Path,
    track_count: usize,
    bars: usize,
) -> Result<Vec<Vec<u8>>, String> {
    if !video_path.is_file() {
        return Err(format!("Video file not found: '{}'", video_path.display()));
    }

    let count = if track_count > 0 {
        track_count.min(8)
    } else {
        probe_video(video_path)
            .map(|p| p.audio_tracks.min(8))
            .unwrap_or(0)
    };

    if count == 0 {
        return Ok(Vec::new());
    }

    let mut tracks = Vec::with_capacity(count);
    for idx in 0..count {
        let map_spec = format!("0:a:{idx}");
        let output = new_command("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(video_path)
            .args([
                "-map", &map_spec, "-ac", "1", "-ar", "2000", "-f", "s16le", "-vn", "-",
            ])
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("Failed to extract waveform for stream {idx}: {e}"))?;

        tracks.push(pcm_bytes_to_peaks(&output.stdout, bars));
    }

    Ok(tracks)
}

/// Extracts cached `.m4a` preview files for secondary audio streams (`1..min(track_count, 3)`).
/// Index `0` is always `None` because the HTML5 `<video>` element plays stream `0` directly.
pub fn extract_audio_preview_tracks(
    video_path: &Path,
    cache_dir: &Path,
    track_count: usize,
) -> Result<Vec<Option<String>>, String> {
    if !video_path.is_file() {
        return Err(format!("Video file not found: '{}'", video_path.display()));
    }

    let count = if track_count > 0 {
        track_count.min(8)
    } else {
        probe_video(video_path)
            .map(|p| p.audio_tracks.min(8))
            .unwrap_or(0)
    };

    if count == 0 {
        return Ok(Vec::new());
    }

    fs::create_dir_all(cache_dir)
        .map_err(|e| format!("Failed to create audio preview cache dir: {e}"))?;

    let mut result = vec![None];
    for idx in 1..count {
        let out_path = cached_asset_path(video_path, cache_dir, &format!("_a{idx}_v2.m4a"));
        if fs::metadata(&out_path).is_ok_and(|m| m.len() > 0) {
            result.push(Some(out_path.to_string_lossy().to_string()));
            continue;
        }

        let map_spec = format!("0:a:{idx}");
        let tmp_copy = unique_temp_asset_path(cache_dir, &format!("a{idx}"), "m4a");
        let copy_ok = new_command("ffmpeg")
            .args(["-v", "error", "-y", "-i"])
            .arg(video_path)
            .args([
                "-map",
                &map_spec,
                "-vn",
                "-c:a",
                "copy",
                "-movflags",
                "+faststart",
            ])
            .arg(&tmp_copy)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
            && fs::metadata(&tmp_copy).is_ok_and(|m| m.len() > 0);

        if copy_ok {
            finalize_temp_asset(&tmp_copy, &out_path)?;
            result.push(Some(out_path.to_string_lossy().to_string()));
            continue;
        }
        let _ = fs::remove_file(&tmp_copy);

        let tmp_transcode = unique_temp_asset_path(cache_dir, &format!("a{idx}"), "m4a");
        let transcode_ok = new_command("ffmpeg")
            .args(["-v", "error", "-y", "-i"])
            .arg(video_path)
            .args([
                "-map",
                &map_spec,
                "-vn",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-ac",
                "2",
                "-movflags",
                "+faststart",
            ])
            .arg(&tmp_transcode)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
            && fs::metadata(&tmp_transcode).is_ok_and(|m| m.len() > 0);

        if transcode_ok {
            finalize_temp_asset(&tmp_transcode, &out_path)?;
            result.push(Some(out_path.to_string_lossy().to_string()));
        } else {
            let _ = fs::remove_file(&tmp_transcode);
            result.push(None);
        }
    }

    Ok(result)
}

/// Calculates target video bitrate in kbps for a desired output file size in MiB,
/// reserving 8% container/muxing overhead and subtracting audio bitrate.
pub fn calculate_target_video_bitrate_kbps(
    target_mb: f64,
    duration_sec: f64,
    audio_kbps: u32,
) -> u32 {
    let safe_duration = duration_sec.max(1.0);
    let usable_bits = target_mb * 0.92 * 8.0 * 1024.0 * 1024.0;
    let total_kbps = (usable_bits / safe_duration) / 1000.0;
    let video_kbps = (total_kbps - f64::from(audio_kbps)).round();
    video_kbps.clamp(250.0, 50_000.0) as u32
}

fn current_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn gain_factor(volume_pct: u32, muted: bool) -> f64 {
    if muted {
        0.0
    } else {
        (f64::from(volume_pct.min(200)) / 100.0).max(0.0)
    }
}

/// Builds FFmpeg video filter string for `9:16` vertical cropping and optional 720p downscale.
pub fn build_video_filter(aspect_ratio: &str, max_height_720: bool) -> Option<String> {
    let vertical = aspect_ratio.trim() == "9:16";
    match (vertical, max_height_720) {
        (true, true) => Some("crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=-2:min(ih\\,720)".to_string()),
        (true, false) => Some("crop=ih*9/16:ih:(iw-ih*9/16)/2:0".to_string()),
        (false, true) => Some("scale=-2:min(ih\\,720)".to_string()),
        (false, false) => None,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_audio_filter_with_tracks(
    audio_tracks: usize,
    audio_track_roles: &[String],
    game_volume_pct: u32,
    game_muted: bool,
    chat_volume_pct: u32,
    chat_muted: bool,
    mic_volume_pct: u32,
    mic_muted: bool,
    track_volumes: &HashMap<String, u32>,
    track_mutes: &HashMap<String, bool>,
) -> Option<(Vec<String>, bool)> {
    let game_gain = gain_factor(game_volume_pct, game_muted);
    let chat_gain = gain_factor(chat_volume_pct, chat_muted);
    let mic_gain = gain_factor(mic_volume_pct, mic_muted);

    if !audio_track_roles.is_empty() {
        let count = audio_tracks.min(audio_track_roles.len());
        if count == 0 {
            return None;
        }
        let gains: Vec<f64> = audio_track_roles[..count]
            .iter()
            .map(|role| {
                if track_mutes.contains_key(role) || track_volumes.contains_key(role) {
                    let vol = track_volumes.get(role).copied().unwrap_or(100);
                    let muted = track_mutes.get(role).copied().unwrap_or(false);
                    return gain_factor(vol, muted);
                }
                match role.as_str() {
                    "game" => game_gain,
                    "chat" => chat_gain,
                    "mic" => mic_gain,
                    _ => 1.0,
                }
            })
            .collect();

        if count == 1 {
            return if (gains[0] - 1.0).abs() > 1e-6 {
                Some((
                    vec!["-af".to_string(), format!("volume={:.2}", gains[0])],
                    false,
                ))
            } else {
                None
            };
        }

        let mut filter_parts = Vec::with_capacity(count + 1);
        let mut inputs = String::new();
        for (idx, gain) in gains.iter().enumerate() {
            filter_parts.push(format!("[0:a:{idx}]volume={gain:.2}[a{idx}]"));
            inputs.push_str(&format!("[a{idx}]"));
        }
        filter_parts.push(format!(
            "{inputs}amix=inputs={count}:duration=first:dropout_transition=0[aout]"
        ));
        return Some((
            vec!["-filter_complex".to_string(), filter_parts.join(";")],
            true,
        ));
    }

    build_audio_filter(
        audio_tracks,
        audio_track_roles,
        game_volume_pct,
        game_muted,
        chat_volume_pct,
        chat_muted,
        mic_volume_pct,
        mic_muted,
    )
}

/// Builds FFmpeg audio filter arguments for 1, 2, or 3+ audio tracks (`Audiogerät`, `Chatgerät`, `Mikrofon`).
#[allow(clippy::too_many_arguments)]
pub fn build_audio_filter(
    audio_tracks: usize,
    audio_track_roles: &[String],
    game_volume_pct: u32,
    game_muted: bool,
    chat_volume_pct: u32,
    chat_muted: bool,
    mic_volume_pct: u32,
    mic_muted: bool,
) -> Option<(Vec<String>, bool)> {
    let game_gain = gain_factor(game_volume_pct, game_muted);
    let chat_gain = gain_factor(chat_volume_pct, chat_muted);
    let mic_gain = gain_factor(mic_volume_pct, mic_muted);

    if !audio_track_roles.is_empty() {
        let count = audio_tracks.min(audio_track_roles.len());
        if count == 0 {
            return None;
        }
        let gains: Vec<f64> = audio_track_roles[..count]
            .iter()
            .map(|role| match role.as_str() {
                "game" => game_gain,
                "chat" => chat_gain,
                "mic" => mic_gain,
                _ => 1.0,
            })
            .collect();

        if count == 1 {
            return if (gains[0] - 1.0).abs() > 1e-6 {
                Some((
                    vec!["-af".to_string(), format!("volume={:.2}", gains[0])],
                    false,
                ))
            } else {
                None
            };
        }

        let mut filter_parts = Vec::with_capacity(count + 1);
        let mut inputs = String::new();
        for (idx, gain) in gains.iter().enumerate() {
            filter_parts.push(format!("[0:a:{idx}]volume={gain:.2}[a{idx}]"));
            inputs.push_str(&format!("[a{idx}]"));
        }
        filter_parts.push(format!(
            "{inputs}amix=inputs={count}:duration=first:dropout_transition=0[aout]"
        ));
        return Some((
            vec!["-filter_complex".to_string(), filter_parts.join(";")],
            true,
        ));
    }

    if audio_tracks >= 3 {
        let filter = format!(
            "[0:a:0]volume={game_gain:.2}[a0];[0:a:1]volume={chat_gain:.2}[a1];[0:a:2]volume={mic_gain:.2}[a2];[a0][a1][a2]amix=inputs=3:duration=first:dropout_transition=0[aout]"
        );
        return Some((vec!["-filter_complex".to_string(), filter], true));
    }

    if audio_tracks == 2 {
        let second_gain = if mic_muted || mic_volume_pct != 100 {
            mic_gain
        } else {
            chat_gain
        };
        let filter = format!(
            "[0:a:0]volume={game_gain:.2}[a0];[0:a:1]volume={second_gain:.2}[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=0[aout]"
        );
        return Some((vec!["-filter_complex".to_string(), filter], true));
    }

    if audio_tracks == 1 && (game_muted || game_volume_pct != 100) {
        return Some((
            vec!["-af".to_string(), format!("volume={game_gain:.2}")],
            false,
        ));
    }

    None
}

/// Trims and exports a clip using lossless stream copy (when no crop/audio mix is needed)
/// or re-encoding with vertical `9:16` crop and/or Discord target size compression.
pub fn trim_and_export(params: &TrimExportParams) -> Result<ExportResult, String> {
    if !params.input_path.is_file() {
        return Err(format!(
            "Source video not found: '{}'",
            params.input_path.display()
        ));
    }

    if params.end_sec <= params.start_sec {
        return Err("End time must be greater than start time".to_string());
    }

    if !is_available() {
        return Err("FFmpeg is not installed or not available on PATH".to_string());
    }

    let exports_dir = params.output_dir.join("exports");
    fs::create_dir_all(&exports_dir)
        .map_err(|e| format!("Failed to create exports directory: {e}"))?;

    let stem = params
        .input_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("clip");

    let preset_slug = match params.preset.as_str() {
        "discord_10mb" => "discord10mb",
        "discord_25mb" => "discord25mb",
        _ => "lossless",
    };

    let ratio_suffix = if params.aspect_ratio == "9:16" {
        "_9x16"
    } else {
        ""
    };

    let epoch = current_epoch_secs();
    let mut output_path =
        exports_dir.join(format!("{stem}_{preset_slug}{ratio_suffix}_{epoch}.mp4"));
    let mut suffix = 1u32;
    while output_path.exists() {
        output_path = exports_dir.join(format!(
            "{stem}_{preset_slug}{ratio_suffix}_{epoch}_{suffix}.mp4"
        ));
        suffix += 1;
    }

    let start_str = format!("{:.3}", params.start_sec.max(0.0));
    let clip_duration = (params.end_sec - params.start_sec).max(0.1);
    let duration_str = format!("{clip_duration:.3}");

    let probe = probe_video(&params.input_path).ok();
    let audio_tracks = probe.as_ref().map(|p| p.audio_tracks).unwrap_or(1);
    let needs_vertical_crop = params.aspect_ratio.trim() == "9:16";
    let audio_needs_processing = params.game_volume_pct != 100
        || params.game_muted
        || params.chat_volume_pct != 100
        || params.chat_muted
        || params.mic_volume_pct != 100
        || params.mic_muted
        || !params.track_volumes.is_empty()
        || !params.track_mutes.is_empty()
        || audio_tracks >= 2;

    if preset_slug == "lossless" && !needs_vertical_crop {
        let mut cmd = new_command("ffmpeg");
        cmd.args([
            "-v",
            "error",
            "-y",
            "-ss",
            &start_str,
            "-t",
            &duration_str,
            "-i",
        ])
        .arg(&params.input_path);

        if audio_needs_processing && audio_tracks > 0 {
            if let Some((audio_args, is_complex)) = build_audio_filter_with_tracks(
                audio_tracks,
                &params.audio_track_roles,
                params.game_volume_pct,
                params.game_muted,
                params.chat_volume_pct,
                params.chat_muted,
                params.mic_volume_pct,
                params.mic_muted,
                &params.track_volumes,
                &params.track_mutes,
            ) {
                cmd.args(audio_args);
                if is_complex {
                    cmd.args(["-map", "0:v:0", "-map", "[aout]"]);
                }
                cmd.args(["-c:v", "copy", "-c:a", "aac", "-b:a", "192k"]);
            } else {
                cmd.args(["-c", "copy"]);
            }
        } else {
            cmd.args(["-c", "copy"]);
        }

        cmd.args(["-movflags", "+faststart"]).arg(&output_path);

        let out = cmd
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("Failed to start FFmpeg export: {e}"))?;

        if !out.status.success() {
            let err_msg = String::from_utf8_lossy(&out.stderr);
            return Err(format!("FFmpeg lossless export failed: {}", err_msg.trim()));
        }
    } else {
        let target_bitrate_kbps = if preset_slug == "discord10mb" {
            Some(calculate_target_video_bitrate_kbps(
                10.0,
                clip_duration,
                128,
            ))
        } else if preset_slug == "discord25mb" {
            Some(calculate_target_video_bitrate_kbps(
                25.0,
                clip_duration,
                128,
            ))
        } else {
            None
        };

        let downscale_720 = target_bitrate_kbps.is_some_and(|kbps| kbps < 2500);
        let video_filter = build_video_filter(&params.aspect_ratio, downscale_720);
        let audio_kbps: u32 = if target_bitrate_kbps.is_some() {
            128
        } else {
            192
        };

        let available_encoders = detect_hardware_encoders();
        let preferred_codec = map_encoder_label_to_codec(&params.encoder, &available_encoders);

        let run_transcode = |codec: &str| -> Result<(), String> {
            let mut cmd = new_command("ffmpeg");
            cmd.args([
                "-v",
                "error",
                "-y",
                "-ss",
                &start_str,
                "-t",
                &duration_str,
                "-i",
            ])
            .arg(&params.input_path);

            let mut used_complex_audio = false;
            if audio_tracks > 0 {
                if let Some((audio_args, is_complex)) = build_audio_filter_with_tracks(
                    audio_tracks,
                    &params.audio_track_roles,
                    params.game_volume_pct,
                    params.game_muted,
                    params.chat_volume_pct,
                    params.chat_muted,
                    params.mic_volume_pct,
                    params.mic_muted,
                    &params.track_volumes,
                    &params.track_mutes,
                ) {
                    cmd.args(audio_args);
                    used_complex_audio = is_complex;
                }
            }

            if used_complex_audio {
                cmd.args(["-map", "0:v:0", "-map", "[aout]"]);
            }

            if let Some(vf) = &video_filter {
                cmd.args(["-vf", vf]);
            }

            cmd.args(["-c:v", codec]);

            if let Some(video_kbps) = target_bitrate_kbps {
                let bitrate_str = format!("{video_kbps}k");
                let maxrate_str = format!("{}k", (video_kbps * 115) / 100);
                let bufsize_str = format!("{}k", video_kbps * 2);
                cmd.args([
                    "-b:v",
                    &bitrate_str,
                    "-maxrate",
                    &maxrate_str,
                    "-bufsize",
                    &bufsize_str,
                ]);
                if codec == "libx264" {
                    cmd.args(["-preset", "veryfast", "-pix_fmt", "yuv420p"]);
                }
            } else if codec == "libx264" {
                cmd.args(["-crf", "18", "-preset", "fast", "-pix_fmt", "yuv420p"]);
            } else {
                cmd.args(["-b:v", "18M", "-pix_fmt", "yuv420p"]);
            }

            if audio_tracks > 0 {
                let audio_br = format!("{audio_kbps}k");
                cmd.args(["-c:a", "aac", "-b:a", &audio_br, "-ac", "2"]);
            } else {
                cmd.arg("-an");
            }

            cmd.args(["-movflags", "+faststart"]).arg(&output_path);

            let out = cmd
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("Failed to start FFmpeg transcode: {e}"))?;

            if out.status.success() {
                Ok(())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        };

        if let Err(primary_err) = run_transcode(preferred_codec) {
            if preferred_codec != "libx264" {
                run_transcode("libx264").map_err(|fallback_err| {
                    format!(
                        "FFmpeg export failed ({preferred_codec}: {primary_err}; libx264 fallback: {fallback_err})"
                    )
                })?;
            } else {
                return Err(format!("FFmpeg export failed: {primary_err}"));
            }
        }
    }

    let size_bytes = fs::metadata(&output_path).map(|m| m.len()).unwrap_or(0);
    let file_name = output_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("export.mp4")
        .to_string();

    Ok(ExportResult {
        output_path: output_path.to_string_lossy().to_string(),
        file_name,
        size_bytes,
        duration_sec: clip_duration,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffmpeg_cli_check_runs_without_panicking() {
        let _ = is_available();
        let _ = ffprobe_available();
    }

    #[test]
    fn parses_rational_and_decimal_frame_rates() {
        assert_eq!(parse_frame_rate("60/1"), 60);
        assert_eq!(parse_frame_rate("60000/1001"), 60);
        assert_eq!(parse_frame_rate("120/1"), 120);
        assert_eq!(parse_frame_rate("59.94"), 60);
        assert_eq!(parse_frame_rate("0/0"), 0);
        assert_eq!(parse_frame_rate(""), 0);
    }

    #[test]
    fn parses_dshow_audio_device_names() {
        let sample = r#"
[in#0 @ 000001] "EMEET SmartCam C950 4K" (video)
[in#0 @ 000001] "Mikrofon (HyperX QuadCast 2 S)" (audio)
[in#0 @ 000001]   Alternative name "@device_cm_123"
[in#0 @ 000001] "CABLE Output (VB-Audio Virtual Cable)" (audio)
"#;
        let parsed = parse_dshow_audio_devices(sample);
        assert_eq!(
            parsed,
            vec![
                "Mikrofon (HyperX QuadCast 2 S)".to_string(),
                "CABLE Output (VB-Audio Virtual Cable)".to_string()
            ]
        );
    }

    #[test]
    fn builds_vertical_and_scale_video_filters() {
        assert_eq!(build_video_filter("original", false), None);
        assert_eq!(
            build_video_filter("9:16", false),
            Some("crop=ih*9/16:ih:(iw-ih*9/16)/2:0".to_string())
        );
        assert_eq!(
            build_video_filter("9:16", true),
            Some("crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=-2:min(ih\\,720)".to_string())
        );
    }

    #[test]
    fn builds_multi_track_audio_filters() {
        assert!(build_audio_filter(1, &[], 100, false, 100, false, 100, false).is_none());

        let single_muted = build_audio_filter(1, &[], 100, true, 100, false, 100, false)
            .expect("muted single track should return filter");
        assert_eq!(single_muted.0, vec!["-af", "volume=0.00"]);
        assert!(!single_muted.1);

        let three_tracks = build_audio_filter(3, &[], 80, false, 50, false, 100, true)
            .expect("3-track mix should return filter_complex");
        assert!(three_tracks.1);
        assert!(three_tracks.0[1].contains("amix=inputs=3"));

        // Explicit 2-track roles ["game", "chat"] must ignore mic_muted and apply chat volume.
        let roles_two_chat = vec!["game".to_string(), "chat".to_string()];
        let two_chat = build_audio_filter(2, &roles_two_chat, 100, false, 45, false, 100, true)
            .expect("2-track game+chat mix should return filter_complex");
        assert!(two_chat.1);
        assert!(two_chat.0[1].contains("[0:a:0]volume=1.00[a0];[0:a:1]volume=0.45[a1]"));
    }

    #[test]
    fn calculates_discord_target_bitrate_within_bounds() {
        let kbps_10mb_30s = calculate_target_video_bitrate_kbps(10.0, 30.0, 128);
        assert!(kbps_10mb_30s > 2000 && kbps_10mb_30s < 3000);

        let kbps_very_long = calculate_target_video_bitrate_kbps(10.0, 600.0, 128);
        assert_eq!(kbps_very_long, 250);
    }

    #[test]
    fn maps_encoder_labels_with_safe_fallback() {
        let available = vec![
            "NVENC AV1".to_string(),
            "NVENC HEVC".to_string(),
            "Software (x264)".to_string(),
        ];
        assert_eq!(
            map_encoder_label_to_codec("NVENC AV1", &available),
            "av1_nvenc"
        );
        assert_eq!(map_encoder_label_to_codec("AMD AMF", &available), "libx264");
        assert_eq!(
            map_encoder_label_to_codec("Intel QuickSync", &["Software (x264)".to_string()]),
            "libx264"
        );
    }

    #[test]
    fn parses_capture_resolution() {
        assert_eq!(parse_target_height("1080p"), Some(1080));
        assert_eq!(parse_target_height("1440p"), Some(1440));
        assert_eq!(parse_target_height("4K"), Some(2160));
        assert_eq!(parse_target_height("Original"), None);
        assert_eq!(parse_target_height("Nativ"), None);
    }

    #[test]
    fn unique_temp_asset_path_preserves_extension_and_differs_across_calls() {
        let dir = Path::new("thumbs");
        let p1 = unique_temp_asset_path(dir, "a1", "m4a");
        let p2 = unique_temp_asset_path(dir, "a1", ".m4a");
        assert_ne!(p1, p2);
        assert_eq!(p1.extension().and_then(|e| e.to_str()), Some("m4a"));
        assert_eq!(p2.extension().and_then(|e| e.to_str()), Some("m4a"));
    }
}
