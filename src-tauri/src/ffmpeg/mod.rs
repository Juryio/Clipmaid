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

pub mod studio_export;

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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportSegment {
    pub start_sec: f64,
    pub end_sec: f64,
    #[serde(default)]
    pub transition_out: String,
    #[serde(default)]
    pub transition_duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportTextOverlay {
    pub text: String,
    pub start_sec: f64,
    pub end_sec: f64,
    #[serde(default = "default_center_pct")]
    pub x_pct: f64,
    #[serde(default = "default_center_pct")]
    pub y_pct: f64,
    #[serde(default = "default_font_size")]
    pub font_size: f64,
    #[serde(default = "default_text_color")]
    pub color: String,
    #[serde(default = "default_bg_color")]
    pub bg_color: String,
    #[serde(default)]
    pub bg_opacity: f64,
    #[serde(default = "default_true_bool")]
    pub bold: bool,
}

fn default_center_pct() -> f64 {
    50.0
}
fn default_font_size() -> f64 {
    48.0
}
fn default_text_color() -> String {
    "#FFFFFF".to_string()
}
fn default_bg_color() -> String {
    "#000000".to_string()
}
fn default_true_bool() -> bool {
    true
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
    pub segments: Vec<ExportSegment>,
    pub text_overlays: Vec<ExportTextOverlay>,
    pub filter_preset: String,
    pub brightness: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub speed: f64,
    pub fade_in_sec: f64,
    pub fade_out_sec: f64,
    pub zoom_pct: f64,
    pub flip_h: bool,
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

pub(crate) fn new_command(binary_name: &str) -> Command {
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

/// Available HDR→SDR tone-mapping filter pipelines in the local FFmpeg build.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HdrTonemapFilter {
    LibPlacebo,
    ZscaleTonemap,
    None,
}

/// Parses `ffmpeg -hide_banner -filters` output to determine the best available HDR→SDR filter.
pub fn parse_hdr_tonemap_filter(filters_output: &str) -> HdrTonemapFilter {
    let mut has_libplacebo = false;
    let mut has_zscale = false;
    let mut has_tonemap = false;

    for line in filters_output.lines() {
        let mut parts = line.split_whitespace();
        let _flags = parts.next();
        if let Some(name) = parts.next() {
            match name {
                "libplacebo" => has_libplacebo = true,
                "zscale" => has_zscale = true,
                "tonemap" => has_tonemap = true,
                _ => {}
            }
        }
    }

    if has_libplacebo {
        HdrTonemapFilter::LibPlacebo
    } else if has_zscale && has_tonemap {
        HdrTonemapFilter::ZscaleTonemap
    } else {
        HdrTonemapFilter::None
    }
}

/// Checks (and caches) which HDR→SDR tone-mapping filter is available in the local FFmpeg build.
pub fn detect_hdr_tonemap_filter() -> HdrTonemapFilter {
    static CACHED: OnceLock<HdrTonemapFilter> = OnceLock::new();
    *CACHED.get_or_init(|| {
        if let Ok(output) = new_command("ffmpeg")
            .args(["-hide_banner", "-filters"])
            .stdin(Stdio::null())
            .output()
        {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                return parse_hdr_tonemap_filter(&stdout);
            }
        }
        HdrTonemapFilter::None
    })
}

/// Builds the FFmpeg `ddagrab` filtergraph string for video capture, using HDR→SDR
/// tone-mapping to BT.709 `yuv420p` when `hdr_active` is true and a tone-map filter is available.
pub fn build_ddagrab_capture_filter(
    output_idx: usize,
    fps: u32,
    draw_mouse: bool,
    target_height: Option<u32>,
    hdr_active: bool,
    tonemap: HdrTonemapFilter,
) -> String {
    let dm = if draw_mouse { "1" } else { "0" };
    let scale_expr = if let Some(h) = target_height {
        let even_h = (h & !1).max(2);
        format!("scale=-2:{even_h}:out_color_matrix=bt709:out_range=tv,format=yuv420p")
    } else {
        "scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709:out_range=tv,format=yuv420p"
            .to_string()
    };

    if !hdr_active || tonemap == HdrTonemapFilter::None {
        return format!(
            "ddagrab=output_idx={output_idx}:framerate={fps}:draw_mouse={dm},hwdownload,format=bgra,{scale_expr}[vout]"
        );
    }

    match tonemap {
        HdrTonemapFilter::ZscaleTonemap => format!(
            "ddagrab=output_idx={output_idx}:framerate={fps}:draw_mouse={dm}:output_fmt=16bit:allow_fallback=1,hwdownload,format=rgbaf16le,zscale=p=bt709:m=gbr:t=linear:r=full:npl=100,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=p=bt709:m=bt709:t=bt709:r=tv,{scale_expr}[vout]"
        ),
        HdrTonemapFilter::LibPlacebo => format!(
            "ddagrab=output_idx={output_idx}:framerate={fps}:draw_mouse={dm}:output_fmt=16bit:allow_fallback=1,hwdownload,format=rgbaf16le,libplacebo=tonemapping=hable:colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv,{scale_expr}[vout]"
        ),
        HdrTonemapFilter::None => unreachable!(),
    }
}

/// Builds the FFmpeg `ddagrab` filtergraph string for 4K PNG screenshots, using HDR→SDR
/// tone-mapping when `hdr_active` is true and a tone-map filter is available.
pub fn build_ddagrab_screenshot_filter(
    output_idx: usize,
    draw_mouse: bool,
    hdr_active: bool,
    tonemap: HdrTonemapFilter,
) -> String {
    let dm = if draw_mouse { "1" } else { "0" };

    if !hdr_active || tonemap == HdrTonemapFilter::None {
        return format!(
            "ddagrab=output_idx={output_idx}:framerate=30:draw_mouse={dm},hwdownload,format=bgra,scale=3840:2160:flags=lanczos"
        );
    }

    match tonemap {
        HdrTonemapFilter::ZscaleTonemap => format!(
            "ddagrab=output_idx={output_idx}:framerate=30:draw_mouse={dm}:output_fmt=16bit:allow_fallback=1,hwdownload,format=rgbaf16le,zscale=p=bt709:m=gbr:t=linear:r=full:npl=100,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=p=bt709:m=gbr:t=bt709:r=full,scale=3840:2160:flags=lanczos,format=rgb24"
        ),
        HdrTonemapFilter::LibPlacebo => format!(
            "ddagrab=output_idx={output_idx}:framerate=30:draw_mouse={dm}:output_fmt=16bit:allow_fallback=1,hwdownload,format=rgbaf16le,libplacebo=tonemapping=hable:colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=full,scale=3840:2160:flags=lanczos,format=rgb24"
        ),
        HdrTonemapFilter::None => unreachable!(),
    }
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

fn extract_stream_rotation(stream: &serde_json::Value) -> i32 {
    if let Some(side_data_list) = stream.get("side_data_list").and_then(|v| v.as_array()) {
        for item in side_data_list {
            let sd_type = item
                .get("side_data_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if sd_type.eq_ignore_ascii_case("Display Matrix") {
                if let Some(rot) = item.get("rotation").and_then(|v| {
                    v.as_f64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
                }) {
                    if rot.is_finite() {
                        return rot.round() as i32;
                    }
                }
            }
        }
    }

    if let Some(rot) = stream.get("tags").and_then(|t| t.get("rotate")).and_then(|v| {
        v.as_f64()
            .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
    }) {
        if rot.is_finite() {
            return rot.round() as i32;
        }
    }

    0
}

fn parse_ffprobe_json(bytes: &[u8]) -> Result<VideoProbe, String> {
    let json: serde_json::Value = serde_json::from_slice(bytes)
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
                    let is_attached_pic = stream
                        .get("disposition")
                        .and_then(|d| d.get("attached_pic"))
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0)
                        != 0;
                    if is_attached_pic {
                        continue;
                    }

                    let mut raw_w = stream.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    let mut raw_h = stream.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    let rot_mod = extract_stream_rotation(stream).rem_euclid(360);
                    if rot_mod == 90 || rot_mod == 270 {
                        std::mem::swap(&mut raw_w, &mut raw_h);
                    }
                    width = raw_w;
                    height = raw_h;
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

    parse_ffprobe_json(&output.stdout)
}

fn fnv1a_hash64(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn sanitize_cache_stem(raw: &str) -> String {
    let filtered: String = raw
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    let trimmed = filtered.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        "clip".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Escapes `%` as `%%` so FFmpeg's `image2` muxer treats literal percent signs in paths safely.
pub fn escape_image2_path(path: &Path) -> String {
    path.to_string_lossy().replace('%', "%%")
}

const MAX_THUMB_CACHE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_THUMB_CACHE_ENTRIES: usize = 2000;

/// Evicts oldest cache entries in `cache_dir` when total size or file count exceeds bounds.
pub(crate) fn prune_cache_dir(cache_dir: &Path, max_bytes: u64, max_entries: usize) {
    let Ok(read_dir) = fs::read_dir(cache_dir) else {
        return;
    };
    let now = SystemTime::now();
    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in read_dir.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(UNIX_EPOCH);
        let is_tmp = path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with(".tmp_"));
        if is_tmp {
            let age = now.duration_since(modified).unwrap_or_default();
            if age.as_secs() > 3600 {
                let _ = fs::remove_file(&path);
            }
            continue;
        }
        let len = meta.len();
        total_bytes = total_bytes.saturating_add(len);
        entries.push((path, len, modified));
    }

    if total_bytes <= max_bytes && entries.len() <= max_entries {
        return;
    }

    entries.sort_by_key(|(_, _, mtime)| *mtime);
    let mut remaining = entries.len();
    for (path, len, _) in entries {
        if total_bytes <= max_bytes && remaining <= max_entries {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total_bytes = total_bytes.saturating_sub(len);
            remaining = remaining.saturating_sub(1);
        }
    }
}

fn cached_asset_path(video_path: &Path, cache_dir: &Path, suffix: &str) -> PathBuf {
    let raw_stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("clip");
    let stem = sanitize_cache_stem(raw_stem);

    #[cfg(target_os = "windows")]
    let path_key = video_path.to_string_lossy().to_lowercase();
    #[cfg(not(target_os = "windows"))]
    let path_key = video_path.to_string_lossy().to_string();
    let path_hash = fnv1a_hash64(&path_key);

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

    cache_dir.join(format!("{stem}_{path_hash:016x}_{size}_{mtime}{suffix}"))
}

static TEMP_ASSET_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn unique_temp_asset_path(cache_dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let seq = TEMP_ASSET_SEQ.fetch_add(1, Ordering::Relaxed);
    let clean_ext = ext.trim_start_matches('.');
    cache_dir.join(format!(
        ".tmp_{stem}_{}_{}.{clean_ext}",
        std::process::id(),
        seq
    ))
}

pub(crate) fn finalize_temp_asset(tmp_path: &Path, final_path: &Path) -> Result<(), String> {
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
    crate::settings::hide_dir_on_windows(thumb_dir);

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
        let tmp_arg = escape_image2_path(&tmp_path);
        let status = new_command("ffmpeg")
            .args(["-v", "error", "-y", "-ss", &seek_str, "-i"])
            .arg(video_path)
            .args(["-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "3"])
            .arg(&tmp_arg)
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
            prune_cache_dir(thumb_dir, MAX_THUMB_CACHE_BYTES, MAX_THUMB_CACHE_ENTRIES);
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
    crate::settings::hide_dir_on_windows(thumb_dir);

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
    let tmp_arg = escape_image2_path(&tmp_path);
    let status = new_command("ffmpeg")
        .args(["-v", "error", "-y", "-i"])
        .arg(video_path)
        .args(["-vf", &vf, "-frames:v", "1", "-q:v", "5"])
        .arg(&tmp_arg)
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
        prune_cache_dir(thumb_dir, MAX_THUMB_CACHE_BYTES, MAX_THUMB_CACHE_ENTRIES);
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
        let output_arg = escape_image2_path(output_path);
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
            .arg(&output_arg)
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

    let snapshots_dir = {
        let mut target = output_dir.join("Screenshots");
        if let Some(parent) = video_path.parent() {
            if let Some(grandparent) = parent.parent() {
                let is_game_dir = grandparent
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| {
                        n.eq_ignore_ascii_case("Clips") || n.eq_ignore_ascii_case("Aufnahmen")
                    });
                if is_game_dir {
                    if let Some(game) = parent.file_name().and_then(|n| n.to_str()) {
                        if !game.is_empty() && !game.starts_with('.') {
                            target = target.join(game);
                        }
                    }
                }
            }
        }
        target
    };
    fs::create_dir_all(&snapshots_dir)
        .map_err(|e| format!("Failed to create screenshots directory: {e}"))?;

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
    let out_arg = escape_image2_path(&out_path);
    let output = new_command("ffmpeg")
        .args(["-v", "error", "-y", "-ss", &ts, "-i"])
        .arg(video_path)
        .args(["-frames:v", "1"])
        .arg(&out_arg)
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

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "FFmpeg waveform extraction failed: {}",
            err.trim()
        ));
    }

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

        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "FFmpeg waveform extraction failed for stream {idx}: {}",
                err.trim()
            ));
        }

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
    video_kbps.clamp(64.0, 50_000.0) as u32
}

