//! Multi-track studio timeline export, keyframe expression compilation,
//! cached LOD filmstrip/waveform extraction, and scoped reverse-proxy generation.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};

use super::{
    build_atempo_chain, calculate_target_video_bitrate_kbps, default_true_bool,
    detect_hardware_encoders, finalize_temp_asset, is_available, map_encoder_label_to_codec,
    new_command, probe_video, sanitize_hex_color, sanitize_transition, unique_temp_asset_path,
    ExportResult,
};

fn default_one_f64() -> f64 {
    1.0
}

fn default_hundred_f64() -> f64 {
    100.0
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportMediaInput {
    pub id: String,
    pub file_path: String,
    pub kind: String,
    #[serde(default)]
    pub audio_streams: usize,
    #[serde(default)]
    pub audio_track_roles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportKeyframePoint {
    pub time_sec: f64,
    pub value: f64,
    pub easing: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct ExportKeyframeChannels {
    #[serde(default)]
    pub position_x: Option<Vec<ExportKeyframePoint>>,
    #[serde(default)]
    pub position_y: Option<Vec<ExportKeyframePoint>>,
    #[serde(default)]
    pub scale_x: Option<Vec<ExportKeyframePoint>>,
    #[serde(default)]
    pub scale_y: Option<Vec<ExportKeyframePoint>>,
    #[serde(default)]
    pub rotation: Option<Vec<ExportKeyframePoint>>,
    #[serde(default)]
    pub opacity: Option<Vec<ExportKeyframePoint>>,
    #[serde(default)]
    pub volume_db: Option<Vec<ExportKeyframePoint>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportCropRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Default for ExportCropRect {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportClipTransform {
    #[serde(default)]
    pub position_x: f64,
    #[serde(default)]
    pub position_y: f64,
    #[serde(default = "default_hundred_f64")]
    pub scale_x: f64,
    #[serde(default = "default_hundred_f64")]
    pub scale_y: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_hundred_f64")]
    pub opacity: f64,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default)]
    pub crop: ExportCropRect,
}

impl Default for ExportClipTransform {
    fn default() -> Self {
        Self {
            position_x: 0.0,
            position_y: 0.0,
            scale_x: 100.0,
            scale_y: 100.0,
            rotation: 0.0,
            opacity: 100.0,
            flip_h: false,
            flip_v: false,
            crop: ExportCropRect::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportClipAdjustments {
    #[serde(default)]
    pub filter_preset: String,
    #[serde(default = "default_hundred_f64")]
    pub filter_intensity: f64,
    #[serde(default)]
    pub brightness: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub vignette: f64,
}

impl Default for ExportClipAdjustments {
    fn default() -> Self {
        Self {
            filter_preset: "none".to_string(),
            filter_intensity: 100.0,
            brightness: 0.0,
            contrast: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            vignette: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct ExportClipAudio {
    #[serde(default)]
    pub volume_db: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    #[serde(default)]
    pub track_volumes_pct: HashMap<String, u32>,
    #[serde(default)]
    pub track_mutes: HashMap<String, bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct ExportTextAnimation {
    #[serde(default)]
    pub in_animation: String,
    #[serde(default)]
    pub in_duration_sec: f64,
    #[serde(default)]
    pub out_animation: String,
    #[serde(default)]
    pub out_duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportTimelineClip {
    pub id: String,
    pub kind: String,
    pub track_id: String,
    pub z_index: i32,
    #[serde(default)]
    pub input_id: Option<String>,
    #[serde(default)]
    pub raster_png_path: Option<String>,
    pub start_sec: f64,
    pub duration_sec: f64,
    #[serde(default)]
    pub source_in_sec: f64,
    #[serde(default)]
    pub source_out_sec: f64,
    #[serde(default = "default_one_f64")]
    pub speed: f64,
    #[serde(default = "default_true_bool")]
    pub keep_pitch: bool,
    #[serde(default)]
    pub reversed: bool,
    #[serde(default)]
    pub audio_detached: bool,
    #[serde(default)]
    pub audio_stream_index: Option<usize>,
    #[serde(default)]
    pub transform: Option<ExportClipTransform>,
    #[serde(default)]
    pub adjustments: Option<ExportClipAdjustments>,
    #[serde(default)]
    pub audio: Option<ExportClipAudio>,
    #[serde(default)]
    pub text_anim: Option<ExportTextAnimation>,
    #[serde(default)]
    pub keyframes: ExportKeyframeChannels,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportTimelineTransition {
    pub track_id: String,
    pub left_clip_id: String,
    pub right_clip_id: String,
    pub transition_type: String,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportCanvasSettings {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub aspect_ratio: String,
    pub background_mode: String,
    pub background_color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TimelineExportPayload {
    pub project_name: String,
    #[serde(default)]
    pub output_dir_hint: Option<String>,
    pub preset: String,
    #[serde(default)]
    pub video_format: Option<String>,
    #[serde(default)]
    pub audio_format: Option<String>,
    #[serde(default)]
    pub in_point_sec: Option<f64>,
    #[serde(default)]
    pub out_point_sec: Option<f64>,
    pub canvas: ExportCanvasSettings,
    #[serde(default)]
    pub inputs: Vec<ExportMediaInput>,
    #[serde(default)]
    pub clips: Vec<ExportTimelineClip>,
    #[serde(default)]
    pub transitions: Vec<ExportTimelineTransition>,
    #[serde(default)]
    pub temp_files_to_cleanup: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportProgressEvent {
    pub progress_pct: f64,
    pub out_time_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ImportedMediaInfo {
    pub file_path: String,
    pub file_name: String,
    pub kind: String,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub audio_tracks: usize,
    #[serde(default)]
    pub audio_track_roles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FilmstripLodTile {
    pub tile_path: String,
    pub interval_sec: f64,
    pub timestamp_sec: f64,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WaveformLodData {
    pub bin_path: String,
    pub stream_index: usize,
    pub sample_rate: u32,
    pub samples_per_peak: usize,
    pub duration_sec: f64,
    pub peaks_base64: String,
}

#[derive(Debug, Clone)]
pub struct ResolvedInput {
    pub id: String,
    pub path: PathBuf,
    pub kind: String,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub has_video: bool,
    pub audio_streams: usize,
    pub audio_track_roles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FfmpegInputArg {
    pub path: PathBuf,
    pub is_image_loop: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FfmpegGraphPlan {
    pub input_args: Vec<FfmpegInputArg>,
    pub filter_complex: String,
    pub has_video: bool,
    pub has_audio: bool,
    pub total_duration_sec: f64,
    pub out_width: u32,
    pub out_height: u32,
    pub out_fps: u32,
}

fn is_neutral_transform(transform: Option<&ExportClipTransform>) -> bool {
    let Some(t) = transform else {
        return true;
    };
    t.position_x.abs() < 0.01
        && t.position_y.abs() < 0.01
        && (t.scale_x - 100.0).abs() < 0.01
        && (t.scale_y - 100.0).abs() < 0.01
        && t.rotation.abs() < 0.01
        && (t.opacity - 100.0).abs() < 0.01
        && !t.flip_h
        && !t.flip_v
        && t.crop.x.abs() < 0.001
        && t.crop.y.abs() < 0.001
        && (t.crop.width - 1.0).abs() < 0.001
        && (t.crop.height - 1.0).abs() < 0.001
}

fn is_neutral_adjustments(adj: Option<&ExportClipAdjustments>) -> bool {
    let Some(a) = adj else {
        return true;
    };
    let preset = a.filter_preset.trim();
    (preset.is_empty() || preset == "none")
        && a.brightness.abs() < 0.01
        && a.contrast.abs() < 0.01
        && a.saturation.abs() < 0.01
        && a.temperature.abs() < 0.01
        && a.vignette.abs() < 0.01
}

fn has_no_keyframes(kf: &ExportKeyframeChannels) -> bool {
    let is_empty = |v: &Option<Vec<ExportKeyframePoint>>| v.as_ref().is_none_or(Vec::is_empty);
    is_empty(&kf.position_x)
        && is_empty(&kf.position_y)
        && is_empty(&kf.scale_x)
        && is_empty(&kf.scale_y)
        && is_empty(&kf.rotation)
        && is_empty(&kf.opacity)
        && is_empty(&kf.volume_db)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedExportFormat {
    pub extension: &'static str,
    pub audio_only: bool,
    pub is_webm: bool,
    pub use_faststart: bool,
    pub audio_codec: &'static str,
    pub audio_is_lossless: bool,
    pub default_audio_kbps: u32,
}

/// Resolves user-selected video container and audio codec options into concrete FFmpeg parameters.
pub fn resolve_export_format(
    video_format: Option<&str>,
    audio_format: Option<&str>,
) -> ResolvedExportFormat {
    let v = video_format
        .unwrap_or("mp4")
        .trim()
        .to_ascii_lowercase();
    let a = audio_format
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    match v.as_str() {
        "none" | "audio" | "audio_only" => match a.as_str() {
            "mp3" => ResolvedExportFormat {
                extension: "mp3",
                audio_only: true,
                is_webm: false,
                use_faststart: false,
                audio_codec: "libmp3lame",
                audio_is_lossless: false,
                default_audio_kbps: 192,
            },
            "wav" | "pcm" => ResolvedExportFormat {
                extension: "wav",
                audio_only: true,
                is_webm: false,
                use_faststart: false,
                audio_codec: "pcm_s16le",
                audio_is_lossless: true,
                default_audio_kbps: 0,
            },
            "flac" => ResolvedExportFormat {
                extension: "flac",
                audio_only: true,
                is_webm: false,
                use_faststart: false,
                audio_codec: "flac",
                audio_is_lossless: true,
                default_audio_kbps: 0,
            },
            "ogg" | "opus" => ResolvedExportFormat {
                extension: "ogg",
                audio_only: true,
                is_webm: false,
                use_faststart: false,
                audio_codec: "libopus",
                audio_is_lossless: false,
                default_audio_kbps: 160,
            },
            _ => ResolvedExportFormat {
                extension: "m4a",
                audio_only: true,
                is_webm: false,
                use_faststart: true,
                audio_codec: "aac",
                audio_is_lossless: false,
                default_audio_kbps: 192,
            },
        },
        "webm" => ResolvedExportFormat {
            extension: "webm",
            audio_only: false,
            is_webm: true,
            use_faststart: false,
            audio_codec: "libopus",
            audio_is_lossless: false,
            default_audio_kbps: 160,
        },
        "mkv" => {
            let (audio_codec, audio_is_lossless, default_audio_kbps) = match a.as_str() {
                "mp3" => ("libmp3lame", false, 192),
                "opus" | "ogg" => ("libopus", false, 160),
                "flac" => ("flac", true, 0),
                "wav" | "pcm" => ("pcm_s16le", true, 0),
                _ => ("aac", false, 192),
            };
            ResolvedExportFormat {
                extension: "mkv",
                audio_only: false,
                is_webm: false,
                use_faststart: false,
                audio_codec,
                audio_is_lossless,
                default_audio_kbps,
            }
        }
        "mov" => {
            let (audio_codec, audio_is_lossless, default_audio_kbps) = match a.as_str() {
                "mp3" => ("libmp3lame", false, 192),
                "flac" => ("flac", true, 0),
                "wav" | "pcm" => ("pcm_s16le", true, 0),
                _ => ("aac", false, 192),
            };
            ResolvedExportFormat {
                extension: "mov",
                audio_only: false,
                is_webm: false,
                use_faststart: true,
                audio_codec,
                audio_is_lossless,
                default_audio_kbps,
            }
        }
        _ => {
            let (audio_codec, audio_is_lossless, default_audio_kbps) = match a.as_str() {
                "mp3" => ("libmp3lame", false, 192),
                "opus" | "ogg" => ("libopus", false, 160),
                "flac" => ("flac", true, 0),
                _ => ("aac", false, 192),
            };
            ResolvedExportFormat {
                extension: "mp4",
                audio_only: false,
                is_webm: false,
                use_faststart: true,
                audio_codec,
                audio_is_lossless,
                default_audio_kbps,
            }
        }
    }
}

/// Returns `true` ONLY when the timeline can be exported via fast FFmpeg lossless stream copy
/// without re-encoding, compositing, audio remixing, or transitions.
pub fn can_lossless_stream_copy(payload: &TimelineExportPayload) -> bool {
    if payload.preset.trim() != "lossless" {
        return false;
    }
    if let Some(vf) = payload.video_format.as_deref() {
        let trimmed = vf.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("mp4") {
            return false;
        }
    }
    if let Some(af) = payload.audio_format.as_deref() {
        let trimmed = af.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("aac") {
            return false;
        }
    }
    if payload.canvas.aspect_ratio.trim() != "original" {
        return false;
    }
    if payload.in_point_sec.is_some() || payload.out_point_sec.is_some() {
        return false;
    }
    if payload.inputs.len() != 1 || payload.clips.len() != 1 || !payload.transitions.is_empty() {
        return false;
    }

    let input = &payload.inputs[0];
    if input.kind != "video" || input.audio_streams >= 2 {
        return false;
    }

    let clip = &payload.clips[0];
    if clip.kind != "video" || clip.z_index != 0 {
        return false;
    }
    if clip.input_id.as_deref() != Some(input.id.as_str()) {
        return false;
    }
    if clip.start_sec.abs() >= 1e-4 {
        return false;
    }
    if (clip.speed - 1.0).abs() >= 0.005 || clip.reversed || clip.audio_detached {
        return false;
    }
    if !is_neutral_transform(clip.transform.as_ref())
        || !is_neutral_adjustments(clip.adjustments.as_ref())
        || !has_no_keyframes(&clip.keyframes)
    {
        return false;
    }
    if let Some(audio) = &clip.audio {
        if audio.muted
            || audio.volume_db.abs() >= 0.05
            || audio.fade_in_sec > 0.04
            || audio.fade_out_sec > 0.04
            || audio.track_volumes_pct.values().any(|&v| v != 100)
            || audio.track_mutes.values().any(|&m| m)
        {
            return false;
        }
    }

    true
}

/// Compiles a keyframe channel into an FFmpeg filter expression evaluated at `t`
/// (or `T` when invoked for `geq` via [`compile_keyframe_ffmpeg_expr_with_var`]).
/// `time_offset` shifts clip-local keyframe timestamps onto the filter's timebase
/// (0.0 for clip-local filters like `scale`/`rotate`/`volume`, `clip.start_sec` for `overlay`).
pub fn compile_keyframe_ffmpeg_expr(
    points: Option<&[ExportKeyframePoint]>,
    default_value: f64,
    time_offset: f64,
) -> String {
    compile_keyframe_ffmpeg_expr_with_var(points, default_value, time_offset, "t")
}

fn compile_keyframe_ffmpeg_expr_with_var(
    points: Option<&[ExportKeyframePoint]>,
    default_value: f64,
    time_offset: f64,
    time_var: &str,
) -> String {
    let Some(raw) = points else {
        return format!("{default_value:.4}");
    };
    if raw.is_empty() {
        return format!("{default_value:.4}");
    }

    let mut pts = raw.to_vec();
    pts.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));

    if pts.len() == 1 {
        return format!("{:.4}", pts[0].value);
    }

    let mut tail = format!("{:.4}", pts[pts.len() - 1].value);
    for idx in (0..pts.len() - 1).rev() {
        let p0 = &pts[idx];
        let p1 = &pts[idx + 1];
        let t0 = p0.time_sec + time_offset;
        let t1 = p1.time_sec + time_offset;
        let dt = (t1 - t0).max(1e-4);
        let v0 = p0.value;
        let dv = p1.value - v0;
        let u = format!("(({time_var}-{t0:.4})/{dt:.4})");

        let seg_expr = match p0.easing.trim() {
            "step" => format!("{v0:.4}"),
            "ease-in" => format!("({v0:.4}+({dv:.4})*pow({u},2))"),
            "ease-out" => format!("({v0:.4}+({dv:.4})*(1-pow(1-{u},2)))"),
            "ease-in-out" => format!(
                "({v0:.4}+({dv:.4})*if(lt({u},0.5),2*pow({u},2),1-pow(-2*{u}+2,2)/2))"
            ),
            _ => format!("({v0:.4}+({dv:.4})*{u})"),
        };
        tail = format!("if(lt({time_var},{t1:.4}),{seg_expr},{tail})");
    }

    let first_t = pts[0].time_sec + time_offset;
    let first_v = pts[0].value;
    format!("if(lte({time_var},{first_t:.4}),{first_v:.4},{tail})")
}

fn keyframe_max_value(points: Option<&[ExportKeyframePoint]>, default_value: f64) -> f64 {
    match points {
        Some(pts) if !pts.is_empty() => pts
            .iter()
            .map(|p| p.value)
            .fold(f64::NEG_INFINITY, f64::max),
        _ => default_value,
    }
}

fn has_keyframes(points: &Option<Vec<ExportKeyframePoint>>) -> bool {
    points.as_ref().is_some_and(|p| !p.is_empty())
}

fn resolve_even_dimensions(width: u32, height: u32, downscale_720: bool) -> (u32, u32) {
    let mut w = width.max(2);
    let mut h = height.max(2);
    if downscale_720 && h > 720 {
        w = ((f64::from(w) * 720.0 / f64::from(h)).round() as u32).max(2);
        h = 720;
    }
    let even_w = (w / 2).max(1) * 2;
    let even_h = (h / 2).max(1) * 2;
    (even_w, even_h)
}

fn build_adjustment_filter_parts(adj: &ExportClipAdjustments) -> Option<(Vec<String>, f64)> {
    let intensity = (adj.filter_intensity / 100.0).clamp(0.0, 1.0);
    if intensity <= 0.005 {
        return None;
    }

    let (pb, pc, ps, preset_cb) = match adj.filter_preset.trim() {
        "cinematic" => (-0.03, 1.16, 0.88, Some((0.04, 0.0, -0.04))),
        "vivid" => (0.02, 1.12, 1.38, None),
        "warm" => (0.02, 1.05, 1.15, Some((0.08, 0.02, -0.06))),
        "cool" => (0.0, 1.06, 0.96, Some((-0.05, 0.0, 0.08))),
        "bw" => (0.0, 1.15, 0.0, None),
        "vintage" => (0.04, 0.92, 0.72, Some((0.09, 0.04, -0.08))),
        "crisp" => (0.0, 1.22, 1.12, None),
        _ => (0.0, 1.0, 1.0, None),
    };

    let b = (pb + adj.brightness / 200.0).clamp(-0.6, 0.6);
    let c = (pc * (1.0 + adj.contrast / 100.0)).clamp(0.3, 2.5);
    let s = (ps * (1.0 + adj.saturation / 100.0)).clamp(0.0, 3.0);

    let mut fx = Vec::new();
    if b.abs() > 0.005 || (c - 1.0).abs() > 0.005 || (s - 1.0).abs() > 0.005 {
        fx.push(format!("eq=brightness={b:.3}:contrast={c:.3}:saturation={s:.3}"));
    }

    let temp_shift = (adj.temperature / 50.0).clamp(-1.0, 1.0) * 0.16;
    let (base_rs, base_gs, base_bs): (f64, f64, f64) = preset_cb.unwrap_or((0.0, 0.0, 0.0));
    let rs = (base_rs + temp_shift).clamp(-0.5, 0.5);
    let gs = base_gs.clamp(-0.5, 0.5);
    let bs = (base_bs - temp_shift).clamp(-0.5, 0.5);
    if rs.abs() > 0.005 || gs.abs() > 0.005 || bs.abs() > 0.005 {
        fx.push(format!("colorbalance=rs={rs:.3}:gs={gs:.3}:bs={bs:.3}"));
    }

    let vig = (adj.vignette / 100.0).clamp(0.0, 1.0);
    if vig > 0.005 {
        let angle = (std::f64::consts::PI / 3.0) * vig;
        fx.push(format!("vignette=angle={angle:.4}"));
    }

    if fx.is_empty() {
        None
    } else {
        Some((fx, intensity))
    }
}

fn apply_adjustments_to_stream(
    in_label: &str,
    adj: &ExportClipAdjustments,
    uid: &str,
    parts: &mut Vec<String>,
) -> String {
    let Some((fx, intensity)) = build_adjustment_filter_parts(adj) else {
        return in_label.to_string();
    };
    let fx_str = fx.join(",");
    if intensity >= 0.995 {
        let out = format!("{uid}_adj");
        parts.push(format!("[{in_label}]{fx_str}[{out}]"));
        out
    } else {
        let orig = format!("{uid}_ao");
        let fin = format!("{uid}_ai");
        let fout = format!("{uid}_af");
        let out = format!("{uid}_ab");
        parts.push(format!("[{in_label}]split[{orig}][{fin}]"));
        parts.push(format!("[{fin}]{fx_str}[{fout}]"));
        let keep = 1.0 - intensity;
        parts.push(format!(
            "[{orig}][{fout}]blend=all_expr='A*{keep:.3}+B*{intensity:.3}'[{out}]"
        ));
        out
    }
}

fn build_text_alpha_expr(
    clip: &ExportTimelineClip,
    base_opacity_expr: &str,
    time_var: &str,
) -> String {
    let Some(anim) = &clip.text_anim else {
        return base_opacity_expr.to_string();
    };
    let dur = clip.duration_sec.max(0.05);
    let mut factors = Vec::new();
    if anim.in_animation == "fade" && anim.in_duration_sec > 0.01 {
        let d = anim.in_duration_sec.min(dur);
        factors.push(format!("if(lt({time_var},{d:.3}),{time_var}/{d:.3},1)"));
    }
    if anim.out_animation == "fade" && anim.out_duration_sec > 0.01 {
        let d = anim.out_duration_sec.min(dur);
        let st = (dur - d).max(0.0);
        factors.push(format!(
            "if(gt({time_var},{st:.3}),max(0,({dur:.3}-{time_var})/{d:.3}),1)"
        ));
    }
    if factors.is_empty() {
        base_opacity_expr.to_string()
    } else {
        format!("({base_opacity_expr})*{}", factors.join("*"))
    }
}

fn build_text_slide_y_offset_expr(clip: &ExportTimelineClip, start_sec: f64) -> Option<String> {
    let anim = clip.text_anim.as_ref()?;
    let dur = clip.duration_sec.max(0.05);
    let mut terms = Vec::new();
    if (anim.in_animation == "slide-up" || anim.in_animation == "slide-down")
        && anim.in_duration_sec > 0.01
    {
        let d = anim.in_duration_sec.min(dur);
        let sign = if anim.in_animation == "slide-up" {
            1.0
        } else {
            -1.0
        };
        let end_t = start_sec + d;
        terms.push(format!(
            "if(between(t,{start_sec:.3},{end_t:.3}),{sign:.1}*60*(1-(t-{start_sec:.3})/{d:.3}),0)"
        ));
    }
    if (anim.out_animation == "slide-up" || anim.out_animation == "slide-down")
        && anim.out_duration_sec > 0.01
    {
        let d = anim.out_duration_sec.min(dur);
        let st = start_sec + (dur - d).max(0.0);
        let end_t = start_sec + dur;
        let sign = if anim.out_animation == "slide-up" {
            -1.0
        } else {
            1.0
        };
        terms.push(format!(
            "if(between(t,{st:.3},{end_t:.3}),{sign:.1}*60*((t-{st:.3})/{d:.3}),0)"
        ));
    }
    if terms.is_empty() {
        None
    } else {
        Some(terms.join("+"))
    }
}

fn build_text_scale_anim_expr(clip: &ExportTimelineClip) -> Option<String> {
    let anim = clip.text_anim.as_ref()?;
    let dur = clip.duration_sec.max(0.05);
    let mut factors = Vec::new();
    if anim.in_animation == "scale-up" && anim.in_duration_sec > 0.01 {
        let d = anim.in_duration_sec.min(dur);
        factors.push(format!("if(lt(t,{d:.3}),0.7+0.3*(t/{d:.3}),1)"));
    }
    if anim.out_animation == "scale-up" && anim.out_duration_sec > 0.01 {
        let d = anim.out_duration_sec.min(dur);
        let st = (dur - d).max(0.0);
        factors.push(format!(
            "if(gt(t,{st:.3}),max(0.7,1-0.3*((t-{st:.3})/{d:.3})),1)"
        ));
    }
    if factors.is_empty() {
        None
    } else {
        Some(factors.join("*"))
    }
}

fn db_to_linear_scalar(db: f64) -> f64 {
    if db <= -60.0 {
        0.0
    } else {
        10.0_f64.powf(db.clamp(-60.0, 24.0) / 20.0)
    }
}

fn build_audio_speed_filters(speed: f64, keep_pitch: bool) -> Vec<String> {
    let s = speed.clamp(0.25, 4.0);
    if (s - 1.0).abs() < 0.01 {
        return Vec::new();
    }
    if keep_pitch {
        build_atempo_chain(s).into_iter().collect()
    } else {
        let rate = (48_000.0 * s).round();
        vec![
            "aresample=48000".to_string(),
            format!("asetrate={rate:.0}"),
            "aresample=48000".to_string(),
        ]
    }
}

fn map_studio_transition(name: &str) -> &'static str {
    match name.trim() {
        "dissolve" => "dissolve",
        "fadeblack" => "fadeblack",
        "slideleft" => "slideleft",
        "slideright" => "slideright",
        "slideup" => "slideup",
        "slidedown" => "slidedown",
        "zoomin" => "zoomin",
        other => sanitize_transition(other),
    }
}

/// Builds acyclic 1-to-1 transition chains per track, safely dropping self-loops,
/// duplicate incoming/outgoing links, and cycle-closing back-edges so no clips are ever dropped.
fn build_acyclic_transition_links<'a>(
    transitions: &'a [ExportTimelineTransition],
    clip_by_id: &HashMap<&'a str, (usize, &'a ExportTimelineClip)>,
    allowed_kinds: &[&str],
) -> (
    HashMap<&'a str, &'a ExportTimelineTransition>,
    HashSet<&'a str>,
) {
    let mut transition_after: HashMap<&'a str, &'a ExportTimelineTransition> = HashMap::new();
    let mut has_incoming: HashSet<&'a str> = HashSet::new();

    for tr in transitions {
        let left_id = tr.left_clip_id.as_str();
        let right_id = tr.right_clip_id.as_str();
        if left_id == right_id {
            continue;
        }
        let (Some(&(_, left)), Some(&(_, right))) =
            (clip_by_id.get(left_id), clip_by_id.get(right_id))
        else {
            continue;
        };
        if left.track_id != tr.track_id
            || right.track_id != tr.track_id
            || !allowed_kinds.contains(&left.kind.as_str())
            || !allowed_kinds.contains(&right.kind.as_str())
        {
            continue;
        }
        if transition_after.contains_key(left_id) || has_incoming.contains(right_id) {
            continue;
        }

        // Walk forward from `right_id` to reject any edge that would close a cycle back to `left_id`.
        let mut creates_cycle = false;
        let mut cursor = right_id;
        let mut steps = 0usize;
        while let Some(next_tr) = transition_after.get(cursor) {
            let next_id = next_tr.right_clip_id.as_str();
            if next_id == left_id {
                creates_cycle = true;
                break;
            }
            cursor = next_id;
            steps += 1;
            if steps > transition_after.len() {
                creates_cycle = true;
                break;
            }
        }
        if creates_cycle {
            continue;
        }

        transition_after.insert(left_id, tr);
        has_incoming.insert(right_id);
    }

    (transition_after, has_incoming)
}

/// Computes `(transition_dur, offset, new_chain_dur)` identically for both video `xfade`
/// and audio `acrossfade` so multi-track A/V stays synchronized across transitions.
fn compute_transition_timing(
    cur_dur: f64,
    left_clip: &ExportTimelineClip,
    right_clip: &ExportTimelineClip,
    chain_start: f64,
    tr_duration_sec: f64,
) -> (f64, f64, f64) {
    let right_dur = right_clip.duration_sec.max(0.05);
    let max_overlap = (cur_dur.min(right_dur) * 0.45).max(0.05);
    let tdur = tr_duration_sec.clamp(0.05, max_overlap);
    let left_end_local = (left_clip.start_sec + left_clip.duration_sec) - chain_start;
    let right_start_local = right_clip.start_sec - chain_start;
    let max_offset = (cur_dur - tdur).max(0.0);
    let offset = if right_start_local < left_end_local - 0.01 {
        right_start_local.max(0.0).min(max_offset)
    } else {
        max_offset
    };
    let new_dur = (offset + right_dur).max(0.05);
    (tdur, offset, new_dur)
}

fn build_reverse_proxy_video_filter(start_sec: f64, end_sec: f64) -> String {
    let sin = start_sec.max(0.0);
    let sout = end_sec.max(sin + 0.05);
    format!(
        "[0:v:0]trim=start={sin:.3}:end={sout:.3},setpts=PTS-STARTPTS,reverse,scale=trunc(iw/2)*2:trunc(ih/2)*2[v]"
    )
}

#[cfg_attr(not(test), allow(dead_code))]
/// Escapes `%` as `%%` (multi-frame sequence patterns only; NOT for single-frame `-update 1` outputs) so FFmpeg's `image2` muxer treats literal `%` characters in
/// directory/file paths safely instead of interpreting them as printf specifiers.
fn escape_ffmpeg_image2_path(path: &Path) -> String {
    path.to_string_lossy().replace('%', "%%")
}

/// Validates that `path` is a regular file strictly inside `allowed_root` after canonicalization,
/// rejecting any `..` (`Component::ParentDir`) traversal or non-canonical fallback.
fn is_safe_cleanup_target(path: &Path, allowed_root: &Path) -> Option<PathBuf> {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return None;
    }
    let canon_root = fs::canonicalize(allowed_root).ok()?;
    let canon_p = fs::canonicalize(path).ok()?;
    if canon_p.starts_with(&canon_root) && canon_p != canon_root && canon_p.is_file() {
        Some(canon_p)
    } else {
        None
    }
}

fn estimate_export_duration(payload: &TimelineExportPayload) -> f64 {
    let raw_end = payload
        .clips
        .iter()
        .map(|c| c.start_sec.max(0.0) + c.duration_sec.max(0.05))
        .fold(0.1_f64, f64::max);
    match (payload.in_point_sec, payload.out_point_sec) {
        (Some(i), Some(o)) if o > i + 0.05 => {
            let s = i.max(0.0);
            let e = o.min(raw_end);
            if e > s + 0.05 {
                (e - s).max(0.1)
            } else {
                raw_end
            }
        }
        (Some(i), None) if i > 0.01 && i < raw_end - 0.05 => (raw_end - i).max(0.1),
        (None, Some(o)) if o > 0.05 && o < raw_end => o.max(0.1),
        _ => raw_end,
    }
}

#[derive(Hash, Eq, PartialEq, Clone, Copy)]
struct StreamKey {
    input_idx: usize,
    is_video: bool,
    stream_idx: usize,
}

struct StreamSplitter {
    labels: HashMap<StreamKey, Vec<String>>,
}

impl StreamSplitter {
    fn new(
        counts: &HashMap<StreamKey, usize>,
        parts: &mut Vec<String>,
    ) -> Self {
        let mut labels = HashMap::new();
        let mut sorted_keys: Vec<StreamKey> = counts.keys().copied().collect();
        sorted_keys.sort_by_key(|k| (k.input_idx, !k.is_video, k.stream_idx));

        for key in sorted_keys {
            let count = counts[&key];
            if count == 0 {
                continue;
            }
            let raw_spec = if key.is_video {
                format!("{}:v:{}", key.input_idx, key.stream_idx)
            } else {
                format!("{}:a:{}", key.input_idx, key.stream_idx)
            };
            if count == 1 {
                labels.insert(key, vec![raw_spec]);
            } else {
                let split_op = if key.is_video { "split" } else { "asplit" };
                let kind_tag = if key.is_video { "v" } else { "a" };
                let mut outs = Vec::with_capacity(count);
                let mut out_brackets = String::new();
                for idx in 0..count {
                    let lbl = format!("sp_{}_{}_{}_{}", key.input_idx, kind_tag, key.stream_idx, idx);
                    out_brackets.push_str(&format!("[{lbl}]"));
                    outs.push(lbl);
                }
                parts.push(format!("[{raw_spec}]{split_op}={count}{out_brackets}"));
                labels.insert(key, outs);
            }
        }
        Self { labels }
    }

    fn take(&mut self, key: StreamKey) -> Option<String> {
        let list = self.labels.get_mut(&key)?;
        if list.is_empty() {
            None
        } else {
            Some(list.remove(0))
        }
    }
}

/// Builds the full multi-input, multi-track FFmpeg `-filter_complex` graph for studio timeline export.
pub fn build_timeline_filter_complex(
    payload: &TimelineExportPayload,
    resolved_inputs: &[ResolvedInput],
    downscale_720: bool,
) -> Result<FfmpegGraphPlan, String> {
    if payload.clips.is_empty() {
        return Err("Timeline contains no clips to export".to_string());
    }

    let (out_w, out_h) = resolve_even_dimensions(
        payload.canvas.width,
        payload.canvas.height,
        downscale_720,
    );
    let out_fps = payload.canvas.fps.clamp(15, 120);

    let mut input_args: Vec<FfmpegInputArg> = Vec::new();
    let mut input_idx_by_id: HashMap<String, usize> = HashMap::new();
    let mut resolved_by_id: HashMap<String, &ResolvedInput> = HashMap::new();

    for resolved in resolved_inputs {
        let idx = input_args.len();
        input_args.push(FfmpegInputArg {
            path: resolved.path.clone(),
            is_image_loop: resolved.kind == "image",
        });
        input_idx_by_id.insert(resolved.id.clone(), idx);
        resolved_by_id.insert(resolved.id.clone(), resolved);
    }

    let skip_video = resolve_export_format(
        payload.video_format.as_deref(),
        payload.audio_format.as_deref(),
    )
    .audio_only;

    let mut text_input_idx_by_clip: HashMap<String, usize> = HashMap::new();
    if !skip_video {
        for clip in &payload.clips {
            if clip.kind == "text" {
                let png = clip
                    .raster_png_path
                    .as_ref()
                    .filter(|p| !p.trim().is_empty())
                    .ok_or_else(|| format!("Text clip '{}' is missing raster_png_path", clip.id))?;
                let idx = input_args.len();
                input_args.push(FfmpegInputArg {
                    path: PathBuf::from(png),
                    is_image_loop: true,
                });
                text_input_idx_by_clip.insert(clip.id.clone(), idx);
            }
        }
    }

    let raw_timeline_end = payload
        .clips
        .iter()
        .map(|c| c.start_sec.max(0.0) + c.duration_sec.max(0.05))
        .fold(0.1_f64, f64::max);

    let blur_bg_clips: Vec<&ExportTimelineClip> = if !skip_video
        && payload.canvas.background_mode == "blur"
    {
        let min_z = payload
            .clips
            .iter()
            .filter(|c| matches!(c.kind.as_str(), "video" | "image" | "freeze"))
            .map(|c| c.z_index)
            .min();
        if let Some(target_z) = min_z {
            let mut list: Vec<&ExportTimelineClip> = payload
                .clips
                .iter()
                .filter(|c| {
                    c.z_index == target_z
                        && matches!(c.kind.as_str(), "video" | "image" | "freeze")
                })
                .collect();
            list.sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
            list
        } else {
            Vec::new()
        }
    } else {
        Vec::new()
    };

    // Count stream usage so shared inputs get clean `split` / `asplit` nodes
    let mut stream_counts: HashMap<StreamKey, usize> = HashMap::new();
    for bg_clip in &blur_bg_clips {
        if let Some(input_id) = &bg_clip.input_id {
            if let Some(&idx) = input_idx_by_id.get(input_id) {
                *stream_counts
                    .entry(StreamKey {
                        input_idx: idx,
                        is_video: true,
                        stream_idx: 0,
                    })
                    .or_insert(0) += 1;
            }
        }
    }

    for clip in &payload.clips {
        match clip.kind.as_str() {
            "video" | "image" | "freeze" => {
                let input_id = clip
                    .input_id
                    .as_ref()
                    .ok_or_else(|| format!("Clip '{}' is missing input_id", clip.id))?;
                let &idx = input_idx_by_id
                    .get(input_id)
                    .ok_or_else(|| format!("Unknown input_id '{}' on clip '{}'", input_id, clip.id))?;
                let resolved = resolved_by_id[input_id];

                if !skip_video && (resolved.has_video || clip.kind == "image") {
                    *stream_counts
                        .entry(StreamKey {
                            input_idx: idx,
                            is_video: true,
                            stream_idx: 0,
                        })
                        .or_insert(0) += 1;
                }

                if clip.kind == "video" && !clip.audio_detached && resolved.audio_streams > 0 {
                    let audio_cfg = clip.audio.as_ref();
                    let globally_muted = audio_cfg.is_some_and(|a| a.muted);
                    if !globally_muted {
                        for s_idx in 0..resolved.audio_streams {
                            let role = resolved
                                .audio_track_roles
                                .get(s_idx)
                                .map(String::as_str)
                                .unwrap_or("game");
                            let track_muted = audio_cfg
                                .and_then(|a| a.track_mutes.get(role).copied())
                                .unwrap_or(false);
                            if !track_muted {
                                *stream_counts
                                    .entry(StreamKey {
                                        input_idx: idx,
                                        is_video: false,
                                        stream_idx: s_idx,
                                    })
                                    .or_insert(0) += 1;
                            }
                        }
                    }
                }
            }
            "audio" => {
                let input_id = clip
                    .input_id
                    .as_ref()
                    .ok_or_else(|| format!("Audio clip '{}' is missing input_id", clip.id))?;
                let &idx = input_idx_by_id
                    .get(input_id)
                    .ok_or_else(|| format!("Unknown input_id '{}' on clip '{}'", input_id, clip.id))?;
                let resolved = resolved_by_id[input_id];
                let s_idx = clip.audio_stream_index.unwrap_or(0);
                let audio_cfg = clip.audio.as_ref();
                let globally_muted = audio_cfg.is_some_and(|a| a.muted);
                let role = resolved
                    .audio_track_roles
                    .get(s_idx)
                    .map(String::as_str)
                    .unwrap_or("game");
                let track_muted = audio_cfg
                    .and_then(|a| a.track_mutes.get(role).copied())
                    .unwrap_or(false);
                if !globally_muted && !track_muted && s_idx < resolved.audio_streams {
                    *stream_counts
                        .entry(StreamKey {
                            input_idx: idx,
                            is_video: false,
                            stream_idx: s_idx,
                        })
                        .or_insert(0) += 1;
                }
            }
            _ => {}
        }
    }

    let mut parts: Vec<String> = Vec::new();
    let mut splitter = StreamSplitter::new(&stream_counts, &mut parts);

    let has_any_visual = !skip_video
        && payload
            .clips
            .iter()
            .any(|c| matches!(c.kind.as_str(), "video" | "image" | "freeze" | "text" | "adjustment"));

    // 1. Canvas background (skipped for audio-only exports)
    let mut cur_v_stack = "bg0".to_string();
    if !skip_video {
        let bg_color = if payload.canvas.background_mode == "color" {
            sanitize_hex_color(&payload.canvas.background_color, "0x000000")
        } else {
            "black".to_string()
        };
        parts.push(format!(
            "color=c={bg_color}:s={out_w}x{out_h}:r={out_fps}:d={raw_timeline_end:.3},format=yuva420p[{cur_v_stack}]"
        ));
    }

    for (bg_idx, bg_clip) in blur_bg_clips.iter().enumerate() {
        if let Some(input_id) = &bg_clip.input_id {
            if let Some(&idx) = input_idx_by_id.get(input_id) {
                if let Some(src_lbl) = splitter.take(StreamKey {
                    input_idx: idx,
                    is_video: true,
                    stream_idx: 0,
                }) {
                    let blur_lbl = format!("bg_blur_{bg_idx}");
                    let next_bg = format!("bg{}", bg_idx + 1);
                    let start = bg_clip.start_sec.max(0.0);
                    let dur = bg_clip.duration_sec.max(0.05);
                    let end = start + dur;
                    let prep = match bg_clip.kind.as_str() {
                        "video" => {
                            let sin = bg_clip.source_in_sec.max(0.0);
                            let sout = bg_clip.source_out_sec.max(sin + 0.05);
                            let spd = bg_clip.speed.clamp(0.25, 4.0);
                            let rev = if bg_clip.reversed { ",reverse" } else { "" };
                            let spdf = if (spd - 1.0).abs() >= 0.01 {
                                format!(",setpts=PTS/{spd:.4}")
                            } else {
                                String::new()
                            };
                            format!(
                                "[{src_lbl}]trim=start={sin:.3}:end={sout:.3},setpts=PTS-STARTPTS{rev}{spdf},fps={out_fps},setsar=1"
                            )
                        }
                        "freeze" => {
                            let ft = bg_clip.source_in_sec.max(0.0);
                            format!(
                                "[{src_lbl}]trim=start={ft:.3}:end={:.3},setpts=PTS-STARTPTS,loop=loop=-1:size=1:start=0,trim=duration={dur:.3},setpts=PTS-STARTPTS,fps={out_fps},setsar=1",
                                ft + 0.05
                            )
                        }
                        _ => format!(
                            "[{src_lbl}]trim=duration={dur:.3},setpts=PTS-STARTPTS,fps={out_fps},setsar=1"
                        ),
                    };
                    parts.push(format!(
                        "{prep},scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},boxblur=24:4,setpts=PTS+{start:.3}/TB[{blur_lbl}]"
                    ));
                    parts.push(format!(
                        "[{cur_v_stack}][{blur_lbl}]overlay=0:0:enable='between(t,{start:.3},{end:.3})':eof_action=pass[{next_bg}]"
                    ));
                    cur_v_stack = next_bg;
                }
            }
        }
    }

    // Helper closure-style builder for a single visual clip's local stream -> (stream_label, x_expr, y_expr)
    let build_visual_clip = |clip: &ExportTimelineClip,
                             clip_idx: usize,
                             time_offset_for_overlay: f64,
                             splitter: &mut StreamSplitter,
                             parts: &mut Vec<String>|
     -> Result<(String, String, String), String> {
        let uid = format!("c{clip_idx}");
        let dur = clip.duration_sec.max(0.05);
        let default_t = ExportClipTransform::default();
        let tr = clip.transform.as_ref().unwrap_or(&default_t);

        let (mut cur, src_w, src_h) = match clip.kind.as_str() {
            "video" => {
                let input_id = clip
                    .input_id
                    .as_ref()
                    .ok_or_else(|| format!("Video clip '{}' is missing input_id", clip.id))?;
                let idx = *input_idx_by_id
                    .get(input_id)
                    .ok_or_else(|| format!("Unknown input_id '{}' on clip '{}'", input_id, clip.id))?;
                let res = *resolved_by_id
                    .get(input_id)
                    .ok_or_else(|| format!("Missing resolved input '{}' on clip '{}'", input_id, clip.id))?;
                let src_lbl = splitter
                    .take(StreamKey {
                        input_idx: idx,
                        is_video: true,
                        stream_idx: 0,
                    })
                    .ok_or_else(|| format!("Video stream exhausted for clip '{}'", clip.id))?;
                let sin = clip.source_in_sec.max(0.0);
                let sout = clip.source_out_sec.max(sin + 0.05);
                let spd = clip.speed.clamp(0.25, 4.0);
                let rev = if clip.reversed { ",reverse" } else { "" };
                let spdf = if (spd - 1.0).abs() >= 0.01 {
                    format!(",setpts=PTS/{spd:.4}")
                } else {
                    String::new()
                };
                let lbl = format!("{uid}_base");
                parts.push(format!(
                    "[{src_lbl}]trim=start={sin:.3}:end={sout:.3},setpts=PTS-STARTPTS{rev}{spdf},fps={out_fps},setsar=1[{lbl}]"
                ));
                (lbl, res.width.max(2), res.height.max(2))
            }
            "freeze" => {
                let input_id = clip
                    .input_id
                    .as_ref()
                    .ok_or_else(|| format!("Freeze clip '{}' is missing input_id", clip.id))?;
                let idx = *input_idx_by_id
                    .get(input_id)
                    .ok_or_else(|| format!("Unknown input_id '{}' on clip '{}'", input_id, clip.id))?;
                let res = *resolved_by_id
                    .get(input_id)
                    .ok_or_else(|| format!("Missing resolved input '{}' on clip '{}'", input_id, clip.id))?;
                let src_lbl = splitter
                    .take(StreamKey {
                        input_idx: idx,
                        is_video: true,
                        stream_idx: 0,
                    })
                    .ok_or_else(|| format!("Video stream exhausted for freeze clip '{}'", clip.id))?;
                let ft = clip.source_in_sec.max(0.0);
                let lbl = format!("{uid}_base");
                parts.push(format!(
                    "[{src_lbl}]trim=start={ft:.3}:end={:.3},setpts=PTS-STARTPTS,loop=loop=-1:size=1:start=0,trim=duration={dur:.3},setpts=PTS-STARTPTS,fps={out_fps},setsar=1[{lbl}]",
                    ft + 0.05
                ));
                (lbl, res.width.max(2), res.height.max(2))
            }
            "image" => {
                let input_id = clip
                    .input_id
                    .as_ref()
                    .ok_or_else(|| format!("Image clip '{}' is missing input_id", clip.id))?;
                let idx = *input_idx_by_id
                    .get(input_id)
                    .ok_or_else(|| format!("Unknown input_id '{}' on clip '{}'", input_id, clip.id))?;
                let res = *resolved_by_id
                    .get(input_id)
                    .ok_or_else(|| format!("Missing resolved input '{}' on clip '{}'", input_id, clip.id))?;
                let src_lbl = splitter
                    .take(StreamKey {
                        input_idx: idx,
                        is_video: true,
                        stream_idx: 0,
                    })
                    .ok_or_else(|| format!("Image stream exhausted for clip '{}'", clip.id))?;
                let lbl = format!("{uid}_base");
                parts.push(format!(
                    "[{src_lbl}]trim=duration={dur:.3},setpts=PTS-STARTPTS,fps={out_fps},setsar=1[{lbl}]"
                ));
                (lbl, res.width.max(2), res.height.max(2))
            }
            "text" => {
                let idx = *text_input_idx_by_clip
                    .get(&clip.id)
                    .ok_or_else(|| format!("Text clip '{}' is missing raster input index", clip.id))?;
                let lbl = format!("{uid}_base");
                parts.push(format!(
                    "[{idx}:v:0]trim=duration={dur:.3},setpts=PTS-STARTPTS,fps={out_fps},setsar=1,format=yuva420p[{lbl}]"
                ));
                (lbl, out_w, out_h)
            }
            other => return Err(format!("Unsupported visual clip kind '{other}'")),
        };

        let mut pre_chain: Vec<String> = Vec::new();

        // Crop (normalized 0..1)
        let cx = tr.crop.x.clamp(0.0, 0.99);
        let cy = tr.crop.y.clamp(0.0, 0.99);
        let cw = tr.crop.width.clamp(0.01, 1.0 - cx);
        let ch = tr.crop.height.clamp(0.01, 1.0 - cy);
        if cx > 0.001 || cy > 0.001 || cw < 0.999 || ch < 0.999 {
            pre_chain.push(format!(
                "crop=max(2\\,trunc(iw*{cw:.4}/2)*2):max(2\\,trunc(ih*{ch:.4}/2)*2):trunc(iw*{cx:.4}):trunc(ih*{cy:.4})"
            ));
        }

        if tr.flip_h {
            pre_chain.push("hflip".to_string());
        }
        if tr.flip_v {
            pre_chain.push("vflip".to_string());
        }

        // Base contain-fit dimensions inside canvas
        let (fit_w, fit_h) = if clip.kind == "text" {
            (out_w, out_h)
        } else {
            let eff_w = (f64::from(src_w) * cw).max(2.0);
            let eff_h = (f64::from(src_h) * ch).max(2.0);
            let scale_fit = (f64::from(out_w) / eff_w).min(f64::from(out_h) / eff_h);
            (
                ((eff_w * scale_fit).round() as u32).max(2),
                ((eff_h * scale_fit).round() as u32).max(2),
            )
        };

        let sx_dyn = has_keyframes(&clip.keyframes.scale_x);
        let sy_dyn = has_keyframes(&clip.keyframes.scale_y);
        let text_scale_anim = if clip.kind == "text" {
            build_text_scale_anim_expr(clip)
        } else {
            None
        };
        let is_dyn_scale = sx_dyn || sy_dyn || text_scale_anim.is_some();

        // Static scale produces constant dimensions and runs before adjustments/geq.
        // For non-text clips, derive contain-fit from FFmpeg's post-autorotate, post-crop `iw`/`ih`
        // so display-oriented portrait/rotated videos are never stretched.
        if !is_dyn_scale {
            if clip.kind == "text" {
                let sw = (((f64::from(fit_w) * tr.scale_x / 100.0).round() as u32).max(2) / 2)
                    .max(1)
                    * 2;
                let sh = (((f64::from(fit_h) * tr.scale_y / 100.0).round() as u32).max(2) / 2)
                    .max(1)
                    * 2;
                if sw != out_w || sh != out_h {
                    pre_chain.push(format!("scale={sw}:{sh}"));
                }
            } else {
                let sx_factor = (tr.scale_x / 100.0).max(0.01);
                let sy_factor = (tr.scale_y / 100.0).max(0.01);
                pre_chain.push(format!(
                    "scale=w='max(2,trunc(iw*min({out_w}/iw,{out_h}/ih)*{sx_factor:.6}/2)*2)':h='max(2,trunc(ih*min({out_w}/iw,{out_h}/ih)*{sy_factor:.6}/2)*2)'"
                ));
            }
        }

        if !pre_chain.is_empty() {
            let next = format!("{uid}_pre");
            parts.push(format!("[{cur}]{}[{next}]", pre_chain.join(",")));
            cur = next;
        }

        // Color adjustments & filter preset (must run on constant-dimension frames before dynamic scale/rotate)
        if let Some(adj) = &clip.adjustments {
            cur = apply_adjustments_to_stream(&cur, adj, &uid, parts);
        }

        // Opacity + text fade animation (geq requires uppercase `T` and constant-dimension frames).
        // Operate directly in YUVA planes (`lum`/`cb`/`cr`/`a`) to avoid a lossy YUV->RGB->YUV round-trip.
        let op_dyn = has_keyframes(&clip.keyframes.opacity);
        let has_text_fade = clip.kind == "text"
            && clip
                .text_anim
                .as_ref()
                .is_some_and(|a| a.in_animation == "fade" || a.out_animation == "fade");
        if op_dyn || tr.opacity < 99.9 || has_text_fade {
            let op_expr = compile_keyframe_ffmpeg_expr_with_var(
                clip.keyframes.opacity.as_deref(),
                tr.opacity,
                0.0,
                "T",
            );
            let norm_op = format!("clip(({op_expr})/100,0,1)");
            let full_alpha_expr = if clip.kind == "text" {
                build_text_alpha_expr(clip, &norm_op, "T")
            } else {
                norm_op
            };
            let next = format!("{uid}_op");
            parts.push(format!(
                "[{cur}]format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*({full_alpha_expr})'[{next}]"
            ));
            cur = next;
        }

        // Dynamic scale (eval=frame) and rotation
        let mut post_chain: Vec<String> = Vec::new();
        if is_dyn_scale {
            let sx_expr = compile_keyframe_ffmpeg_expr(
                clip.keyframes.scale_x.as_deref(),
                tr.scale_x,
                0.0,
            );
            let sy_expr = compile_keyframe_ffmpeg_expr(
                clip.keyframes.scale_y.as_deref(),
                tr.scale_y,
                0.0,
            );
            let anim_mul = text_scale_anim
                .as_ref()
                .map(|e| format!("*({e})"))
                .unwrap_or_default();
            if clip.kind == "text" {
                post_chain.push(format!(
                    "scale=w='max(2,trunc({fit_w}*(({sx_expr})/100){anim_mul}/2)*2)':h='max(2,trunc({fit_h}*(({sy_expr})/100){anim_mul}/2)*2)':eval=frame"
                ));
            } else {
                post_chain.push(format!(
                    "scale=w='max(2,trunc(iw*min({out_w}/iw,{out_h}/ih)*(({sx_expr})/100){anim_mul}/2)*2)':h='max(2,trunc(ih*min({out_w}/iw,{out_h}/ih)*(({sy_expr})/100){anim_mul}/2)*2)':eval=frame"
                ));
            }
        }

        let rot_dyn = has_keyframes(&clip.keyframes.rotation);
        if rot_dyn || tr.rotation.abs() > 0.01 {
            let deg_expr = compile_keyframe_ffmpeg_expr(
                clip.keyframes.rotation.as_deref(),
                tr.rotation,
                0.0,
            );
            let rad_expr = format!("(({deg_expr})*PI/180)");
            post_chain.push("format=yuva420p".to_string());
            if is_dyn_scale {
                // Pad dynamic scale output to a fixed bounding box so `rotate` sees constant frame dimensions
                let max_sx = keyframe_max_value(clip.keyframes.scale_x.as_deref(), tr.scale_x);
                let max_sy = keyframe_max_value(clip.keyframes.scale_y.as_deref(), tr.scale_y);
                let pad_w = (((f64::from(fit_w) * max_sx.max(1.0) / 100.0) + 1e-3).ceil() as u32)
                    .max(2)
                    .div_ceil(2)
                    * 2;
                let pad_h = (((f64::from(fit_h) * max_sy.max(1.0) / 100.0) + 1e-3).ceil() as u32)
                    .max(2)
                    .div_ceil(2)
                    * 2;
                post_chain.push(format!(
                    "pad=w={pad_w}:h={pad_h}:x='(ow-iw)/2':y='(oh-ih)/2':color=black@0.0:eval=frame"
                ));
            }
            if rot_dyn {
                post_chain.push(format!(
                    "rotate='{rad_expr}':ow='hypot(iw,ih)':oh='hypot(iw,ih)':fillcolor=none"
                ));
            } else {
                let rad = tr.rotation * std::f64::consts::PI / 180.0;
                post_chain.push(format!(
                    "rotate={rad:.5}:ow=rotw({rad:.5}):oh=roth({rad:.5}):fillcolor=none"
                ));
            }
        }

        if !post_chain.is_empty() {
            let next = format!("{uid}_xf");
            parts.push(format!("[{cur}]{}[{next}]", post_chain.join(",")));
            cur = next;
        }

        // Overlay x/y expressions (evaluated in overlay's timebase -> shifted by time_offset_for_overlay)
        let px_expr = compile_keyframe_ffmpeg_expr(
            clip.keyframes.position_x.as_deref(),
            tr.position_x,
            time_offset_for_overlay,
        );
        let py_base_expr = compile_keyframe_ffmpeg_expr(
            clip.keyframes.position_y.as_deref(),
            tr.position_y,
            time_offset_for_overlay,
        );
        let py_expr = if clip.kind == "text" {
            if let Some(slide_expr) = build_text_slide_y_offset_expr(clip, time_offset_for_overlay) {
                format!("({py_base_expr})+({slide_expr})")
            } else {
                py_base_expr
            }
        } else {
            py_base_expr
        };

        let x_expr = format!("(W-w)/2+({px_expr})");
        let y_expr = format!("(H-h)/2+({py_expr})");
        Ok((cur, x_expr, y_expr))
    };

    // Index clips and build transition links per track
    let clip_by_id: HashMap<&str, (usize, &ExportTimelineClip)> = payload
        .clips
        .iter()
        .enumerate()
        .map(|(i, c)| (c.id.as_str(), (i, c)))
        .collect();

    let (transition_after, has_incoming_transition) = build_acyclic_transition_links(
        &payload.transitions,
        &clip_by_id,
        &["video", "image", "freeze", "text"],
    );

    // Order clips by z_index ascending, then start_sec ascending
    let mut ordered_indices: Vec<usize> = (0..payload.clips.len()).collect();
    ordered_indices.sort_by(|&a, &b| {
        let ca = &payload.clips[a];
        let cb = &payload.clips[b];
        ca.z_index
            .cmp(&cb.z_index)
            .then(ca.start_sec.total_cmp(&cb.start_sec))
    });

    let mut consumed_in_chain: HashSet<&str> = HashSet::new();

    for &idx in &ordered_indices {
        if skip_video {
            break;
        }
        let clip = &payload.clips[idx];
        if clip.kind == "audio" {
            continue;
        }
        if clip.kind == "adjustment" {
            if let Some(adj) = &clip.adjustments {
                if build_adjustment_filter_parts(adj).is_some() {
                    let start = clip.start_sec.max(0.0);
                    let end = start + clip.duration_sec.max(0.05);
                    let orig = format!("adj{idx}_orig");
                    let fin = format!("adj{idx}_in");
                    parts.push(format!("[{cur_v_stack}]split[{orig}][{fin}]"));
                    let fx_lbl = apply_adjustments_to_stream(&fin, adj, &format!("adj{idx}"), &mut parts);
                    let next_stack = format!("vst_a{idx}");
                    parts.push(format!(
                        "[{orig}][{fx_lbl}]overlay=0:0:enable='between(t,{start:.3},{end:.3})'[{next_stack}]"
                    ));
                    cur_v_stack = next_stack;
                }
            }
            continue;
        }

        if consumed_in_chain.contains(clip.id.as_str()) {
            continue;
        }

        if transition_after.contains_key(clip.id.as_str()) && !has_incoming_transition.contains(clip.id.as_str()) {
            // Walk the transition chain starting at `clip`
            let mut chain: Vec<(usize, &ExportTimelineClip, Option<&ExportTimelineTransition>)> = Vec::new();
            let mut cursor_id = clip.id.as_str();
            loop {
                let Some(&(c_idx, c_ref)) = clip_by_id.get(cursor_id) else {
                    break;
                };
                consumed_in_chain.insert(c_ref.id.as_str());
                let next_tr = transition_after.get(c_ref.id.as_str()).copied();
                chain.push((c_idx, c_ref, next_tr));
                if let Some(tr) = next_tr {
                    if !consumed_in_chain.contains(tr.right_clip_id.as_str()) {
                        cursor_id = tr.right_clip_id.as_str();
                        continue;
                    }
                }
                break;
            }

            let chain_start = chain[0].1.start_sec.max(0.0);
            let mut seg_labels: Vec<String> = Vec::with_capacity(chain.len());
            for (k, (c_idx, c_ref, _)) in chain.iter().enumerate() {
                let seg_dur = c_ref.duration_sec.max(0.05);
                let (cv_lbl, x_expr, y_expr) =
                    build_visual_clip(c_ref, *c_idx, 0.0, &mut splitter, &mut parts)?;
                let canvas_lbl = format!("tc{idx}_{k}_bg");
                let seg_lbl = format!("tc{idx}_{k}_seg");
                parts.push(format!(
                    "color=c=black@0.0:s={out_w}x{out_h}:r={out_fps}:d={seg_dur:.3},format=yuva420p[{canvas_lbl}]"
                ));
                parts.push(format!(
                    "[{canvas_lbl}][{cv_lbl}]overlay=x='{x_expr}':y='{y_expr}':eval=frame:shortest=1[{seg_lbl}]"
                ));
                seg_labels.push(seg_lbl);
            }

            let mut cur_x = seg_labels[0].clone();
            let mut cur_dur = chain[0].1.duration_sec.max(0.05);
            for k in 0..chain.len().saturating_sub(1) {
                let left_clip = chain[k].1;
                let right_clip = chain[k + 1].1;
                let Some(tr) = chain[k].2 else {
                    continue;
                };
                let (tdur, offset, new_dur) = compute_transition_timing(
                    cur_dur,
                    left_clip,
                    right_clip,
                    chain_start,
                    tr.duration_sec,
                );
                let xtype = map_studio_transition(&tr.transition_type);
                let out_x = format!("tc{idx}_xf{k}");
                parts.push(format!(
                    "[{cur_x}][{}]xfade=transition={xtype}:duration={tdur:.3}:offset={offset:.3}[{out_x}]",
                    seg_labels[k + 1]
                ));
                cur_x = out_x;
                cur_dur = new_dur.max(cur_dur);
            }

            let pts_lbl = format!("tc{idx}_pts");
            let next_stack = format!("vst_c{idx}");
            let chain_end = chain_start + cur_dur;
            parts.push(format!("[{cur_x}]setpts=PTS+{chain_start:.3}/TB[{pts_lbl}]"));
            parts.push(format!(
                "[{cur_v_stack}][{pts_lbl}]overlay=0:0:enable='between(t,{chain_start:.3},{chain_end:.3})':eof_action=pass[{next_stack}]"
            ));
            cur_v_stack = next_stack;
        } else if !has_incoming_transition.contains(clip.id.as_str()) {
            let start = clip.start_sec.max(0.0);
            let dur = clip.duration_sec.max(0.05);
            let end = start + dur;
            let (cv_lbl, x_expr, y_expr) =
                build_visual_clip(clip, idx, start, &mut splitter, &mut parts)?;
            let pts_lbl = format!("c{idx}_pts");
            let next_stack = format!("vst_{idx}");
            parts.push(format!("[{cv_lbl}]setpts=PTS+{start:.3}/TB[{pts_lbl}]"));
            parts.push(format!(
                "[{cur_v_stack}][{pts_lbl}]overlay=x='{x_expr}':y='{y_expr}':eval=frame:enable='between(t,{start:.3},{end:.3})':eof_action=pass[{next_stack}]"
            ));
            cur_v_stack = next_stack;
        }
    }

    // Audio pipeline
    let build_clip_audio = |clip: &ExportTimelineClip,
                            clip_idx: usize,
                            splitter: &mut StreamSplitter,
                            parts: &mut Vec<String>|
     -> Option<String> {
        let audio_cfg = clip.audio.as_ref();
        if audio_cfg.is_some_and(|a| a.muted) {
            return None;
        }

        let input_id = clip.input_id.as_ref()?;
        let &in_idx = input_idx_by_id.get(input_id)?;
        let res = resolved_by_id.get(input_id)?;

        let sin = clip.source_in_sec.max(0.0);
        let sout = clip.source_out_sec.max(sin + 0.05);
        let dur = clip.duration_sec.max(0.05);
        let spd = clip.speed.clamp(0.25, 4.0);

        let stream_indices: Vec<usize> = match clip.kind.as_str() {
            "video" if !clip.audio_detached && res.audio_streams > 0 => {
                (0..res.audio_streams).collect()
            }
            "audio" => {
                let s = clip.audio_stream_index.unwrap_or(0);
                if s < res.audio_streams {
                    vec![s]
                } else {
                    Vec::new()
                }
            }
            _ => Vec::new(),
        };

        if stream_indices.is_empty() {
            return None;
        }

        let mut prepared_streams: Vec<String> = Vec::new();
        for s_idx in stream_indices {
            let role = res
                .audio_track_roles
                .get(s_idx)
                .map(String::as_str)
                .unwrap_or("game");
            if audio_cfg
                .and_then(|a| a.track_mutes.get(role).copied())
                .unwrap_or(false)
            {
                continue;
            }
            let src_lbl = splitter.take(StreamKey {
                input_idx: in_idx,
                is_video: false,
                stream_idx: s_idx,
            })?;

            let mut af: Vec<String> = vec![
                format!("atrim=start={sin:.3}:end={sout:.3}"),
                "asetpts=PTS-STARTPTS".to_string(),
            ];
            if clip.reversed {
                af.push("areverse".to_string());
            }
            af.extend(build_audio_speed_filters(spd, clip.keep_pitch));

            let track_pct = audio_cfg
                .and_then(|a| a.track_volumes_pct.get(role).copied())
                .unwrap_or(100);
            let track_gain = (f64::from(track_pct.min(200)) / 100.0).max(0.0);
            if (track_gain - 1.0).abs() > 0.005 {
                af.push(format!("volume={track_gain:.4}"));
            }
            af.push("aresample=48000:async=1:first_pts=0".to_string());
            af.push("aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo".to_string());

            let out_lbl = format!("ca{clip_idx}_s{s_idx}");
            parts.push(format!("[{src_lbl}]{}[{out_lbl}]", af.join(",")));
            prepared_streams.push(out_lbl);
        }

        if prepared_streams.is_empty() {
            return None;
        }

        let mut mixed = if prepared_streams.len() == 1 {
            prepared_streams[0].clone()
        } else {
            let inputs_str: String = prepared_streams
                .iter()
                .map(|l| format!("[{l}]"))
                .collect();
            let out_lbl = format!("ca{clip_idx}_mix");
            parts.push(format!(
                "{inputs_str}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[{out_lbl}]",
                prepared_streams.len()
            ));
            out_lbl
        };

        let mut post_af: Vec<String> = Vec::new();
        let vol_dyn = has_keyframes(&clip.keyframes.volume_db);
        if vol_dyn {
            let db_expr = compile_keyframe_ffmpeg_expr(
                clip.keyframes.volume_db.as_deref(),
                audio_cfg.map_or(0.0, |a| a.volume_db),
                0.0,
            );
            post_af.push(format!(
                "volume='if(lte({db_expr},-60),0,pow(10,({db_expr})/20))':eval=frame"
            ));
        } else if let Some(a) = audio_cfg {
            let lin = db_to_linear_scalar(a.volume_db);
            if (lin - 1.0).abs() > 0.005 {
                post_af.push(format!("volume={lin:.4}"));
            }
        }

        if let Some(a) = audio_cfg {
            let fade_in = a.fade_in_sec.clamp(0.0, dur * 0.45);
            let fade_out = a.fade_out_sec.clamp(0.0, dur * 0.45);
            if fade_in > 0.02 {
                post_af.push(format!("afade=t=in:st=0:d={fade_in:.3}"));
            }
            if fade_out > 0.02 {
                let st = (dur - fade_out).max(0.0);
                post_af.push(format!("afade=t=out:st={st:.3}:d={fade_out:.3}"));
            }
        }

        if !post_af.is_empty() {
            let next = format!("ca{clip_idx}_post");
            parts.push(format!("[{mixed}]{}[{next}]", post_af.join(",")));
            mixed = next;
        }

        Some(mixed)
    };

    let (audio_transition_after, audio_has_incoming) = build_acyclic_transition_links(
        &payload.transitions,
        &clip_by_id,
        &["video", "audio"],
    );

    let mut delayed_audio_labels: Vec<String> = Vec::new();
    let mut audio_consumed: HashSet<&str> = HashSet::new();

    for (idx, clip) in payload.clips.iter().enumerate() {
        if !matches!(clip.kind.as_str(), "video" | "audio") {
            continue;
        }
        if audio_consumed.contains(clip.id.as_str()) {
            continue;
        }

        if audio_transition_after.contains_key(clip.id.as_str())
            && !audio_has_incoming.contains(clip.id.as_str())
        {
            let mut chain: Vec<(usize, &ExportTimelineClip, Option<&ExportTimelineTransition>)> =
                Vec::new();
            let mut cursor_id = clip.id.as_str();
            loop {
                let Some(&(c_idx, c_ref)) = clip_by_id.get(cursor_id) else {
                    break;
                };
                audio_consumed.insert(c_ref.id.as_str());
                let next_tr = audio_transition_after.get(c_ref.id.as_str()).copied();
                chain.push((c_idx, c_ref, next_tr));
                if let Some(tr) = next_tr {
                    if !audio_consumed.contains(tr.right_clip_id.as_str()) {
                        cursor_id = tr.right_clip_id.as_str();
                        continue;
                    }
                }
                break;
            }

            let chain_start = chain[0].1.start_sec.max(0.0);
            let built_audio: Vec<Option<String>> = chain
                .iter()
                .map(|(c_idx, c_ref, _)| build_clip_audio(c_ref, *c_idx, &mut splitter, &mut parts))
                .collect();

            if built_audio.iter().any(Option::is_some) {
                let mut seg_audio: Vec<(String, f64)> = Vec::with_capacity(chain.len());
                for (k, (_, c_ref, _)) in chain.iter().enumerate() {
                    let seg_dur = c_ref.duration_sec.max(0.05);
                    if let Some(albl) = &built_audio[k] {
                        seg_audio.push((albl.clone(), seg_dur));
                    } else {
                        let sil_lbl = format!("asil_{idx}_{k}");
                        parts.push(format!(
                            "anullsrc=r=48000:cl=stereo,atrim=0:{seg_dur:.3},asetpts=PTS-STARTPTS[{sil_lbl}]"
                        ));
                        seg_audio.push((sil_lbl, seg_dur));
                    }
                }

                let mut cur_a = seg_audio[0].0.clone();
                let mut cur_dur = seg_audio[0].1;
                for k in 0..seg_audio.len().saturating_sub(1) {
                    let left_clip = chain[k].1;
                    let right_clip = chain[k + 1].1;
                    let Some(tr) = chain[k].2 else {
                        continue;
                    };
                    let (tdur, offset, new_dur) = compute_transition_timing(
                        cur_dur,
                        left_clip,
                        right_clip,
                        chain_start,
                        tr.duration_sec,
                    );
                    let target_left_dur = (offset + tdur).max(tdur);
                    let left_input_lbl = if target_left_dur < cur_dur - 0.005 {
                        let trim_lbl = format!("axf_trim_{idx}_{k}");
                        parts.push(format!(
                            "[{cur_a}]atrim=0:{target_left_dur:.3},asetpts=PTS-STARTPTS[{trim_lbl}]"
                        ));
                        trim_lbl
                    } else if target_left_dur > cur_dur + 0.005 {
                        let pad_lbl = format!("axf_pad_{idx}_{k}");
                        parts.push(format!(
                            "[{cur_a}]apad,atrim=0:{target_left_dur:.3},asetpts=PTS-STARTPTS[{pad_lbl}]"
                        ));
                        pad_lbl
                    } else {
                        cur_a.clone()
                    };
                    let out_a = format!("axf_{idx}_{k}");
                    parts.push(format!(
                        "[{left_input_lbl}][{}]acrossfade=d={tdur:.3}[{out_a}]",
                        seg_audio[k + 1].0
                    ));
                    cur_a = out_a;
                    cur_dur = new_dur;
                }
                let delay_ms = (chain_start * 1000.0).round() as u64;
                if delay_ms > 5 {
                    let d_lbl = format!("adel_c{idx}");
                    parts.push(format!("[{cur_a}]adelay={delay_ms}|{delay_ms}:all=1[{d_lbl}]"));
                    delayed_audio_labels.push(d_lbl);
                } else {
                    delayed_audio_labels.push(cur_a);
                }
            }
        } else if !audio_has_incoming.contains(clip.id.as_str()) {
            if let Some(albl) = build_clip_audio(clip, idx, &mut splitter, &mut parts) {
                let delay_ms = (clip.start_sec.max(0.0) * 1000.0).round() as u64;
                if delay_ms > 5 {
                    let d_lbl = format!("adel_{idx}");
                    parts.push(format!("[{albl}]adelay={delay_ms}|{delay_ms}:all=1[{d_lbl}]"));
                    delayed_audio_labels.push(d_lbl);
                } else {
                    delayed_audio_labels.push(albl);
                }
            }
        }
    }

    // Range trimming (In / Out points) + final output labels [vout] / [aout]
    let (range_start, range_end) = match (payload.in_point_sec, payload.out_point_sec) {
        (Some(i), Some(o)) if o > i + 0.05 => {
            let s = i.max(0.0);
            let e = o.min(raw_timeline_end);
            if e > s + 0.05 {
                (Some(s), Some(e))
            } else {
                (None, None)
            }
        }
        (Some(i), None) if i > 0.01 && i < raw_timeline_end - 0.05 => (Some(i), Some(raw_timeline_end)),
        (None, Some(o)) if o > 0.05 && o < raw_timeline_end => (Some(0.0), Some(o)),
        _ => (None, None),
    };
    let total_duration_sec = match (range_start, range_end) {
        (Some(s), Some(e)) => (e - s).max(0.1),
        _ => raw_timeline_end.max(0.1),
    };

    if has_any_visual {
        if let (Some(s), Some(e)) = (range_start, range_end) {
            parts.push(format!(
                "[{cur_v_stack}]trim=start={s:.3}:end={e:.3},setpts=PTS-STARTPTS,format=yuv420p[vout]"
            ));
        } else {
            parts.push(format!("[{cur_v_stack}]format=yuv420p[vout]"));
        }
    }

    let has_audio = !delayed_audio_labels.is_empty();
    if has_audio {
        let pre_out = if delayed_audio_labels.len() == 1 {
            delayed_audio_labels[0].clone()
        } else {
            let inputs_str: String = delayed_audio_labels
                .iter()
                .map(|l| format!("[{l}]"))
                .collect();
            let mixed_lbl = "amix_all".to_string();
            parts.push(format!(
                "{inputs_str}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0[{mixed_lbl}]",
                delayed_audio_labels.len()
            ));
            mixed_lbl
        };
        if let (Some(s), Some(e)) = (range_start, range_end) {
            parts.push(format!(
                "[{pre_out}]atrim=start={s:.3}:end={e:.3},asetpts=PTS-STARTPTS,aresample=48000:async=1:first_pts=0[aout]"
            ));
        } else {
            parts.push(format!("[{pre_out}]aresample=48000:async=1:first_pts=0[aout]"));
        }
    }

    Ok(FfmpegGraphPlan {
        input_args,
        filter_complex: parts.join(";"),
        has_video: has_any_visual,
        has_audio,
        total_duration_sec,
        out_width: out_w,
        out_height: out_h,
        out_fps,
    })
}

fn resolve_inputs_from_payload(payload: &TimelineExportPayload) -> Result<Vec<ResolvedInput>, String> {
    let mut resolved = Vec::with_capacity(payload.inputs.len());
    for inp in &payload.inputs {
        let path = PathBuf::from(&inp.file_path);
        if !path.is_file() {
            return Err(format!("Media input not found: '{}'", path.display()));
        }
        if inp.kind == "image" {
            let (w, h) = probe_image_dimensions(&path).unwrap_or((payload.canvas.width, payload.canvas.height));
            resolved.push(ResolvedInput {
                id: inp.id.clone(),
                path,
                kind: inp.kind.clone(),
                width: w.max(2),
                height: h.max(2),
                duration_sec: 5.0,
                has_video: true,
                audio_streams: 0,
                audio_track_roles: Vec::new(),
            });
        } else {
            let probed = probe_video(&path).ok();
            let width = probed.as_ref().map_or(payload.canvas.width, |p| p.width);
            let height = probed.as_ref().map_or(payload.canvas.height, |p| p.height);
            let duration_sec = probed.as_ref().map_or(0.0, |p| p.duration_sec);
            let audio_streams = probed.as_ref().map_or(0, |p| p.audio_tracks);
            resolved.push(ResolvedInput {
                id: inp.id.clone(),
                path,
                kind: inp.kind.clone(),
                width: width.max(2),
                height: height.max(2),
                duration_sec,
                has_video: inp.kind == "video" && width > 0 && height > 0,
                audio_streams,
                audio_track_roles: inp.audio_track_roles.clone(),
            });
        }
    }
    Ok(resolved)
}

fn allocate_export_output_path(
    output_dir: &Path,
    _project_name: &str,
    preset: &str,
    _aspect_ratio: &str,
    ext: &str,
) -> Result<PathBuf, String> {
    let exports_dir = output_dir.join("Exports");
    fs::create_dir_all(&exports_dir)
        .map_err(|e| format!("Failed to create exports directory: {e}"))?;

    Ok(super::next_export_clip_path_with_ext(&exports_dir, preset, ext))
}

fn parse_ffmpeg_progress_line(line: &str) -> Option<(Option<f64>, bool)> {
    let trimmed = line.trim();
    if let Some(val) = trimmed.strip_prefix("out_time_us=") {
        if let Ok(us) = val.trim().parse::<i64>() {
            return Some((Some((us.max(0) as f64) / 1_000_000.0), false));
        }
    }
    if let Some(val) = trimmed.strip_prefix("out_time_ms=") {
        if let Ok(us) = val.trim().parse::<i64>() {
            return Some((Some((us.max(0) as f64) / 1_000_000.0), false));
        }
    }
    if let Some(val) = trimmed.strip_prefix("out_time=") {
        let mut parts = val.trim().split(':');
        if let (Some(h), Some(m), Some(s)) = (parts.next(), parts.next(), parts.next()) {
            if let (Ok(hh), Ok(mm), Ok(ss)) =
                (h.parse::<f64>(), m.parse::<f64>(), s.parse::<f64>())
            {
                return Some((Some((hh * 3600.0 + mm * 60.0 + ss).max(0.0)), false));
            }
        }
    }
    if trimmed == "progress=end" {
        return Some((None, true));
    }
    None
}

struct ChildKillGuard(Option<std::process::Child>);

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn run_ffmpeg_with_progress<F>(
    cmd: &mut std::process::Command,
    total_duration_sec: f64,
    on_progress: &mut F,
) -> Result<(), String>
where
    F: FnMut(ExportProgressEvent),
{
    let child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start FFmpeg export: {e}"))?;
    let mut child_guard = ChildKillGuard(Some(child));

    let stderr_handle = child_guard
        .0
        .as_mut()
        .and_then(|c| c.stderr.take())
        .map(|err| {
            std::thread::spawn(move || {
                let mut buf = String::new();
                let mut reader = BufReader::new(err);
                let _ = Read::read_to_string(&mut reader, &mut buf);
                buf
            })
        });

    let safe_total = total_duration_sec.max(0.1);
    let mut last_time = 0.0_f64;

    if let Some(stdout) = child_guard.0.as_mut().and_then(|c| c.stdout.take()) {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if let Some((maybe_time, is_end)) = parse_ffmpeg_progress_line(&line) {
                if let Some(t) = maybe_time {
                    last_time = t;
                    let pct = ((t / safe_total) * 100.0).clamp(0.0, 99.9);
                    on_progress(ExportProgressEvent {
                        progress_pct: pct,
                        out_time_sec: t,
                    });
                } else if is_end {
                    on_progress(ExportProgressEvent {
                        progress_pct: 100.0,
                        out_time_sec: safe_total.max(last_time),
                    });
                }
            }
        }
    }

    let Some(mut child) = child_guard.0.take() else {
        return Err("FFmpeg child handle unexpectedly missing".to_string());
    };
    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for FFmpeg export: {e}"))?;
    let stderr_text = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if status.success() {
        on_progress(ExportProgressEvent {
            progress_pct: 100.0,
            out_time_sec: safe_total,
        });
        Ok(())
    } else {
        Err(stderr_text.trim().to_string())
    }
}

struct TempFileCleanupGuard {
    paths: Vec<PathBuf>,
    allowed_root: PathBuf,
}

impl Drop for TempFileCleanupGuard {
    fn drop(&mut self) {
        for p in &self.paths {
            if let Some(safe_path) = is_safe_cleanup_target(p, &self.allowed_root) {
                let _ = fs::remove_file(safe_path);
            }
        }
    }
}

struct TempOutputFileGuard(Option<PathBuf>);

impl TempOutputFileGuard {
    fn disarm(&mut self) {
        self.0 = None;
    }
}

impl Drop for TempOutputFileGuard {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = fs::remove_file(p);
        }
    }
}

/// Executes a full studio timeline export with FFmpeg `-progress pipe:1`, hardware encoder
/// fallback to `libx264`, and guaranteed cleanup of temporary raster/script files inside `cache_dir`.
pub fn export_timeline_with_progress<F>(
    payload: &TimelineExportPayload,
    output_dir: &Path,
    encoder_label: &str,
    cache_dir: &Path,
    mut on_progress: F,
) -> Result<ExportResult, String>
where
    F: FnMut(ExportProgressEvent),
{
    if !is_available() {
        return Err("FFmpeg is not installed or not available on PATH".to_string());
    }

    let mut cleanup_guard = TempFileCleanupGuard {
        paths: payload
            .temp_files_to_cleanup
            .iter()
            .map(PathBuf::from)
            .collect(),
        allowed_root: cache_dir.to_path_buf(),
    };

    let fmt = resolve_export_format(
        payload.video_format.as_deref(),
        payload.audio_format.as_deref(),
    );
    let resolved_inputs = resolve_inputs_from_payload(payload)?;
    let output_path = allocate_export_output_path(
        output_dir,
        &payload.project_name,
        &payload.preset,
        &payload.canvas.aspect_ratio,
        fmt.extension,
    )?;
    let exports_dir = output_path.parent().unwrap_or(output_dir);
    let tmp_output_path = unique_temp_asset_path(exports_dir, "export_tmp", fmt.extension);
    let mut tmp_output_guard = TempOutputFileGuard(Some(tmp_output_path.clone()));

    let out_duration_sec: f64;

    if can_lossless_stream_copy(payload)
        && resolved_inputs.iter().all(|r| r.audio_streams < 2)
    {
        let clip = &payload.clips[0];
        let input = &resolved_inputs[0];
        let start_str = format!("{:.3}", clip.source_in_sec.max(0.0));
        let dur = (clip.source_out_sec - clip.source_in_sec).max(0.1);
        let dur_str = format!("{dur:.3}");
        out_duration_sec = dur;

        let mut cmd = new_command("ffmpeg");
        cmd.args([
            "-v",
            "error",
            "-y",
            "-progress",
            "pipe:1",
            "-ss",
            &start_str,
            "-t",
            &dur_str,
            "-i",
        ])
        .arg(&input.path)
        .args(["-c", "copy", "-movflags", "+faststart"])
        .arg(&tmp_output_path);

        run_ffmpeg_with_progress(&mut cmd, dur, &mut on_progress)
            .map_err(|e| format!("FFmpeg lossless export failed: {e}"))?;
    } else {
        let estimated_dur = estimate_export_duration(payload);

        let target_bitrate_kbps = if fmt.audio_only {
            None
        } else {
            match payload.preset.as_str() {
                "discord_10mb" => Some(calculate_target_video_bitrate_kbps(10.0, estimated_dur, 128)),
                "discord_25mb" => Some(calculate_target_video_bitrate_kbps(25.0, estimated_dur, 128)),
                _ => None,
            }
        };
        let downscale_720 = target_bitrate_kbps.is_some_and(|kbps| kbps < 2500);
        let audio_kbps: u32 = if target_bitrate_kbps.is_some() {
            128
        } else {
            fmt.default_audio_kbps
        };

        let plan = build_timeline_filter_complex(payload, &resolved_inputs, downscale_720)?;
        if fmt.audio_only && !plan.has_audio {
            return Err(
                "Dieses Projekt enthält keine Audiospur für einen reinen Audio-Export."
                    .to_string(),
            );
        }
        out_duration_sec = plan.total_duration_sec;

        let filter_script_path = if plan.filter_complex.len() > 6000 {
            fs::create_dir_all(cache_dir)
                .map_err(|e| format!("Failed to create cache dir for filter script: {e}"))?;
            let script_path = unique_temp_asset_path(cache_dir, "filtergraph", "txt");
            fs::write(&script_path, plan.filter_complex.as_bytes())
                .map_err(|e| format!("Failed to write filtergraph script: {e}"))?;
            cleanup_guard.paths.push(script_path.clone());
            Some(script_path)
        } else {
            None
        };

        let available_encoders = detect_hardware_encoders();
        let preferred_codec = if fmt.is_webm {
            "libvpx-vp9"
        } else {
            map_encoder_label_to_codec(encoder_label, &available_encoders)
        };

        let mut run_transcode = |codec: &str| -> Result<(), String> {
            let mut cmd = new_command("ffmpeg");
            cmd.args(["-v", "error", "-y", "-progress", "pipe:1"]);

            for inp in &plan.input_args {
                if inp.is_image_loop {
                    cmd.args(["-loop", "1"]);
                }
                cmd.arg("-i").arg(&inp.path);
            }

            if let Some(script_path) = &filter_script_path {
                cmd.arg("-filter_complex_script").arg(script_path);
            } else {
                cmd.args(["-filter_complex", &plan.filter_complex]);
            }

            if plan.has_video && !fmt.audio_only {
                cmd.args(["-map", "[vout]", "-c:v", codec]);
                if codec == "libvpx-vp9" {
                    if let Some(video_kbps) = target_bitrate_kbps {
                        let bitrate_str = format!("{video_kbps}k");
                        cmd.args(["-b:v", &bitrate_str, "-deadline", "good", "-cpu-used", "4", "-pix_fmt", "yuv420p"]);
                    } else {
                        cmd.args(["-crf", "30", "-b:v", "0", "-deadline", "good", "-cpu-used", "4", "-pix_fmt", "yuv420p"]);
                    }
                } else if let Some(video_kbps) = target_bitrate_kbps {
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
            } else {
                cmd.arg("-vn");
            }

            if plan.has_audio {
                if fmt.audio_is_lossless {
                    cmd.args(["-map", "[aout]", "-c:a", fmt.audio_codec, "-ac", "2"]);
                } else {
                    let audio_br = format!("{audio_kbps}k");
                    cmd.args([
                        "-map",
                        "[aout]",
                        "-c:a",
                        fmt.audio_codec,
                        "-b:a",
                        &audio_br,
                        "-ac",
                        "2",
                    ]);
                }
            } else {
                cmd.arg("-an");
            }

            if fmt.use_faststart {
                cmd.args(["-movflags", "+faststart"]);
            }
            cmd.arg(&tmp_output_path);

            run_ffmpeg_with_progress(&mut cmd, plan.total_duration_sec, &mut on_progress)
        };

        if let Err(primary_err) = run_transcode(preferred_codec) {
            let _ = fs::remove_file(&tmp_output_path);
            if !fmt.is_webm && !fmt.audio_only && preferred_codec != "libx264" {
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

    finalize_temp_asset(&tmp_output_path, &output_path)?;
    tmp_output_guard.disarm();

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
        duration_sec: out_duration_sec,
    })
}

fn cache_key_hash(path: &Path) -> String {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let (size, mtime) = fs::metadata(&canonical)
        .map(|meta| {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            (meta.len(), mtime)
        })
        .unwrap_or((0, 0));

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in canonical.to_string_lossy().as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}_{size}_{mtime}")
}

/// Generates (or returns cached) a reversed `.mp4` proxy segment (`<= 120.0s`) under `<cache_dir>/reversed/`.
pub fn generate_reversed_proxy(
    media_path: &Path,
    cache_dir: &Path,
    start_sec: f64,
    end_sec: f64,
    include_audio: bool,
) -> Result<PathBuf, String> {
    if !media_path.is_file() {
        return Err(format!("Media file not found: '{}'", media_path.display()));
    }
    let dur = end_sec - start_sec;
    if dur <= 0.05 || dur > 120.0 {
        return Err("Reverse proxy segment duration must be between 0.05s and 120.0s".to_string());
    }
    if !is_available() {
        return Err("FFmpeg is not available".to_string());
    }

    let rev_dir = cache_dir.join("reversed");
    fs::create_dir_all(&rev_dir)
        .map_err(|e| format!("Failed to create reverse proxy cache dir: {e}"))?;

    let hash = cache_key_hash(media_path);
    let s_ms = (start_sec.max(0.0) * 1000.0).round() as u64;
    let e_ms = (end_sec.max(0.0) * 1000.0).round() as u64;
    let a_flag = if include_audio { 1 } else { 0 };
    let out_path = rev_dir.join(format!("{hash}_rev_{s_ms}_{e_ms}_a{a_flag}.mp4"));

    if fs::metadata(&out_path).is_ok_and(|m| m.len() > 0) {
        return Ok(out_path);
    }

    let probe = probe_video(media_path).ok();
    let has_video = probe
        .as_ref()
        .is_some_and(|p| p.width > 0 && p.height > 0);
    let has_audio = include_audio && probe.as_ref().is_some_and(|p| p.audio_tracks > 0);
    if !has_video && !has_audio {
        return Err("Media file contains neither video nor audio streams".to_string());
    }

    let sin = start_sec.max(0.0);
    let sout = end_sec.max(sin + 0.05);
    let mut filter_parts = Vec::new();
    if has_video {
        filter_parts.push(build_reverse_proxy_video_filter(sin, sout));
    }
    if has_audio {
        filter_parts.push(format!(
            "[0:a:0]atrim=start={sin:.3}:end={sout:.3},asetpts=PTS-STARTPTS,areverse[a]"
        ));
    }

    let tmp_path = unique_temp_asset_path(&rev_dir, "rev", "mp4");
    let mut cmd = new_command("ffmpeg");
    cmd.args(["-v", "error", "-y", "-i"])
        .arg(media_path)
        .args(["-filter_complex", &filter_parts.join(";")]);

    if has_video {
        cmd.args([
            "-map",
            "[v]",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
        ]);
    } else {
        cmd.arg("-vn");
    }
    if has_audio {
        cmd.args(["-map", "[a]", "-c:a", "aac", "-b:a", "192k"]);
    } else {
        cmd.arg("-an");
    }
    cmd.args(["-movflags", "+faststart"]).arg(&tmp_path);

    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("Failed to generate reverse proxy: {e}")
        })?;

    if out.status.success() && fs::metadata(&tmp_path).is_ok_and(|m| m.len() > 0) {
        finalize_temp_asset(&tmp_path, &out_path)?;
        Ok(out_path)
    } else {
        let _ = fs::remove_file(&tmp_path);
        let err = String::from_utf8_lossy(&out.stderr);
        Err(format!("FFmpeg reverse proxy failed: {}", err.trim()))
    }
}

/// Generates (or returns cached) a single LOD filmstrip frame JPEG at `timestamp_sec`
/// under `<cache_dir>/filmstrip/`.
pub fn generate_filmstrip_lod_tile(
    video_path: &Path,
    cache_dir: &Path,
    interval_sec: f64,
    timestamp_sec: f64,
) -> Result<FilmstripLodTile, String> {
    if !video_path.is_file() {
        return Err(format!("Video file not found: '{}'", video_path.display()));
    }
    if !is_available() {
        return Err("FFmpeg is not available".to_string());
    }

    let safe_interval = interval_sec.clamp(0.1, 10.0);
    let safe_ts = timestamp_sec.max(0.0);
    let bucket_idx = ((safe_ts + 1e-6) / safe_interval).floor() as u64;
    let bucket_ts = (bucket_idx as f64) * safe_interval;

    let strip_dir = cache_dir.join("filmstrip");
    fs::create_dir_all(&strip_dir)
        .map_err(|e| format!("Failed to create filmstrip cache dir: {e}"))?;

    let hash = cache_key_hash(video_path);
    let interval_ms = (safe_interval * 1000.0).round() as u64;
    let bucket_ms = (bucket_ts * 1000.0).round() as u64;
    let tile_path = strip_dir.join(format!("{hash}_lod{interval_ms}_{bucket_ms}.jpg"));

    if fs::metadata(&tile_path).is_ok_and(|m| m.len() > 0) {
        let (w, h) = probe_image_dimensions(&tile_path).unwrap_or((160, 90));
        return Ok(FilmstripLodTile {
            tile_path: tile_path.to_string_lossy().to_string(),
            interval_sec: safe_interval,
            timestamp_sec: bucket_ts,
            width: w,
            height: h,
        });
    }

    let tmp_path = unique_temp_asset_path(&strip_dir, "lod", "jpg");
    // Single-frame output with `-update 1`: pass the raw path (`%%` would be written literally).
    let escaped_tmp_path = tmp_path.to_string_lossy().to_string();
    let ts_str = format!("{bucket_ts:.3}");
    let status = new_command("ffmpeg")
        .args(["-v", "error", "-y", "-ss", &ts_str, "-i"])
        .arg(video_path)
        .args(["-frames:v", "1", "-update", "1", "-vf", "scale=160:-2:flags=fast_bilinear", "-q:v", "5"])
        .arg(&escaped_tmp_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("Failed to generate filmstrip LOD tile: {e}")
        })?;

    if status.success() && fs::metadata(&tmp_path).is_ok_and(|m| m.len() > 0) {
        finalize_temp_asset(&tmp_path, &tile_path)?;
        let (w, h) = probe_image_dimensions(&tile_path).unwrap_or((160, 90));
        Ok(FilmstripLodTile {
            tile_path: tile_path.to_string_lossy().to_string(),
            interval_sec: safe_interval,
            timestamp_sec: bucket_ts,
            width: w,
            height: h,
        })
    } else {
        let _ = fs::remove_file(&tmp_path);
        Err(format!(
            "FFmpeg could not extract LOD tile at {ts_str}s for '{}'",
            video_path.display()
        ))
    }
}

fn pcm_s16le_to_minmax_bytes(pcm_bytes: &[u8], samples_per_peak: usize) -> Vec<u8> {
    if pcm_bytes.len() < 2 {
        return Vec::new();
    }
    let spp = samples_per_peak.clamp(16, 8192);
    let samples: Vec<i16> = pcm_bytes
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    if samples.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::with_capacity((samples.len() / spp + 1) * 4);
    for chunk in samples.chunks(spp) {
        let mut min_v = i16::MAX;
        let mut max_v = i16::MIN;
        for &s in chunk {
            if s < min_v {
                min_v = s;
            }
            if s > max_v {
                max_v = s;
            }
        }
        out.extend_from_slice(&min_v.to_le_bytes());
        out.extend_from_slice(&max_v.to_le_bytes());
    }
    out
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        let triple = (u32::from(b0) << 16) | (u32::from(b1) << 8) | u32::from(b2);
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

/// Extracts and caches binary `Int16` `[min, max]` waveform peaks at `samples_per_peak`
/// (at 8000 Hz mono) under `<cache_dir>/waveform/`.
pub fn extract_waveform_lod_peaks(
    media_path: &Path,
    cache_dir: &Path,
    stream_index: usize,
    samples_per_peak: usize,
) -> Result<WaveformLodData, String> {
    if !media_path.is_file() {
        return Err(format!("Media file not found: '{}'", media_path.display()));
    }
    let spp = samples_per_peak.clamp(16, 8192);
    let sample_rate = 8000u32;

    let wf_dir = cache_dir.join("waveform");
    fs::create_dir_all(&wf_dir)
        .map_err(|e| format!("Failed to create waveform cache dir: {e}"))?;

    let hash = cache_key_hash(media_path);
    let bin_path = wf_dir.join(format!("{hash}_s{stream_index}_spp{spp}.bin"));
    let duration_sec = probe_video(media_path).map(|p| p.duration_sec).unwrap_or(0.0);

    if fs::metadata(&bin_path).is_ok_and(|m| m.len() > 0) {
        let raw = fs::read(&bin_path)
            .map_err(|e| format!("Failed to read cached waveform '{}': {e}", bin_path.display()))?;
        return Ok(WaveformLodData {
            bin_path: bin_path.to_string_lossy().to_string(),
            stream_index,
            sample_rate,
            samples_per_peak: spp,
            duration_sec,
            peaks_base64: encode_base64(&raw),
        });
    }

    if !is_available() {
        return Err("FFmpeg is not available".to_string());
    }

    let map_spec = format!("0:a:{stream_index}");
    let out = new_command("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(media_path)
        .args([
            "-map",
            &map_spec,
            "-ac",
            "1",
            "-ar",
            "8000",
            "-f",
            "s16le",
            "-vn",
            "-",
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to run ffmpeg waveform LOD extraction: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "FFmpeg waveform LOD extraction failed (stream {stream_index}): {}",
            stderr.trim()
        ));
    }

    let peaks_bytes = pcm_s16le_to_minmax_bytes(&out.stdout, spp);
    if !peaks_bytes.is_empty() {
        let tmp_path = unique_temp_asset_path(&wf_dir, "wf", "bin");
        if let Err(e) = fs::write(&tmp_path, &peaks_bytes) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed to write temp waveform cache: {e}"));
        }
        if let Err(e) = finalize_temp_asset(&tmp_path, &bin_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(e);
        }
    }

    Ok(WaveformLodData {
        bin_path: bin_path.to_string_lossy().to_string(),
        stream_index,
        sample_rate,
        samples_per_peak: spp,
        duration_sec,
        peaks_base64: encode_base64(&peaks_bytes),
    })
}

/// Probes image pixel dimensions using `ffprobe` (with 24-byte PNG IHDR fallback).
pub fn probe_image_dimensions(path: &Path) -> Option<(u32, u32)> {
    if let Ok(p) = probe_video(path) {
        if p.width > 0 && p.height > 0 {
            return Some((p.width, p.height));
        }
    }
    let mut file = fs::File::open(path).ok()?;
    let mut bytes = [0u8; 24];
    file.read_exact(&mut bytes).ok()?;
    // PNG IHDR header
    if &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_input(id: &str, kind: &str, audio_streams: usize) -> ExportMediaInput {
        ExportMediaInput {
            id: id.to_string(),
            file_path: format!("{id}.mp4"),
            kind: kind.to_string(),
            audio_streams,
            audio_track_roles: if audio_streams >= 2 {
                vec!["game".to_string(), "mic".to_string()]
            } else {
                vec!["game".to_string()]
            },
        }
    }

    fn base_resolved(id: &str, kind: &str, audio_streams: usize) -> ResolvedInput {
        ResolvedInput {
            id: id.to_string(),
            path: PathBuf::from(format!("{id}.mp4")),
            kind: kind.to_string(),
            width: 1920,
            height: 1080,
            duration_sec: 10.0,
            has_video: kind != "audio",
            audio_streams,
            audio_track_roles: if audio_streams >= 2 {
                vec!["game".to_string(), "mic".to_string()]
            } else {
                vec!["game".to_string()]
            },
        }
    }

    fn base_video_clip(id: &str, input_id: &str, start_sec: f64, dur: f64) -> ExportTimelineClip {
        ExportTimelineClip {
            id: id.to_string(),
            kind: "video".to_string(),
            track_id: "v1".to_string(),
            z_index: 0,
            input_id: Some(input_id.to_string()),
            raster_png_path: None,
            start_sec,
            duration_sec: dur,
            source_in_sec: 0.0,
            source_out_sec: dur,
            speed: 1.0,
            keep_pitch: true,
            reversed: false,
            audio_detached: false,
            audio_stream_index: None,
            transform: Some(ExportClipTransform::default()),
            adjustments: Some(ExportClipAdjustments::default()),
            audio: Some(ExportClipAudio::default()),
            text_anim: None,
            keyframes: ExportKeyframeChannels::default(),
        }
    }

    fn base_payload() -> TimelineExportPayload {
        TimelineExportPayload {
            project_name: "Test".to_string(),
            output_dir_hint: None,
            preset: "lossless".to_string(),
            video_format: None,
            audio_format: None,
            in_point_sec: None,
            out_point_sec: None,
            canvas: ExportCanvasSettings {
                width: 1920,
                height: 1080,
                fps: 60,
                aspect_ratio: "original".to_string(),
                background_mode: "black".to_string(),
                background_color: "#000000".to_string(),
            },
            inputs: vec![base_input("in1", "video", 1)],
            clips: vec![base_video_clip("c1", "in1", 0.0, 5.0)],
            transitions: Vec::new(),
            temp_files_to_cleanup: Vec::new(),
        }
    }

    #[test]
    fn lossless_stream_copy_guard_rejects_edits_and_accepts_clean_main_clip() {
        let mut p = base_payload();
        assert!(can_lossless_stream_copy(&p));

        p.preset = "high_quality".to_string();
        assert!(!can_lossless_stream_copy(&p));
        p.preset = "lossless".to_string();

        p.canvas.aspect_ratio = "9:16".to_string();
        assert!(!can_lossless_stream_copy(&p));
        p.canvas.aspect_ratio = "original".to_string();

        p.clips[0].reversed = true;
        assert!(!can_lossless_stream_copy(&p));
        p.clips[0].reversed = false;

        p.clips[0].audio_detached = true;
        assert!(!can_lossless_stream_copy(&p));
        p.clips[0].audio_detached = false;

        p.clips[0].audio.as_mut().unwrap().fade_in_sec = 0.5;
        assert!(!can_lossless_stream_copy(&p));
        p.clips[0].audio.as_mut().unwrap().fade_in_sec = 0.0;

        p.clips[0].keyframes.opacity = Some(vec![ExportKeyframePoint {
            time_sec: 0.0,
            value: 50.0,
            easing: "linear".to_string(),
        }]);
        assert!(!can_lossless_stream_copy(&p));
        p.clips[0].keyframes.opacity = None;

        assert!(can_lossless_stream_copy(&p));
    }

    #[test]
    fn compiles_keyframe_expressions_across_easings() {
        let expr = compile_keyframe_ffmpeg_expr(
            Some(&[
                ExportKeyframePoint {
                    time_sec: 0.0,
                    value: 0.0,
                    easing: "linear".to_string(),
                },
                ExportKeyframePoint {
                    time_sec: 2.0,
                    value: 100.0,
                    easing: "ease-in-out".to_string(),
                },
                ExportKeyframePoint {
                    time_sec: 4.0,
                    value: 200.0,
                    easing: "step".to_string(),
                },
            ]),
            0.0,
            1.5,
        );
        assert!(expr.contains("lte(t,1.5000)"));
        assert!(expr.contains("lt(t,3.5000)"));
        assert!(expr.contains("lt(t,5.5000)"));
        assert!(expr.contains("pow("));
    }

    #[test]
    fn builds_multi_input_graph_with_transitions_adjustment_and_text() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();
        p.inputs = vec![
            base_input("in1", "video", 2),
            base_input("in2", "video", 1),
        ];

        let mut c1 = base_video_clip("c1", "in1", 0.0, 4.0);
        c1.audio.as_mut().unwrap().track_volumes_pct.insert("mic".to_string(), 150);
        let c2 = base_video_clip("c2", "in2", 3.5, 4.0);

        let mut adj = base_video_clip("adj1", "in1", 1.0, 3.0);
        adj.kind = "adjustment".to_string();
        adj.input_id = None;
        adj.z_index = 2;
        adj.adjustments = Some(ExportClipAdjustments {
            filter_preset: "cinematic".to_string(),
            filter_intensity: 50.0,
            brightness: 10.0,
            contrast: 0.0,
            saturation: 0.0,
            temperature: 20.0,
            vignette: 30.0,
        });

        let mut txt = base_video_clip("txt1", "in1", 0.5, 2.0);
        txt.kind = "text".to_string();
        txt.input_id = None;
        txt.z_index = 3;
        txt.raster_png_path = Some("tmp_txt_1.png".to_string());
        txt.text_anim = Some(ExportTextAnimation {
            in_animation: "fade".to_string(),
            in_duration_sec: 0.3,
            out_animation: "slide-up".to_string(),
            out_duration_sec: 0.3,
        });

        p.clips = vec![c1, c2, adj, txt];
        p.transitions = vec![ExportTimelineTransition {
            track_id: "v1".to_string(),
            left_clip_id: "c1".to_string(),
            right_clip_id: "c2".to_string(),
            transition_type: "dissolve".to_string(),
            duration_sec: 0.5,
        }];

        let resolved = vec![
            base_resolved("in1", "video", 2),
            base_resolved("in2", "video", 1),
        ];
        let plan = build_timeline_filter_complex(&p, &resolved, false)
            .expect("filtergraph should compile");

        assert!(plan.has_video);
        assert!(plan.has_audio);
        assert_eq!(plan.input_args.len(), 3); // in1, in2, tmp_txt_1.png
        assert!(plan.input_args[2].is_image_loop);
        assert!(plan.filter_complex.contains("xfade=transition=dissolve"));
        assert!(plan.filter_complex.contains("acrossfade=d="));
        assert!(plan.filter_complex.contains("blend=all_expr="));
        assert!(plan.filter_complex.contains("vignette="));
        assert!(plan.filter_complex.contains("amix=inputs=2:duration=first:dropout_transition=0:normalize=0"));
        assert!(plan.filter_complex.contains("[vout]"));
        assert!(plan.filter_complex.contains("[aout]"));
    }

    #[test]
    fn builds_reverse_freeze_keyframe_and_detached_audio_chains() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();
        p.canvas.background_mode = "blur".to_string();

        let mut v1 = base_video_clip("v1", "in1", 0.0, 3.0);
        v1.reversed = true;
        v1.audio_detached = true;
        v1.speed = 1.5;
        v1.keyframes.position_x = Some(vec![
            ExportKeyframePoint {
                time_sec: 0.0,
                value: -100.0,
                easing: "linear".to_string(),
            },
            ExportKeyframePoint {
                time_sec: 3.0,
                value: 100.0,
                easing: "linear".to_string(),
            },
        ]);

        let mut frz = base_video_clip("frz1", "in1", 3.0, 2.0);
        frz.kind = "freeze".to_string();
        frz.source_in_sec = 1.25;

        let mut a1 = base_video_clip("a1", "in1", 0.0, 3.0);
        a1.kind = "audio".to_string();
        a1.track_id = "a1".to_string();
        a1.audio_stream_index = Some(0);
        a1.speed = 2.0;
        a1.keep_pitch = false;
        a1.reversed = true;
        a1.keyframes.volume_db = Some(vec![
            ExportKeyframePoint {
                time_sec: 0.0,
                value: -12.0,
                easing: "linear".to_string(),
            },
            ExportKeyframePoint {
                time_sec: 3.0,
                value: 0.0,
                easing: "linear".to_string(),
            },
        ]);

        p.clips = vec![v1, frz, a1];
        let resolved = vec![base_resolved("in1", "video", 1)];
        let plan = build_timeline_filter_complex(&p, &resolved, false)
            .expect("reverse + freeze + detached audio graph should build");

        assert!(plan.filter_complex.contains("split=4")); // blur bg (v1 + frz1) + v1 + frz1 share 0:v:0
        assert!(plan.filter_complex.contains("boxblur="));
        assert!(plan.filter_complex.contains(",reverse,"));
        assert!(plan.filter_complex.contains("loop=loop=-1:size=1:start=0"));
        assert!(plan.filter_complex.contains("areverse"));
        assert!(plan.filter_complex.contains("asetrate=96000"));
        assert!(plan.filter_complex.contains("volume='if(lte("));
        assert!(plan.filter_complex.contains("eval=frame"));
    }

    #[test]
    fn pcm_minmax_and_base64_roundtrip_work() {
        // 4 samples: -1000, 2000, -500, 3000 with spp=2 -> 2 pairs -> 8 bytes
        let mut pcm = Vec::new();
        for s in [-1000_i16, 2000, -500, 3000] {
            pcm.extend_from_slice(&s.to_le_bytes());
        }
        let peaks = pcm_s16le_to_minmax_bytes(&pcm, 16);
        assert_eq!(peaks.len(), 4);
        assert_eq!(i16::from_le_bytes([peaks[0], peaks[1]]), -1000);
        assert_eq!(i16::from_le_bytes([peaks[2], peaks[3]]), 3000);
        assert_eq!(encode_base64(&peaks), "GPy4Cw==");
    }

    #[test]
    fn geq_uses_uppercase_t_for_text_fade_and_opacity_keyframes() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();
        p.inputs = Vec::new();

        let mut txt = base_video_clip("txt1", "in1", 0.0, 3.0);
        txt.kind = "text".to_string();
        txt.input_id = None;
        txt.raster_png_path = Some("txt.png".to_string());
        txt.text_anim = Some(ExportTextAnimation {
            in_animation: "fade".to_string(),
            in_duration_sec: 0.5,
            out_animation: "fade".to_string(),
            out_duration_sec: 0.5,
        });
        txt.keyframes.opacity = Some(vec![
            ExportKeyframePoint {
                time_sec: 0.0,
                value: 20.0,
                easing: "linear".to_string(),
            },
            ExportKeyframePoint {
                time_sec: 3.0,
                value: 100.0,
                easing: "linear".to_string(),
            },
        ]);
        p.clips = vec![txt];

        let plan = build_timeline_filter_complex(&p, &[], false)
            .expect("text fade + opacity keyframes graph should build");

        let geq_segment = plan
            .filter_complex
            .split(';')
            .find(|s| s.contains("geq="))
            .expect("geq filter must be emitted");
        let a_expr = geq_segment
            .split("a='")
            .nth(1)
            .expect("alpha expression in geq");
        assert!(a_expr.contains("if(lte(T,"));
        assert!(a_expr.contains("if(lt(T,0.500),T/0.500,1)"));
        assert!(a_expr.contains("if(gt(T,2.500),max(0,(3.000-T)/0.500),1)"));
        assert!(!a_expr.contains("(t,"));
        assert!(!a_expr.contains(",t/"));
        assert!(!a_expr.contains("-t)"));
    }

    #[test]
    fn animated_scale_runs_after_adjustments_and_pads_before_rotate() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();

        let mut c1 = base_video_clip("c1", "in1", 0.0, 3.0);
        c1.adjustments = Some(ExportClipAdjustments {
            filter_preset: "none".to_string(),
            filter_intensity: 100.0,
            brightness: 15.0,
            contrast: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            vignette: 40.0,
        });
        c1.keyframes.opacity = Some(vec![
            ExportKeyframePoint {
                time_sec: 0.0,
                value: 50.0,
                easing: "linear".to_string(),
            },
            ExportKeyframePoint {
                time_sec: 3.0,
                value: 100.0,
                easing: "linear".to_string(),
            },
        ]);
        c1.keyframes.scale_x = Some(vec![
            ExportKeyframePoint {
                time_sec: 0.0,
                value: 50.0,
                easing: "linear".to_string(),
            },
            ExportKeyframePoint {
                time_sec: 3.0,
                value: 150.0,
                easing: "linear".to_string(),
            },
        ]);
        c1.keyframes.rotation = Some(vec![
            ExportKeyframePoint {
                time_sec: 0.0,
                value: 0.0,
                easing: "linear".to_string(),
            },
            ExportKeyframePoint {
                time_sec: 3.0,
                value: 45.0,
                easing: "linear".to_string(),
            },
        ]);
        p.clips = vec![c1];

        let resolved = vec![base_resolved("in1", "video", 1)];
        let plan = build_timeline_filter_complex(&p, &resolved, false)
            .expect("animated scale + rotate + adjustments + opacity graph should build");

        let fg = &plan.filter_complex;
        let adj_pos = fg.find("eq=").expect("eq adjustment present");
        let geq_pos = fg.find("geq=").expect("geq opacity present");
        let scale_pos = fg.find("scale=w=").expect("dynamic scale present");
        let pad_pos = fg.find("pad=w=").expect("pad before rotate present");
        let rot_pos = fg.find("rotate='").expect("rotate present");

        assert!(adj_pos < scale_pos);
        assert!(geq_pos < scale_pos);
        assert!(scale_pos < pad_pos);
        assert!(pad_pos < rot_pos);
        assert!(fg[pad_pos..rot_pos].contains("eval=frame"));
        assert!(fg[scale_pos..pad_pos].contains("if(lte(t,"));
        assert!(fg[rot_pos..].contains("if(lte(t,"));
    }

    #[test]
    fn transition_between_unmuted_and_muted_clips_pads_silence_without_dangling_pads() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();
        p.inputs = vec![
            base_input("in1", "video", 1),
            base_input("in2", "video", 1),
        ];

        let c1 = base_video_clip("c1", "in1", 0.0, 3.0);
        let mut c2 = base_video_clip("c2", "in2", 2.5, 3.0);
        c2.audio.as_mut().unwrap().muted = true;

        p.clips = vec![c1, c2];
        p.transitions = vec![ExportTimelineTransition {
            track_id: "v1".to_string(),
            left_clip_id: "c1".to_string(),
            right_clip_id: "c2".to_string(),
            transition_type: "dissolve".to_string(),
            duration_sec: 0.5,
        }];

        let resolved = vec![
            base_resolved("in1", "video", 1),
            base_resolved("in2", "video", 1),
        ];
        let plan = build_timeline_filter_complex(&p, &resolved, false)
            .expect("unmuted+muted transition graph should build");

        assert!(plan.has_audio);
        assert!(plan
            .filter_complex
            .contains("anullsrc=r=48000:cl=stereo,atrim=0:3.000,asetpts=PTS-STARTPTS[asil_0_1]"));
        assert!(plan
            .filter_complex
            .contains("[ca0_s0][asil_0_1]acrossfade=d=0.500[axf_0_0]"));
        assert!(!plan.filter_complex.contains("[ca0_post]"));
    }

    #[test]
    fn lossless_stream_copy_rejects_multitrack_audio_inputs() {
        let mut p = base_payload();
        assert!(can_lossless_stream_copy(&p));

        p.inputs[0].audio_streams = 2;
        assert!(!can_lossless_stream_copy(&p));
    }

    #[test]
    fn resolves_video_and_audio_export_formats() {
        let mp4_aac = resolve_export_format(Some("mp4"), Some("aac"));
        assert_eq!(mp4_aac.extension, "mp4");
        assert!(!mp4_aac.audio_only);
        assert!(mp4_aac.use_faststart);
        assert_eq!(mp4_aac.audio_codec, "aac");

        let webm = resolve_export_format(Some("webm"), Some("mp3"));
        assert_eq!(webm.extension, "webm");
        assert!(webm.is_webm);
        assert!(!webm.use_faststart);
        assert_eq!(webm.audio_codec, "libopus");

        let mkv_flac = resolve_export_format(Some("mkv"), Some("flac"));
        assert_eq!(mkv_flac.extension, "mkv");
        assert!(!mkv_flac.use_faststart);
        assert_eq!(mkv_flac.audio_codec, "flac");
        assert!(mkv_flac.audio_is_lossless);

        let mov_wav = resolve_export_format(Some("mov"), Some("wav"));
        assert_eq!(mov_wav.extension, "mov");
        assert!(mov_wav.use_faststart);
        assert_eq!(mov_wav.audio_codec, "pcm_s16le");
        assert!(mov_wav.audio_is_lossless);

        let only_mp3 = resolve_export_format(Some("none"), Some("mp3"));
        assert_eq!(only_mp3.extension, "mp3");
        assert!(only_mp3.audio_only);
        assert!(!only_mp3.use_faststart);
        assert_eq!(only_mp3.audio_codec, "libmp3lame");

        let only_wav = resolve_export_format(Some("none"), Some("wav"));
        assert_eq!(only_wav.extension, "wav");
        assert!(only_wav.audio_only);
        assert!(only_wav.audio_is_lossless);

        let only_m4a = resolve_export_format(Some("none"), Some("m4a"));
        assert_eq!(only_m4a.extension, "m4a");
        assert!(only_m4a.audio_only);
        assert!(only_m4a.use_faststart);

        let only_ogg = resolve_export_format(Some("none"), Some("ogg"));
        assert_eq!(only_ogg.extension, "ogg");
        assert!(only_ogg.audio_only);
        assert_eq!(only_ogg.audio_codec, "libopus");
    }

    #[test]
    fn lossless_stream_copy_rejects_non_default_format() {
        let mut p = base_payload();
        assert!(can_lossless_stream_copy(&p));

        p.video_format = Some("mkv".to_string());
        assert!(!can_lossless_stream_copy(&p));
        p.video_format = Some("mp4".to_string());
        assert!(can_lossless_stream_copy(&p));

        p.audio_format = Some("mp3".to_string());
        assert!(!can_lossless_stream_copy(&p));
    }

    #[test]
    fn audio_only_filter_graph_omits_video_output() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();
        p.video_format = Some("none".to_string());
        p.audio_format = Some("mp3".to_string());

        let resolved = vec![base_resolved("in1", "video", 1)];
        let plan = build_timeline_filter_complex(&p, &resolved, false)
            .expect("audio-only graph should build");

        assert!(!plan.has_video);
        assert!(plan.has_audio);
        assert!(!plan.filter_complex.contains("[vout]"));
        assert!(plan.filter_complex.contains("[aout]"));
    }

    #[test]
    fn temp_file_cleanup_guard_rejects_parent_dir_traversal_and_external_paths() {
        let base = std::env::temp_dir().join(format!(
            "clipmaid_cleanup_guard_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        let cache_dir = base.join("cache");
        fs::create_dir_all(&cache_dir).expect("create cache dir");

        let outside_file = base.join("important.mp4");
        let inside_file = cache_dir.join("overlay_tmp.png");
        fs::write(&outside_file, b"keep-me").expect("write outside");
        fs::write(&inside_file, b"delete-me").expect("write inside");

        let traversal_path = cache_dir.join("..").join("important.mp4");
        assert!(is_safe_cleanup_target(&traversal_path, &cache_dir).is_none());
        assert!(is_safe_cleanup_target(&outside_file, &cache_dir).is_none());
        assert!(is_safe_cleanup_target(&inside_file, &cache_dir).is_some());

        {
            let _guard = TempFileCleanupGuard {
                paths: vec![traversal_path, outside_file.clone(), inside_file.clone()],
                allowed_root: cache_dir.clone(),
            };
        }

        assert!(outside_file.is_file(), "outside file must not be deleted");
        assert!(!inside_file.exists(), "inside file must be cleaned up");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn reverse_proxy_filter_forces_even_dimensions() {
        let vf = build_reverse_proxy_video_filter(1.25, 4.75);
        assert!(vf.contains("trim=start=1.250:end=4.750"));
        assert!(vf.contains(",reverse,scale=trunc(iw/2)*2:trunc(ih/2)*2[v]"));
    }

    #[test]
    fn image2_path_escapes_percent_signs() {
        let p = PathBuf::from(r"C:\Users\100%Gamer\AppData\Local\clipmaid\lod_50%.jpg");
        assert_eq!(
            escape_ffmpeg_image2_path(&p),
            r"C:\Users\100%%Gamer\AppData\Local\clipmaid\lod_50%%.jpg"
        );
    }

    #[test]
    fn transition_cycles_and_self_loops_break_safely_without_dropping_clips() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();
        p.inputs = vec![
            base_input("in1", "video", 1),
            base_input("in2", "video", 1),
            base_input("in3", "video", 1),
        ];
        p.clips = vec![
            base_video_clip("c1", "in1", 0.0, 3.0),
            base_video_clip("c2", "in2", 2.5, 3.0),
            base_video_clip("c3", "in3", 6.0, 2.0),
        ];
        // Cycle c1 -> c2 -> c1 plus self-loop c3 -> c3
        p.transitions = vec![
            ExportTimelineTransition {
                track_id: "v1".to_string(),
                left_clip_id: "c1".to_string(),
                right_clip_id: "c2".to_string(),
                transition_type: "dissolve".to_string(),
                duration_sec: 0.5,
            },
            ExportTimelineTransition {
                track_id: "v1".to_string(),
                left_clip_id: "c2".to_string(),
                right_clip_id: "c1".to_string(),
                transition_type: "dissolve".to_string(),
                duration_sec: 0.5,
            },
            ExportTimelineTransition {
                track_id: "v1".to_string(),
                left_clip_id: "c3".to_string(),
                right_clip_id: "c3".to_string(),
                transition_type: "dissolve".to_string(),
                duration_sec: 0.5,
            },
        ];

        let resolved = vec![
            base_resolved("in1", "video", 1),
            base_resolved("in2", "video", 1),
            base_resolved("in3", "video", 1),
        ];
        let plan = build_timeline_filter_complex(&p, &resolved, false)
            .expect("cyclic transitions must break safely");

        assert!(plan.filter_complex.contains("xfade=transition=dissolve"));
        // All 3 clips must be present in the filtergraph (none silently dropped).
        assert!(plan.filter_complex.contains("[c0_base]"));
        assert!(plan.filter_complex.contains("[c1_base]"));
        assert!(plan.filter_complex.contains("[c2_base]"));
        assert!(plan.filter_complex.contains("[ca2_s0]"));
    }

    #[test]
    fn audio_transition_trims_left_stream_to_match_video_xfade_overlap_offset() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();
        p.inputs = vec![
            base_input("in1", "video", 1),
            base_input("in2", "video", 1),
        ];
        // c1=[0..4], c2=[3..7] (1.0s overlap) with 0.5s transition -> offset=3.0, left audio must trim to 3.5s
        p.clips = vec![
            base_video_clip("c1", "in1", 0.0, 4.0),
            base_video_clip("c2", "in2", 3.0, 4.0),
        ];
        p.transitions = vec![ExportTimelineTransition {
            track_id: "v1".to_string(),
            left_clip_id: "c1".to_string(),
            right_clip_id: "c2".to_string(),
            transition_type: "dissolve".to_string(),
            duration_sec: 0.5,
        }];

        let resolved = vec![
            base_resolved("in1", "video", 1),
            base_resolved("in2", "video", 1),
        ];
        let plan = build_timeline_filter_complex(&p, &resolved, false)
            .expect("overlapped transition graph should build");

        assert!(plan
            .filter_complex
            .contains("xfade=transition=dissolve:duration=0.500:offset=3.000"));
        assert!(plan
            .filter_complex
            .contains("atrim=0:3.500,asetpts=PTS-STARTPTS[axf_trim_0_0]"));
        assert!(plan
            .filter_complex
            .contains("[axf_trim_0_0][ca1_s0]acrossfade=d=0.500[axf_0_0]"));
    }

    #[test]
    fn geq_preserves_yuv_planes_and_audio_clip_respects_track_controls() {
        let mut p = base_payload();
        p.preset = "high_quality".to_string();
        p.inputs = vec![base_input("in1", "video", 2)];

        let mut c1 = base_video_clip("c1", "in1", 0.0, 4.0);
        c1.audio_detached = true;
        c1.transform.as_mut().unwrap().opacity = 50.0;

        let mut a1 = base_video_clip("a1", "in1", 0.0, 4.0);
        a1.kind = "audio".to_string();
        a1.track_id = "a1".to_string();
        a1.audio_stream_index = Some(1);
        a1.audio
            .as_mut()
            .unwrap()
            .track_volumes_pct
            .insert("mic".to_string(), 150);

        let mut a2 = base_video_clip("a2", "in1", 0.0, 4.0);
        a2.kind = "audio".to_string();
        a2.track_id = "a2".to_string();
        a2.audio_stream_index = Some(0);
        a2.audio
            .as_mut()
            .unwrap()
            .track_mutes
            .insert("game".to_string(), true);

        p.clips = vec![c1, a1, a2];
        let resolved = vec![base_resolved("in1", "video", 2)];
        let plan = build_timeline_filter_complex(&p, &resolved, false)
            .expect("graph should build");

        assert!(plan
            .filter_complex
            .contains("geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='"));
        assert!(!plan.filter_complex.contains("geq=r="));
        assert!(plan.filter_complex.contains("volume=1.5000"));
        assert!(!plan.filter_complex.contains("[ca2_s0]"));
    }

    #[test]
    fn estimate_export_duration_handles_single_bound_trims() {
        let mut p = base_payload();
        p.clips = vec![base_video_clip("c1", "in1", 0.0, 20.0)];

        p.in_point_sec = Some(5.0);
        p.out_point_sec = None;
        assert!((estimate_export_duration(&p) - 15.0).abs() < 1e-6);

        p.in_point_sec = None;
        p.out_point_sec = Some(8.0);
        assert!((estimate_export_duration(&p) - 8.0).abs() < 1e-6);

        p.in_point_sec = Some(3.0);
        p.out_point_sec = Some(12.0);
        assert!((estimate_export_duration(&p) - 9.0).abs() < 1e-6);
    }
}
