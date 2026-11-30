//! FFmpeg CLI / sidecar integration for video probing, hardware encoder
//! detection, thumbnail caching, audio waveform extraction, lossless trimming,
//! multi-track audio mixing, and Discord size-target exports.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize)]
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
    pub game_volume_pct: u32,
    pub mic_volume_pct: u32,
    pub mic_muted: bool,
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
            let candidates = [
                exe_dir.join("binaries").join(name),
                exe_dir.join(name),
            ];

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

    let preferred: &[(&str, &str)] = if normalized.contains("nvenc") && normalized.contains("av1")
    {
        &[
            ("av1_nvenc", "NVENC AV1"),
            ("hevc_nvenc", "NVENC HEVC"),
            ("h264_nvenc", "NVENC H.264"),
        ]
    } else if normalized.contains("nvenc") && (normalized.contains("hevc") || normalized.contains("265")) {
        &[("hevc_nvenc", "NVENC HEVC"), ("h264_nvenc", "NVENC H.264")]
    } else if normalized.contains("nvenc") {
        &[("h264_nvenc", "NVENC H.264"), ("hevc_nvenc", "NVENC HEVC")]
    } else if normalized.contains("amf") && normalized.contains("av1") {
        &[("av1_amf", "AMD AMF AV1"), ("h264_amf", "AMD AMF")]
    } else if normalized.contains("amf") && (normalized.contains("hevc") || normalized.contains("265")) {
        &[("hevc_amf", "AMD AMF HEVC"), ("h264_amf", "AMD AMF")]
    } else if normalized.contains("amf") {
        &[("h264_amf", "AMD AMF"), ("hevc_amf", "AMD AMF HEVC")]
    } else if normalized.contains("quicksync") || normalized.contains("qsv") {
        if normalized.contains("av1") {
            &[("av1_qsv", "Intel QuickSync AV1"), ("h264_qsv", "Intel QuickSync")]
        } else if normalized.contains("hevc") || normalized.contains("265") {
            &[("hevc_qsv", "Intel QuickSync HEVC"), ("h264_qsv", "Intel QuickSync")]
        } else {
            &[("h264_qsv", "Intel QuickSync"), ("hevc_qsv", "Intel QuickSync HEVC")]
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

/// Computes the deterministic thumbnail cache file path for a given video file.
pub fn cached_thumbnail_path(video_path: &Path, thumb_dir: &Path) -> PathBuf {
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

    thumb_dir.join(format!("{stem}_{size}_{mtime}.jpg"))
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
        let status = new_command("ffmpeg")
            .args(["-v", "error", "-y", "-ss", &seek_str, "-i"])
            .arg(video_path)
            .args(["-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "3"])
            .arg(&thumb_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("Failed to run ffmpeg for thumbnail: {e}"))?;

        let non_empty = fs::metadata(&thumb_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);
        Ok(status.success() && non_empty)
    };

    if run_extract(seek)? {
        return Ok(thumb_path);
    }

    if seek > 0.0 && run_extract(0.0)? {
        return Ok(thumb_path);
    }

    let _ = fs::remove_file(&thumb_path);
    Err(format!(
        "FFmpeg could not extract thumbnail for '{}'",
        video_path.display()
    ))
}

/// Extracts normalized audio peak bars (`0..=100`) from `video_path`.
/// Returns an empty vector if the file has no audio stream.
pub fn extract_waveform(video_path: &Path, bars: usize) -> Result<Vec<u8>, String> {
    if !video_path.is_file() {
        return Err(format!("Video file not found: '{}'", video_path.display()));
    }

    let bar_count = bars.clamp(8, 120);
    let output = new_command("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(video_path)
        .args(["-ac", "1", "-ar", "2000", "-f", "s16le", "-vn", "-"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to run ffmpeg waveform extraction: {e}"))?;

    if output.stdout.len() < 2 {
        return Ok(Vec::new());
    }

    let samples: Vec<i16> = output
        .stdout
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
        .collect();

    if samples.is_empty() {
        return Ok(Vec::new());
    }

    let mut raw_peaks = Vec::with_capacity(bar_count);
    for idx in 0..bar_count {
        let start = idx * samples.len() / bar_count;
        let end = ((idx + 1) * samples.len() / bar_count).max(start + 1).min(samples.len());
        let peak = samples[start..end]
            .iter()
            .map(|s| s.unsigned_abs())
            .max()
            .unwrap_or(0);
        raw_peaks.push(peak);
    }

    let global_max = raw_peaks.iter().copied().max().unwrap_or(0);
    if global_max == 0 {
        return Ok(vec![0; bar_count]);
    }

    let normalized = raw_peaks
        .into_iter()
        .map(|peak| {
            let scaled = (f64::from(peak) / f64::from(global_max)) * 100.0;
            scaled.round().clamp(0.0, 100.0) as u8
        })
        .collect();

    Ok(normalized)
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

fn build_audio_filter(
    audio_tracks: usize,
    game_volume_pct: u32,
    mic_volume_pct: u32,
    mic_muted: bool,
) -> Option<(Vec<String>, bool)> {
    let game_gain = (f64::from(game_volume_pct.min(200)) / 100.0).max(0.0);
    let mic_gain = if mic_muted {
        0.0
    } else {
        (f64::from(mic_volume_pct.min(200)) / 100.0).max(0.0)
    };

    if audio_tracks >= 2 {
        let filter = format!(
            "[0:a:0]volume={game_gain:.2}[g];[0:a:1]volume={mic_gain:.2}[m];[g][m]amix=inputs=2:duration=first:dropout_transition=0[aout]"
        );
        return Some((vec!["-filter_complex".to_string(), filter], true));
    }

    if audio_tracks == 1 && game_volume_pct != 100 {
        return Some((
            vec!["-af".to_string(), format!("volume={game_gain:.2}")],
            false,
        ));
    }

    None
}

/// Trims and exports a clip using either lossless stream copy or a Discord target size preset.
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

    let epoch = current_epoch_secs();
    let mut output_path = exports_dir.join(format!("{stem}_{preset_slug}_{epoch}.mp4"));
    let mut suffix = 1u32;
    while output_path.exists() {
        output_path = exports_dir.join(format!("{stem}_{preset_slug}_{epoch}_{suffix}.mp4"));
        suffix += 1;
    }

    let start_str = format!("{:.3}", params.start_sec.max(0.0));
    let clip_duration = (params.end_sec - params.start_sec).max(0.1);
    let duration_str = format!("{clip_duration:.3}");

    let probe = probe_video(&params.input_path).ok();
    let audio_tracks = probe.as_ref().map(|p| p.audio_tracks).unwrap_or(1);
    let audio_needs_processing =
        params.game_volume_pct != 100 || params.mic_volume_pct != 100 || params.mic_muted;

    if preset_slug == "lossless" {
        let mut cmd = new_command("ffmpeg");
        cmd.args(["-v", "error", "-y", "-ss", &start_str, "-t", &duration_str, "-i"])
            .arg(&params.input_path);

        if audio_needs_processing {
            if let Some((audio_args, is_complex)) = build_audio_filter(
                audio_tracks,
                params.game_volume_pct,
                params.mic_volume_pct,
                params.mic_muted,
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
        let target_mb = if preset_slug == "discord10mb" {
            10.0
        } else {
            25.0
        };
        let audio_kbps: u32 = 128;
        let video_kbps =
            calculate_target_video_bitrate_kbps(target_mb, clip_duration, audio_kbps);

        let available_encoders = detect_hardware_encoders();
        let preferred_codec = map_encoder_label_to_codec(&params.encoder, &available_encoders);

        let run_transcode = |codec: &str| -> Result<(), String> {
            let mut cmd = new_command("ffmpeg");
            cmd.args(["-v", "error", "-y", "-ss", &start_str, "-t", &duration_str, "-i"])
                .arg(&params.input_path);

            let mut used_complex_audio = false;
            if let Some((audio_args, is_complex)) = build_audio_filter(
                audio_tracks,
                params.game_volume_pct,
                params.mic_volume_pct,
                params.mic_muted,
            ) {
                cmd.args(audio_args);
                used_complex_audio = is_complex;
            }

            if used_complex_audio {
                cmd.args(["-map", "0:v:0", "-map", "[aout]"]);
            }

            if video_kbps < 2500 {
                cmd.args(["-vf", "scale=-2:min(ih\\,720)"]);
            }

            let bitrate_str = format!("{video_kbps}k");
            let maxrate_str = format!("{}k", (video_kbps * 115) / 100);
            let bufsize_str = format!("{}k", video_kbps * 2);

            cmd.args([
                "-c:v",
                codec,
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
        assert_eq!(map_encoder_label_to_codec("NVENC AV1", &available), "av1_nvenc");
        assert_eq!(map_encoder_label_to_codec("AMD AMF", &available), "libx264");
        assert_eq!(
            map_encoder_label_to_codec("Intel QuickSync", &["Software (x264)".to_string()]),
            "libx264"
        );
    }
}