pub(crate) fn current_epoch_secs() -> u64 {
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
        (true, true) => Some(
            "crop=trunc(min(iw\\,ih*9/16)/2)*2:trunc(ih/2)*2:(iw-min(iw\\,ih*9/16))/2:0,scale=-2:trunc(min(ih\\,720)/2)*2"
                .to_string(),
        ),
        (true, false) => Some(
            "crop=trunc(min(iw\\,ih*9/16)/2)*2:trunc(ih/2)*2:(iw-min(iw\\,ih*9/16))/2:0"
                .to_string(),
        ),
        (false, true) => Some("scale=-2:trunc(min(ih\\,720)/2)*2".to_string()),
        (false, false) => None,
    }
}

fn build_mix_filter_from_gains(gains: &[f64]) -> Option<(Vec<String>, bool)> {
    if gains.is_empty() {
        return None;
    }
    if gains.len() == 1 {
        return if (gains[0] - 1.0).abs() > 1e-6 {
            Some((
                vec!["-af".to_string(), format!("volume={:.2}", gains[0])],
                false,
            ))
        } else {
            None
        };
    }

    let active: Vec<(usize, f64)> = gains
        .iter()
        .copied()
        .enumerate()
        .filter(|(_, gain)| *gain > 1e-6)
        .collect();

    if active.is_empty() {
        return Some((
            vec![
                "-filter_complex".to_string(),
                "[0:a:0]volume=0.00[aout]".to_string(),
            ],
            true,
        ));
    }

    if active.len() == 1 {
        let (idx, gain) = active[0];
        return Some((
            vec![
                "-filter_complex".to_string(),
                format!("[0:a:{idx}]volume={gain:.2}[aout]"),
            ],
            true,
        ));
    }

    let mut filter_parts = Vec::with_capacity(active.len() + 1);
    let mut inputs = String::new();
    for (idx, gain) in &active {
        filter_parts.push(format!("[0:a:{idx}]volume={gain:.2}[a{idx}]"));
        inputs.push_str(&format!("[a{idx}]"));
    }
    filter_parts.push(format!(
        "{inputs}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[aout]",
        active.len()
    ));
    Some((
        vec!["-filter_complex".to_string(), filter_parts.join(";")],
        true,
    ))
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

        return build_mix_filter_from_gains(&gains);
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

        return build_mix_filter_from_gains(&gains);
    }

    if audio_tracks >= 3 {
        let gains = [game_gain, chat_gain, mic_gain];
        return build_mix_filter_from_gains(&gains);
    }

    if audio_tracks == 2 {
        let second_gain = if mic_muted || mic_volume_pct != 100 {
            mic_gain
        } else {
            chat_gain
        };
        let gains = [game_gain, second_gain];
        return build_mix_filter_from_gains(&gains);
    }

    if audio_tracks == 1 && (game_muted || game_volume_pct != 100) {
        return Some((
            vec!["-af".to_string(), format!("volume={game_gain:.2}")],
            false,
        ));
    }

    None
}

/// Escapes special characters for FFmpeg `drawtext` filter expressions inside single quotes.
pub fn escape_drawtext(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('\r', "")
        .replace('\n', "\\n")
        .replace(':', "\\:")
        .replace(',', "\\,")
        .replace(';', "\\;")
        .replace('[', "\\[")
        .replace(']', "\\]")
        .replace('\'', "'\\''")
        .replace('%', "\\%")
}

/// Validates and whitelists a hex color (`#RRGGBB`) for FFmpeg filter strings.
pub(crate) fn sanitize_hex_color(input: &str, fallback: &str) -> String {
    let trimmed = input.trim();
    if trimmed.len() == 7
        && trimmed.starts_with('#')
        && trimmed[1..].chars().all(|c| c.is_ascii_hexdigit())
    {
        format!("0x{}", &trimmed[1..])
    } else {
        fallback.to_string()
    }
}

/// Whitelists supported FFmpeg `xfade` transition names.
pub fn sanitize_transition(name: &str) -> &'static str {
    match name.trim() {
        "fade" => "fade",
        "fadeblack" => "fadeblack",
        "wipeleft" => "wipeleft",
        "wiperight" => "wiperight",
        "slideleft" => "slideleft",
        "slideright" => "slideright",
        "circleopen" => "circleopen",
        "dissolve" => "dissolve",
        "zoomin" => "zoomin",
        _ => "none",
    }
}

/// Builds a chained `atempo` audio filter string for any speed in `0.25..=4.0`.
pub fn build_atempo_chain(speed: f64) -> Option<String> {
    let s = speed.clamp(0.25, 4.0);
    if (s - 1.0).abs() < 0.01 {
        return None;
    }
    let mut parts = Vec::new();
    let mut remaining = s;
    while remaining > 2.0 {
        parts.push("atempo=2.000".to_string());
        remaining /= 2.0;
    }
    while remaining < 0.5 {
        parts.push("atempo=0.500".to_string());
        remaining /= 0.5;
    }
    parts.push(format!("atempo={remaining:.3}"));
    Some(parts.join(","))
}

/// Combines a named filter preset with manual brightness/contrast/saturation into FFmpeg `eq` filters.
pub fn build_color_filter(
    preset: &str,
    brightness: f64,
    contrast: f64,
    saturation: f64,
) -> Option<String> {
    let (pb, pc, ps, extra) = match preset.trim() {
        "cinematic" => (-0.03, 1.16, 0.88, Some("colorbalance=rs=0.04:bs=-0.04")),
        "vivid" => (0.02, 1.12, 1.38, None),
        "warm" => (0.02, 1.05, 1.15, Some("colorbalance=rs=0.08:gs=0.02:bs=-0.06")),
        "cool" => (0.0, 1.06, 0.96, Some("colorbalance=rs=-0.05:bs=0.08")),
        "bw" => (0.0, 1.15, 0.0, None),
        "vintage" => (0.04, 0.92, 0.72, Some("colorbalance=rs=0.09:gs=0.04:bs=-0.08")),
        "crisp" => (0.0, 1.22, 1.12, None),
        _ => (0.0, 1.0, 1.0, None),
    };

    let b = (pb + brightness).clamp(-0.6, 0.6);
    let c = (pc * contrast).clamp(0.3, 2.5);
    let s = (ps * saturation).clamp(0.0, 3.0);

    let eq_needed = b.abs() > 0.005 || (c - 1.0).abs() > 0.005 || (s - 1.0).abs() > 0.005;
    let mut filters = Vec::new();
    if eq_needed {
        filters.push(format!("eq=brightness={b:.3}:contrast={c:.3}:saturation={s:.3}"));
    }
    if let Some(ex) = extra {
        filters.push(ex.to_string());
    }
    if filters.is_empty() {
        None
    } else {
        Some(filters.join(","))
    }
}

/// Builds aspect-ratio crop, horizontal flip, zoom, and optional 720p downscale filters.
pub fn build_aspect_transform_filter(
    aspect_ratio: &str,
    zoom_pct: f64,
    flip_h: bool,
    downscale_720: bool,
) -> Option<String> {
    let mut filters = Vec::new();
    if flip_h {
        filters.push("hflip".to_string());
    }
    match aspect_ratio.trim() {
        "9:16" => filters.push("crop=trunc(min(iw\\,ih*9/16)/2)*2:trunc(ih/2)*2:(iw-min(iw\\,ih*9/16))/2:0".to_string()),
        "1:1" => filters.push("crop=trunc(min(iw\\,ih)/2)*2:trunc(min(iw\\,ih)/2)*2:(iw-min(iw\\,ih))/2:(ih-min(iw\\,ih))/2".to_string()),
        "4:5" => filters.push("crop=trunc(min(iw\\,ih*4/5)/2)*2:trunc(ih/2)*2:(iw-min(iw\\,ih*4/5))/2:0".to_string()),
        _ => {}
    }
    let z = zoom_pct.clamp(100.0, 200.0);
    if z > 100.5 {
        let factor = z / 100.0;
        filters.push(format!(
            "crop=trunc(iw/{factor:.3}/2)*2:trunc(ih/{factor:.3}/2)*2:(iw-iw/{factor:.3})/2:(ih-ih/{factor:.3})/2,scale=trunc(iw*{factor:.3}/2)*2:trunc(ih*{factor:.3}/2)*2"
        ));
    }
    if downscale_720 {
        filters.push("scale=-2:trunc(min(ih\\,720)/2)*2".to_string());
    }
    filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string());
    Some(filters.join(","))
}

/// Builds FFmpeg `drawtext` filters for all text overlays mapped onto the output timeline.
pub fn build_drawtext_filters(overlays: &[ExportTextOverlay], speed: f64) -> Vec<String> {
    let s = speed.clamp(0.25, 4.0);
    #[cfg(target_os = "windows")]
    let font_regular = "C\\:/Windows/Fonts/segoeui.ttf";
    #[cfg(target_os = "windows")]
    let font_bold = "C\\:/Windows/Fonts/segoeuib.ttf";
    #[cfg(not(target_os = "windows"))]
    let font_regular = "";
    #[cfg(not(target_os = "windows"))]
    let font_bold = "";

    let mut result = Vec::new();
    for ov in overlays {
        let text = ov.text.trim();
        if text.is_empty() || ov.end_sec <= ov.start_sec {
            continue;
        }
        let escaped = escape_drawtext(text);
        let t0 = (ov.start_sec.max(0.0)) / s;
        let t1 = (ov.end_sec.max(ov.start_sec + 0.1)) / s;
        let font_size = ov.font_size.clamp(14.0, 140.0).round() as u32;
        let fg = sanitize_hex_color(&ov.color, "0xFFFFFF");
        let bg = sanitize_hex_color(&ov.bg_color, "0x000000");
        let x_ratio = (ov.x_pct.clamp(0.0, 100.0)) / 100.0;
        let y_ratio = (ov.y_pct.clamp(0.0, 100.0)) / 100.0;
        let font_file = if ov.bold { font_bold } else { font_regular };
        let font_opt = if !font_file.is_empty() {
            format!("fontfile='{font_file}':")
        } else {
            String::new()
        };
        let box_opt = if ov.bg_opacity > 0.02 {
            let alpha = ov.bg_opacity.clamp(0.0, 1.0);
            format!(":box=1:boxcolor={bg}@{alpha:.2}:boxborderw=14")
        } else {
            String::new()
        };
        result.push(format!(
            "drawtext={font_opt}text='{escaped}':fontsize={font_size}:fontcolor={fg}:shadowcolor=0x000000@0.6:shadowx=2:shadowy=2{box_opt}:x=(w-text_w)*{x_ratio:.3}:y=(h-text_h)*{y_ratio:.3}:enable='between(t,{t0:.3},{t1:.3})':expansion=none"
        ));
    }
    result
}

/// Computes effective output duration (seconds) after segment trimming, transition overlaps, and speed.
pub fn compute_effective_duration(segments: &[ExportSegment], speed: f64) -> f64 {
    if segments.is_empty() {
        return 0.1;
    }
    let mut total = (segments[0].end_sec - segments[0].start_sec).max(0.1);
    for i in 0..segments.len().saturating_sub(1) {
        let cur_dur = (segments[i].end_sec - segments[i].start_sec).max(0.1);
        let next_dur = (segments[i + 1].end_sec - segments[i + 1].start_sec).max(0.1);
        let trans = sanitize_transition(&segments[i].transition_out);
        let overlap = if trans != "none" {
            segments[i]
                .transition_duration_sec
                .clamp(0.1, (cur_dur.min(next_dur) * 0.45).max(0.1))
        } else {
            0.0
        };
        total = (total + next_dur - overlap).max(0.1);
    }
    (total / speed.clamp(0.25, 4.0)).max(0.1)
}

fn resolve_track_gains(
    audio_tracks: usize,
    audio_track_roles: &[String],
    params: &TrimExportParams,
) -> Vec<f64> {
    let game_gain = gain_factor(params.game_volume_pct, params.game_muted);
    let chat_gain = gain_factor(params.chat_volume_pct, params.chat_muted);
    let mic_gain = gain_factor(params.mic_volume_pct, params.mic_muted);
    let count = audio_tracks;
    if count == 0 {
        return Vec::new();
    }
    if !audio_track_roles.is_empty() {
        return (0..count)
            .map(|idx| {
                let role = audio_track_roles
                    .get(idx)
                    .map(String::as_str)
                    .unwrap_or("game");
                let muted = params.track_mutes.get(role).copied();
                let vol = params.track_volumes.get(role).copied();
                if let (Some(m), Some(v)) = (muted, vol) {
                    return gain_factor(v, m);
                }
                if muted == Some(true) {
                    return 0.0;
                }
                if let Some(v) = vol {
                    return gain_factor(v, false);
                }
                match role {
                    "game" => game_gain,
                    "chat" => chat_gain,
                    "mic" => mic_gain,
                    _ => 1.0,
                }
            })
            .collect();
    }
    if count >= 3 {
        let mut g = vec![game_gain, chat_gain, mic_gain];
        g.resize(count, 1.0);
        g
    } else if count == 2 {
        let second = if params.mic_muted || params.mic_volume_pct != 100 {
            mic_gain
        } else {
            chat_gain
        };
        vec![game_gain, second]
    } else {
        vec![game_gain]
    }
}

/// Builds a unified CapCut-style FFmpeg `-filter_complex` graph supporting multi-segment cuts,
/// `xfade`/`acrossfade` transitions, multi-track audio mixing, speed, color grading, aspect/zoom/flip,
/// text overlays, and intro/outro fades.
pub fn build_studio_filter_complex(
    segments: &[ExportSegment],
    audio_tracks: usize,
    params: &TrimExportParams,
    downscale_720: bool,
) -> (String, bool) {
    if segments.is_empty() {
        return (String::new(), false);
    }
    let mut parts = Vec::new();
    let has_audio = audio_tracks > 0;
    let gains = resolve_track_gains(audio_tracks, &params.audio_track_roles, params);

    for (i, seg) in segments.iter().enumerate() {
        let s = seg.start_sec.max(0.0);
        let e = seg.end_sec.max(s + 0.1);
        parts.push(format!(
            "[0:v:0]trim=start={s:.3}:end={e:.3},setpts=PTS-STARTPTS[sv{i}]"
        ));
        if has_audio {
            let active: Vec<(usize, f64)> = gains
                .iter()
                .copied()
                .enumerate()
                .filter(|(_, gain)| *gain > 1e-6)
                .collect();
            if active.is_empty() {
                parts.push(format!(
                    "[0:a:0]atrim=start={s:.3}:end={e:.3},asetpts=PTS-STARTPTS,volume=0.00[sa{i}]"
                ));
            } else if active.len() == 1 {
                let (t_idx, gain) = active[0];
                parts.push(format!(
                    "[0:a:{t_idx}]atrim=start={s:.3}:end={e:.3},asetpts=PTS-STARTPTS,volume={gain:.2}[sa{i}]"
                ));
            } else {
                let mut mix_inputs = String::new();
                for (t_idx, gain) in &active {
                    parts.push(format!(
                        "[0:a:{t_idx}]atrim=start={s:.3}:end={e:.3},asetpts=PTS-STARTPTS,volume={gain:.2}[sa{i}_{t_idx}]"
                    ));
                    mix_inputs.push_str(&format!("[sa{i}_{t_idx}]"));
                }
                parts.push(format!(
                    "{mix_inputs}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[sa{i}]",
                    active.len()
                ));
            }
        }
    }

    let mut cur_v = "sv0".to_string();
    let mut cur_a = "sa0".to_string();
    let mut cur_dur = (segments[0].end_sec - segments[0].start_sec).max(0.1);

    for i in 0..segments.len().saturating_sub(1) {
        let next_idx = i + 1;
        let next_dur = (segments[next_idx].end_sec - segments[next_idx].start_sec).max(0.1);
        let trans = sanitize_transition(&segments[i].transition_out);
        let out_v = format!("xv{next_idx}");
        let out_a = format!("xa{next_idx}");

        if trans != "none" {
            let max_overlap = (cur_dur.min(next_dur) * 0.45).max(0.1);
            let dur = segments[i]
                .transition_duration_sec
                .clamp(0.1, max_overlap);
            let offset = (cur_dur - dur).max(0.0);
            parts.push(format!(
                "[{cur_v}][sv{next_idx}]xfade=transition={trans}:duration={dur:.3}:offset={offset:.3}[{out_v}]"
            ));
            if has_audio {
                parts.push(format!(
                    "[{cur_a}][sa{next_idx}]acrossfade=d={dur:.3}[{out_a}]"
                ));
            }
            cur_dur = (cur_dur + next_dur - dur).max(0.1);
        } else if has_audio {
            parts.push(format!(
                "[{cur_v}][{cur_a}][sv{next_idx}][sa{next_idx}]concat=n=2:v=1:a=1[{out_v}][{out_a}]"
            ));
            cur_dur = (cur_dur + next_dur).max(0.1);
        } else {
            parts.push(format!(
                "[{cur_v}][sv{next_idx}]concat=n=2:v=1:a=0[{out_v}]"
            ));
            cur_dur = (cur_dur + next_dur).max(0.1);
        }
        cur_v = out_v;
        cur_a = out_a;
    }

    let speed = params.speed.clamp(0.25, 4.0);
    let mut v_post: Vec<String> = Vec::new();
    if (speed - 1.0).abs() >= 0.01 {
        v_post.push(format!("setpts=PTS/{speed:.4}"));
    }
    if let Some(transform) = build_aspect_transform_filter(
        &params.aspect_ratio,
        params.zoom_pct,
        params.flip_h,
        downscale_720,
    ) {
        v_post.push(transform);
    }
    if let Some(color) = build_color_filter(
        &params.filter_preset,
        params.brightness,
        params.contrast,
        params.saturation,
    ) {
        v_post.push(color);
    }
    for dt in build_drawtext_filters(&params.text_overlays, speed) {
        v_post.push(dt);
    }

    let out_dur = (cur_dur / speed).max(0.1);
    let fade_in = params.fade_in_sec.clamp(0.0, (out_dur * 0.45).max(0.0));
    let fade_out = params.fade_out_sec.clamp(0.0, (out_dur * 0.45).max(0.0));
    if fade_in > 0.04 {
        v_post.push(format!("fade=t=in:st=0:d={fade_in:.3}"));
    }
    if fade_out > 0.04 {
        let st = (out_dur - fade_out).max(0.0);
        v_post.push(format!("fade=t=out:st={st:.3}:d={fade_out:.3}"));
    }
    v_post.push("format=yuv420p".to_string());
    parts.push(format!("[{cur_v}]{}[vout]", v_post.join(",")));

    if has_audio {
        let mut a_post: Vec<String> = Vec::new();
        if let Some(atempo) = build_atempo_chain(speed) {
            a_post.push(atempo);
        }
        if fade_in > 0.04 {
            a_post.push(format!("afade=t=in:st=0:d={fade_in:.3}"));
        }
        if fade_out > 0.04 {
            let st = (out_dur - fade_out).max(0.0);
            a_post.push(format!("afade=t=out:st={st:.3}:d={fade_out:.3}"));
        }
        if a_post.is_empty() {
            parts.push(format!("[{cur_a}]anull[aout]"));
        } else {
            parts.push(format!("[{cur_a}]{}[aout]", a_post.join(",")));
        }
    }

    (parts.join(";"), has_audio)
}

/// Maps an export preset ID to a concise, filename-safe quality label.
pub fn export_preset_quality_label(preset: &str) -> &'static str {
    match preset {
        "lossless" => "Lossless",
        "high_quality" | "high" => "Hohe Qualitaet",
        "discord_10mb" => "Discord 10MB",
        "discord_25mb" => "Discord 25MB",
        _ => "Export",
    }
}

/// Formats a Windows-safe clip filename with a custom extension:
/// - raw: `Clip Nr <N> - YYYY-MM-DD HH-MM-SS.<ext>`
/// - exported: `Clip Nr <N> - YYYY-MM-DD HH-MM-SS (<Quality>).<ext>`
pub fn format_numbered_clip_filename_with_ext(
    clip_num: u32,
    timestamp: &str,
    quality_label: Option<&str>,
    ext: &str,
) -> String {
    let trimmed_ext = ext.trim().trim_start_matches('.');
    let clean_ext = if trimmed_ext.is_empty() {
        "mp4"
    } else {
        trimmed_ext
    };
    match quality_label {
        Some(q) if !q.trim().is_empty() => {
            format!("Clip Nr {clip_num} - {timestamp} ({q}).{clean_ext}")
        }
        _ => format!("Clip Nr {clip_num} - {timestamp}.{clean_ext}"),
    }
}

/// Formats a Windows-safe clip filename:
/// - raw: `Clip Nr <N> - YYYY-MM-DD HH-MM-SS.mp4`
/// - exported: `Clip Nr <N> - YYYY-MM-DD HH-MM-SS (<Quality>).mp4`
pub fn format_numbered_clip_filename(
    clip_num: u32,
    timestamp: &str,
    quality_label: Option<&str>,
) -> String {
    format_numbered_clip_filename_with_ext(clip_num, timestamp, quality_label, "mp4")
}

/// Formats a Windows-safe exported clip filename: `Clip Nr <N> - YYYY-MM-DD HH-MM-SS.mp4`.
pub fn format_export_filename(clip_num: u32, timestamp: &str) -> String {
    format_numbered_clip_filename(clip_num, timestamp, None)
}

/// Returns the local timestamp formatted for filenames (`YYYY-MM-DD HH-MM-SS`).
pub(crate) fn local_timestamp_for_filename() -> String {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::System::SystemInformation::GetLocalTime;
        let st = unsafe { GetLocalTime() };
        format!(
            "{:04}-{:02}-{:02} {:02}-{:02}-{:02}",
            st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        let secs = current_epoch_secs() as i64;
        let days = secs.div_euclid(86_400);
        let rem = secs.rem_euclid(86_400);
        let hour = rem / 3_600;
        let minute = (rem % 3_600) / 60;
        let second = rem % 60;
        // Howard Hinnant civil_from_days
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = if m <= 2 { y + 1 } else { y };
        format!("{year:04}-{m:02}-{d:02} {hour:02}-{minute:02}-{second:02}")
    }
}

/// Computes the next sequential clip path in `dir` with the requested extension.
pub(crate) fn next_numbered_clip_path_with_ext(
    dir: &Path,
    quality_label: Option<&str>,
    ext: &str,
) -> PathBuf {
    let mut max_num = 0u32;
    let mut media_count = 0u32;

    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
                matches!(
                    e.to_ascii_lowercase().as_str(),
                    "mp4" | "mkv" | "webm" | "mov" | "mp3" | "wav" | "m4a" | "flac" | "ogg"
                )
            }) {
                continue;
            }
            media_count += 1;
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if let Some(rest) = stem.strip_prefix("Clip Nr ") {
                    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                    if let Ok(n) = digits.parse::<u32>() {
                        max_num = max_num.max(n);
                    }
                }
            }
        }
    }

    let timestamp = local_timestamp_for_filename();
    let mut num = max_num.max(media_count) + 1;
    let mut output_path =
        dir.join(format_numbered_clip_filename_with_ext(num, &timestamp, quality_label, ext));
    while output_path.exists() {
        num += 1;
        output_path =
            dir.join(format_numbered_clip_filename_with_ext(num, &timestamp, quality_label, ext));
    }
    output_path
}

/// Computes the next sequential clip path in `dir`:
/// - `quality_label = None`: `Clip Nr <N> - YYYY-MM-DD HH-MM-SS.mp4`
/// - `quality_label = Some(q)`: `Clip Nr <N> - YYYY-MM-DD HH-MM-SS (<q>).mp4`
#[cfg(test)]
pub(crate) fn next_numbered_clip_path(dir: &Path, quality_label: Option<&str>) -> PathBuf {
    next_numbered_clip_path_with_ext(dir, quality_label, "mp4")
}

/// Computes the next sequential `<prefix>_001.<ext>` path inside `dir` without overwriting.
pub(crate) fn next_named_media_path(dir: &Path, prefix: &str, ext: &str) -> PathBuf {
    let clean_prefix = if prefix.trim().is_empty() {
        "Desktop"
    } else {
        prefix.trim()
    };
    let clean_ext = ext.trim_start_matches('.');
    let needle = format!("{clean_prefix}_").to_ascii_lowercase();
    let mut max_num = 0u32;

    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case(clean_ext))
            {
                continue;
            }
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                let lower = stem.to_ascii_lowercase();
                if lower.starts_with(&needle) {
                    let rest = &stem[needle.len()..];
                    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                    if let Ok(n) = digits.parse::<u32>() {
                        max_num = max_num.max(n);
                    }
                }
            }
        }
    }

    let mut num = max_num + 1;
    let mut output_path = dir.join(format!("{clean_prefix}_{num:03}.{clean_ext}"));
    while output_path.exists() {
        num += 1;
        output_path = dir.join(format!("{clean_prefix}_{num:03}.{clean_ext}"));
    }
    output_path
}

/// Computes the next sequential export path in `exports_dir` with quality label and extension.
pub(crate) fn next_export_clip_path_with_ext(
    exports_dir: &Path,
    preset: &str,
    ext: &str,
) -> PathBuf {
    next_numbered_clip_path_with_ext(exports_dir, Some(export_preset_quality_label(preset)), ext)
}

/// Computes the next sequential export path in `exports_dir` with quality label:
/// `Clip Nr <N> - YYYY-MM-DD HH-MM-SS (<Quality>).mp4`.
pub(crate) fn next_export_clip_path(exports_dir: &Path, preset: &str) -> PathBuf {
    next_export_clip_path_with_ext(exports_dir, preset, "mp4")
}

/// Trims and exports a clip using lossless stream copy (when no studio edits are active)
/// or full CapCut-style studio transcoding with multi-segment cuts, transitions, text overlays,
/// color grading, speed, aspect ratio, zoom, flip, and fades.
pub fn trim_and_export(params: &TrimExportParams) -> Result<ExportResult, String> {
    if !params.input_path.is_file() {
        return Err(format!(
            "Source video not found: '{}'",
            params.input_path.display()
        ));
    }

    let segments: Vec<ExportSegment> = if !params.segments.is_empty() {
        params
            .segments
            .iter()
            .filter(|s| s.end_sec > s.start_sec + 0.05)
            .cloned()
            .collect()
    } else {
        vec![ExportSegment {
            start_sec: params.start_sec.max(0.0),
            end_sec: params.end_sec,
            transition_out: "none".to_string(),
            transition_duration_sec: 0.0,
        }]
    };

    if segments.is_empty() || segments.iter().any(|s| s.end_sec <= s.start_sec) {
        return Err("End time must be greater than start time".to_string());
    }

    if !is_available() {
        return Err("FFmpeg is not installed or not available on PATH".to_string());
    }

    let exports_dir = params.output_dir.join("Exports");
    fs::create_dir_all(&exports_dir)
        .map_err(|e| format!("Failed to create exports directory: {e}"))?;

    let preset_slug = match params.preset.as_str() {
        "discord_10mb" => "discord10mb",
        "discord_25mb" => "discord25mb",
        "high_quality" => "hq",
        _ => "lossless",
    };

    let mut output_path = next_export_clip_path(&exports_dir, &params.preset);
    let tmp_output_path = unique_temp_asset_path(&exports_dir, "export", "mp4");

    let start_str = format!("{:.3}", segments[0].start_sec.max(0.0));
    let clip_duration = compute_effective_duration(&segments, params.speed);
    let raw_single_duration = (segments[0].end_sec - segments[0].start_sec).max(0.1);
    let duration_str = format!("{raw_single_duration:.3}");

    let probe = probe_video(&params.input_path).ok();
    let audio_tracks = probe.as_ref().map(|p| p.audio_tracks).unwrap_or(0);
    let has_studio_edits = segments.len() > 1
        || !params.text_overlays.iter().all(|t| t.text.trim().is_empty())
        || (!params.filter_preset.trim().is_empty() && params.filter_preset.trim() != "none")
        || params.brightness.abs() > 0.005
        || (params.contrast - 1.0).abs() > 0.005
        || (params.saturation - 1.0).abs() > 0.005
        || (params.speed - 1.0).abs() >= 0.01
        || params.fade_in_sec > 0.04
        || params.fade_out_sec > 0.04
        || params.zoom_pct > 100.5
        || params.flip_h
        || params.aspect_ratio.trim() != "original" && !params.aspect_ratio.trim().is_empty();

    let audio_needs_processing = params.game_volume_pct != 100
        || params.game_muted
        || params.chat_volume_pct != 100
        || params.chat_muted
        || params.mic_volume_pct != 100
        || params.mic_muted
        || !params.track_volumes.is_empty()
        || !params.track_mutes.is_empty()
        || audio_tracks >= 2;

    if preset_slug == "lossless" && !has_studio_edits {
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

        cmd.args(["-movflags", "+faststart"]).arg(&tmp_output_path);

        let out = cmd
            .stdin(Stdio::null())
            .output()
            .map_err(|e| {
                let _ = fs::remove_file(&tmp_output_path);
                format!("Failed to start FFmpeg export: {e}")
            })?;

        if !out.status.success() {
            let _ = fs::remove_file(&tmp_output_path);
            let err_msg = String::from_utf8_lossy(&out.stderr);
            return Err(format!("FFmpeg lossless export failed: {}", err_msg.trim()));
        }
    } else {
        let discord_target_mb = if preset_slug == "discord10mb" {
            Some(10.0)
        } else if preset_slug == "discord25mb" {
            Some(25.0)
        } else {
            None
        };

        let audio_kbps: u32 = if let Some(target_mb) = discord_target_mb {
            let usable_total_kbps =
                ((target_mb * 0.92 * 8.0 * 1024.0 * 1024.0) / clip_duration.max(1.0)) / 1000.0;
            if usable_total_kbps < 400.0 {
                64
            } else if usable_total_kbps < 700.0 {
                96
            } else {
                128
            }
        } else {
            192
        };

        let target_bitrate_kbps = discord_target_mb
            .map(|mb| calculate_target_video_bitrate_kbps(mb, clip_duration, audio_kbps));

        let downscale_720 = target_bitrate_kbps.is_some_and(|kbps| kbps < 2500);

        let (studio_graph, has_mapped_audio) =
            build_studio_filter_complex(&segments, audio_tracks, params, downscale_720);

        let available_encoders = detect_hardware_encoders();
        let preferred_codec = map_encoder_label_to_codec(&params.encoder, &available_encoders);

        let run_transcode = |codec: &str| -> Result<(), String> {
            let mut cmd = new_command("ffmpeg");
            cmd.args(["-v", "error", "-y", "-i"])
                .arg(&params.input_path)
                .args(["-filter_complex", &studio_graph, "-map", "[vout]"]);

            if has_mapped_audio {
                cmd.args(["-map", "[aout]"]);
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

            if has_mapped_audio {
                let audio_br = format!("{audio_kbps}k");
                cmd.args(["-c:a", "aac", "-b:a", &audio_br, "-ac", "2"]);
            } else {
                cmd.arg("-an");
            }

            cmd.args(["-movflags", "+faststart"]).arg(&tmp_output_path);

            let out = cmd
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("Failed to start FFmpeg transcode: {e}"))?;

            if out.status.success() {
                Ok(())
            } else {
                let _ = fs::remove_file(&tmp_output_path);
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        };

        if let Err(primary_err) = run_transcode(preferred_codec) {
            if preferred_codec != "libx264" {
                run_transcode("libx264").map_err(|fallback_err| {
                    let _ = fs::remove_file(&tmp_output_path);
                    format!(
                        "FFmpeg export failed ({preferred_codec}: {primary_err}; libx264 fallback: {fallback_err})"
                    )
                })?;
            } else {
                let _ = fs::remove_file(&tmp_output_path);
                return Err(format!("FFmpeg export failed: {primary_err}"));
            }
        }
    }

    let tmp_size = fs::metadata(&tmp_output_path).map(|m| m.len()).unwrap_or(0);
    if tmp_size == 0 {
        let _ = fs::remove_file(&tmp_output_path);
        return Err("FFmpeg produced an empty export file".to_string());
    }

    if output_path.exists() {
        output_path = next_export_clip_path(&exports_dir, &params.preset);
    }
    fs::rename(&tmp_output_path, &output_path).map_err(|e| {
        let _ = fs::remove_file(&tmp_output_path);
        format!(
            "Failed to finalize export file '{}': {e}",
            output_path.display()
        )
    })?;

    let size_bytes = fs::metadata(&output_path)
        .map(|m| m.len())
        .unwrap_or(tmp_size);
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
            Some(
                "crop=trunc(min(iw\\,ih*9/16)/2)*2:trunc(ih/2)*2:(iw-min(iw\\,ih*9/16))/2:0"
                    .to_string()
            )
        );
        assert_eq!(
            build_video_filter("9:16", true),
            Some(
                "crop=trunc(min(iw\\,ih*9/16)/2)*2:trunc(ih/2)*2:(iw-min(iw\\,ih*9/16))/2:0,scale=-2:trunc(min(ih\\,720)/2)*2"
                    .to_string()
            )
        );
    }

    #[test]
    fn builds_multi_track_audio_filters() {
        assert!(build_audio_filter(1, &[], 100, false, 100, false, 100, false).is_none());

        let single_muted = build_audio_filter(1, &[], 100, true, 100, false, 100, false)
            .expect("muted single track should return filter");
        assert_eq!(single_muted.0, vec!["-af", "volume=0.00"]);
        assert!(!single_muted.1);

        // Track 2 (mic) is muted, so only tracks 0 and 1 are mixed with normalize=0.
        let three_tracks = build_audio_filter(3, &[], 80, false, 50, false, 100, true)
            .expect("3-track mix should return filter_complex");
        assert!(three_tracks.1);
        assert!(three_tracks.0[1].contains("amix=inputs=2:duration=first:dropout_transition=0:normalize=0"));
        assert!(!three_tracks.0[1].contains("[0:a:2]"));

        // Explicit 2-track roles ["game", "chat"] must ignore mic_muted and apply chat volume.
        let roles_two_chat = vec!["game".to_string(), "chat".to_string()];
        let two_chat = build_audio_filter(2, &roles_two_chat, 100, false, 45, false, 100, true)
            .expect("2-track game+chat mix should return filter_complex");
        assert!(two_chat.1);
        assert!(two_chat.0[1].contains("[0:a:0]volume=1.00[a0];[0:a:1]volume=0.45[a1]"));
        assert!(two_chat.0[1].contains("normalize=0"));

        // When only 1 of 3 tracks is unmuted, emit direct volume filter without amix.
        let one_active = build_audio_filter(3, &[], 0, true, 75, false, 0, true)
            .expect("single active track should return filter_complex");
        assert!(one_active.1);
        assert_eq!(one_active.0[1], "[0:a:1]volume=0.75[aout]");

        // When all tracks are muted, emit silent stream without amix.
        let all_muted = build_audio_filter(2, &[], 100, true, 100, true, 100, false)
            .expect("all muted tracks should emit silent filter");
        assert!(all_muted.1);
        assert_eq!(all_muted.0[1], "[0:a:0]volume=0.00[aout]");
    }

    #[test]
    fn calculates_discord_target_bitrate_within_bounds() {
        let kbps_10mb_30s = calculate_target_video_bitrate_kbps(10.0, 30.0, 128);
        assert!(kbps_10mb_30s > 2000 && kbps_10mb_30s < 3000);

        let kbps_very_long = calculate_target_video_bitrate_kbps(10.0, 600.0, 128);
        assert_eq!(kbps_very_long, 64);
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

    #[test]
    fn escapes_drawtext_and_builds_atempo_chain() {
        assert_eq!(
            escape_drawtext("100%: Bob's\\Win\nGG"),
            "100\\%\\: Bob'\\''s\\\\Win\\nGG"
        );
        assert_eq!(
            escape_drawtext("a,b;c[d]e:f'g%h\\i"),
            "a\\,b\\;c\\[d\\]e\\:f'\\''g\\%h\\\\i"
        );
        let filters = build_drawtext_filters(
            &[ExportTextOverlay {
                text: "Bob's 100%: [win];a,b".to_string(),
                start_sec: 0.0,
                end_sec: 2.0,
                x_pct: 50.0,
                y_pct: 50.0,
                font_size: 48.0,
                color: "#FFFFFF".to_string(),
                bg_color: "#000000".to_string(),
                bg_opacity: 0.0,
                bold: false,
            }],
            1.0,
        );
        assert_eq!(filters.len(), 1);
        assert!(filters[0].ends_with(":expansion=none"));
        assert!(filters[0].contains("text='Bob'\\''s 100\\%\\: \\[win\\]\\;a\\,b'"));
        assert_eq!(build_atempo_chain(1.0), None);
        assert_eq!(build_atempo_chain(0.25), Some("atempo=0.500,atempo=0.500".to_string()));
        assert_eq!(build_atempo_chain(4.0), Some("atempo=2.000,atempo=2.000".to_string()));
        assert_eq!(build_atempo_chain(1.5), Some("atempo=1.500".to_string()));
    }

    #[test]
    fn builds_studio_filter_graph_with_xfade_and_text() {
        let segments = vec![
            ExportSegment {
                start_sec: 0.0,
                end_sec: 5.0,
                transition_out: "fadeblack".to_string(),
                transition_duration_sec: 0.6,
            },
            ExportSegment {
                start_sec: 7.0,
                end_sec: 12.0,
                transition_out: "none".to_string(),
                transition_duration_sec: 0.0,
            },
        ];
        let params = TrimExportParams {
            input_path: PathBuf::from("test.mp4"),
            output_dir: PathBuf::from("."),
            start_sec: 0.0,
            end_sec: 12.0,
            preset: "high_quality".to_string(),
            aspect_ratio: "9:16".to_string(),
            game_volume_pct: 100,
            game_muted: false,
            chat_volume_pct: 100,
            chat_muted: false,
            mic_volume_pct: 100,
            mic_muted: false,
            audio_track_roles: vec!["game".to_string(), "chat".to_string()],
            track_volumes: HashMap::new(),
            track_mutes: HashMap::new(),
            encoder: "Software (x264)".to_string(),
            segments: segments.clone(),
            text_overlays: vec![ExportTextOverlay {
                text: "ACE!".to_string(),
                start_sec: 1.0,
                end_sec: 3.0,
                x_pct: 50.0,
                y_pct: 20.0,
                font_size: 64.0,
                color: "#FFFFFF".to_string(),
                bg_color: "#000000".to_string(),
                bg_opacity: 0.5,
                bold: true,
            }],
            filter_preset: "cinematic".to_string(),
            brightness: 0.0,
            contrast: 1.0,
            saturation: 1.0,
            speed: 1.0,
            fade_in_sec: 0.5,
            fade_out_sec: 0.5,
            zoom_pct: 120.0,
            flip_h: true,
        };
        let (graph, has_audio) = build_studio_filter_complex(&segments, 2, &params, false);
        assert!(has_audio);
        assert!(graph.contains("xfade=transition=fadeblack:duration=0.600:offset=4.400"));
        assert!(graph.contains("acrossfade=d=0.600"));
        assert!(graph.contains("drawtext="));
        assert!(graph.contains("text='ACE!'"));
        assert!(graph.contains(":expansion=none"));
        assert!(graph.contains("amix=inputs=2:duration=first:dropout_transition=0:normalize=0"));
        assert!(graph.contains("hflip"));
        assert!(graph.contains("fade=t=in:st=0:d=0.500"));

        // Empty segments must not panic.
        let (empty_graph, empty_audio) = build_studio_filter_complex(&[], 2, &params, false);
        assert!(empty_graph.is_empty());
        assert!(!empty_audio);
    }

    #[test]
    fn parse_ffprobe_json_swaps_rotated_dimensions_and_skips_attached_pic() {
        let rotated_display_matrix = r#"{
            "format": { "duration": "12.5" },
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "mjpeg",
                    "width": 500,
                    "height": 500,
                    "disposition": { "attached_pic": 1 }
                },
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1920,
                    "height": 1080,
                    "avg_frame_rate": "60/1",
                    "side_data_list": [
                        { "side_data_type": "Display Matrix", "rotation": -90 }
                    ]
                },
                { "codec_type": "audio", "codec_name": "aac" }
            ]
        }"#;
        let probe = parse_ffprobe_json(rotated_display_matrix.as_bytes())
            .expect("parse rotated display matrix JSON");
        assert_eq!(probe.width, 1080);
        assert_eq!(probe.height, 1920);
        assert_eq!(probe.video_codec, "h264");
        assert_eq!(probe.fps, 60);
        assert_eq!(probe.audio_tracks, 1);

        let rotated_tag_270 = r#"{
            "format": { "duration": "5.0" },
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "hevc",
                    "width": 1280,
                    "height": 720,
                    "avg_frame_rate": "30/1",
                    "tags": { "rotate": "270" }
                }
            ]
        }"#;
        let probe_270 = parse_ffprobe_json(rotated_tag_270.as_bytes())
            .expect("parse 270 tag rotation JSON");
        assert_eq!(probe_270.width, 720);
        assert_eq!(probe_270.height, 1280);
        assert_eq!(probe_270.audio_tracks, 0);

        let not_rotated_180 = r#"{
            "format": { "duration": "5.0" },
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1920,
                    "height": 1080,
                    "avg_frame_rate": "60/1",
                    "tags": { "rotate": "180" }
                }
            ]
        }"#;
        let probe_180 = parse_ffprobe_json(not_rotated_180.as_bytes())
            .expect("parse 180 tag rotation JSON");
        assert_eq!(probe_180.width, 1920);
        assert_eq!(probe_180.height, 1080);
    }

    #[test]
    fn escapes_image2_percent_and_bounds_cache_keys() {
        assert_eq!(
            escape_image2_path(Path::new(r"C:\Clips\100% Win\thumb_%d.jpg")),
            r"C:\Clips\100%% Win\thumb_%%d.jpg"
        );
        let dir = Path::new("thumbs");
        let long_a = dir.join(format!("{}.mp4", "a".repeat(200)));
        let long_b = Path::new("other").join(format!("{}.mp4", "a".repeat(200)));
        let ca = cached_asset_path(&long_a, dir, ".jpg");
        let cb = cached_asset_path(&long_b, dir, ".jpg");
        assert_ne!(ca, cb);
        assert!(ca.file_name().unwrap().to_str().unwrap().len() < 100);
    }

    #[test]
    fn parses_hdr_tonemap_filter_capabilities() {
        let with_placebo = " ... libplacebo V->V Apply libplacebo\n .S zscale V->V Resize\n .S tonemap V->V Tonemap\n";
        assert_eq!(parse_hdr_tonemap_filter(with_placebo), HdrTonemapFilter::LibPlacebo);

        let with_zscale = " .S zscale V->V Resize\n .S tonemap V->V Tonemap\n";
        assert_eq!(parse_hdr_tonemap_filter(with_zscale), HdrTonemapFilter::ZscaleTonemap);

        let only_zscale = " .S zscale V->V Resize\n";
        assert_eq!(parse_hdr_tonemap_filter(only_zscale), HdrTonemapFilter::None);

        let only_tonemap = " .S tonemap V->V Tonemap\n";
        assert_eq!(parse_hdr_tonemap_filter(only_tonemap), HdrTonemapFilter::None);
    }

    #[test]
    fn builds_sdr_and_hdr_ddagrab_filters() {
        let sdr = build_ddagrab_capture_filter(0, 60, true, None, false, HdrTonemapFilter::ZscaleTonemap);
        assert_eq!(
            sdr,
            "ddagrab=output_idx=0:framerate=60:draw_mouse=1,hwdownload,format=bgra,scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709:out_range=tv,format=yuv420p[vout]"
        );

        let hdr_none = build_ddagrab_capture_filter(0, 60, true, None, true, HdrTonemapFilter::None);
        assert_eq!(hdr_none, sdr);

        let hdr_zscale = build_ddagrab_capture_filter(1, 60, false, Some(1080), true, HdrTonemapFilter::ZscaleTonemap);
        assert!(hdr_zscale.contains("output_fmt=16bit:allow_fallback=1"));
        assert!(hdr_zscale.contains("format=rgbaf16le"));
        assert!(hdr_zscale.contains("zscale=p=bt709:m=gbr:t=linear:r=full:npl=100"));
        assert!(hdr_zscale.contains("tonemap=tonemap=hable:desat=0"));
        assert!(hdr_zscale.ends_with("scale=-2:1080:out_color_matrix=bt709:out_range=tv,format=yuv420p[vout]"));

        let hdr_placebo = build_ddagrab_capture_filter(0, 60, true, None, true, HdrTonemapFilter::LibPlacebo);
        assert!(hdr_placebo.contains("output_fmt=16bit:allow_fallback=1"));
        assert!(hdr_placebo.contains("libplacebo=tonemapping=hable:colorspace=bt709"));

        let shot_sdr = build_ddagrab_screenshot_filter(0, true, false, HdrTonemapFilter::ZscaleTonemap);
        assert_eq!(
            shot_sdr,
            "ddagrab=output_idx=0:framerate=30:draw_mouse=1,hwdownload,format=bgra,scale=3840:2160:flags=lanczos"
        );
        let shot_hdr = build_ddagrab_screenshot_filter(0, false, true, HdrTonemapFilter::ZscaleTonemap);
        assert!(shot_hdr.contains("output_fmt=16bit:allow_fallback=1"));
        assert!(shot_hdr.contains("format=rgbaf16le"));
        assert!(shot_hdr.contains("tonemap=tonemap=hable:desat=0"));
        assert!(shot_hdr.ends_with("scale=3840:2160:flags=lanczos,format=rgb24"));
    }

    #[test]
    fn formats_and_increments_export_clip_filenames() {
        assert_eq!(
            format_export_filename(1, "2026-12-21 21-25-30"),
            "Clip Nr 1 - 2026-12-21 21-25-30.mp4"
        );
        assert_eq!(
            format_numbered_clip_filename(
                2,
                "2026-12-21 21-25-30",
                Some(export_preset_quality_label("high_quality")),
            ),
            "Clip Nr 2 - 2026-12-21 21-25-30 (Hohe Qualitaet).mp4"
        );
        assert_eq!(
            export_preset_quality_label("discord_10mb"),
            "Discord 10MB"
        );
        assert_eq!(export_preset_quality_label("lossless"), "Lossless");

        let dir = std::env::temp_dir().join(format!("clipmaid_export_name_{}", current_epoch_secs()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp export dir");

        let p1 = next_export_clip_path(&dir, "high_quality");
        let n1 = p1.file_name().unwrap().to_str().unwrap();
        assert!(n1.starts_with("Clip Nr 1 - "));
        assert!(n1.ends_with(" (Hohe Qualitaet).mp4"));
        fs::write(&p1, b"test").expect("write clip 1");

        let p2 = next_numbered_clip_path(&dir, None);
        let n2 = p2.file_name().unwrap().to_str().unwrap();
        assert!(n2.starts_with("Clip Nr 2 - "));
        assert!(!n2.contains('('));

        fs::write(dir.join("Clip Nr 5 - 2026-12-21 10-00-00.mp4"), b"test").expect("write clip 5");
        let p6 = next_export_clip_path(&dir, "discord_25mb");
        let n6 = p6.file_name().unwrap().to_str().unwrap();
        assert!(n6.starts_with("Clip Nr 6 - "));
        assert!(n6.ends_with(" (Discord 25MB).mp4"));

        fs::write(dir.join("Clip Nr 6 - 2026-12-21 10-00-01.mkv"), b"test").expect("write clip 6");
        let p7 = next_export_clip_path_with_ext(&dir, "high_quality", "mp3");
        let n7 = p7.file_name().unwrap().to_str().unwrap();
        assert!(n7.starts_with("Clip Nr 7 - "));
        assert!(n7.ends_with(" (Hohe Qualitaet).mp3"));

        let _ = fs::remove_dir_all(&dir);
    }
}
