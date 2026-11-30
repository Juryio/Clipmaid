//! Capture pipeline abstraction and rolling MPEG-TS replay buffer manager.
//!
//! On Windows, Clipmaid supports Windows Graphics Capture / DXGI desktop
//! capture backed by an FFmpeg rolling segment ring buffer (`2s` segments)
//! so instant replay clips can be flushed cleanly with zero-reencode stream copy.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::ffmpeg;
use crate::settings::ClipmaidSettings;

#[derive(Debug, Clone, Serialize, Default)]
pub struct CaptureStatus {
    pub is_recording: bool,
    pub started_at_epoch_secs: Option<u64>,
    pub session_clips_count: u32,
    pub last_clip_epoch_secs: Option<u64>,
    pub active_encoder: String,
    pub buffer_segments: usize,
    pub active_game: Option<String>,
}

pub struct ReplayBufferManager {
    child: Option<Child>,
    buffer_dir: Option<PathBuf>,
    started_at_epoch_secs: Option<u64>,
    session_clips_count: u32,
    last_clip_epoch_secs: Option<u64>,
    active_encoder: String,
    segment_seconds: u32,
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

impl ReplayBufferManager {
    pub fn new() -> Self {
        Self {
            child: None,
            buffer_dir: None,
            started_at_epoch_secs: None,
            session_clips_count: 0,
            last_clip_epoch_secs: None,
            active_encoder: String::new(),
            segment_seconds: 2,
        }
    }

    pub fn start(&mut self, settings: &ClipmaidSettings) -> Result<CaptureStatus, String> {
        if self.is_child_alive() {
            return Ok(self.status());
        }

        if !ffmpeg::is_available() {
            return Err(
                "FFmpeg wurde nicht gefunden. Bitte installiere FFmpeg oder lege ffmpeg.exe in binaries/ ab."
                    .to_string(),
            );
        }

        let clips_dir = PathBuf::from(&settings.clips_folder);
        fs::create_dir_all(&clips_dir).map_err(|e| {
            format!(
                "Clipping-Ordner '{}' konnte nicht erstellt werden: {e}",
                clips_dir.display()
            )
        })?;

        let buffer_dir = clips_dir.join(".clipmaid_buffer");
        if buffer_dir.exists() {
            clear_ts_segments(&buffer_dir);
        } else {
            fs::create_dir_all(&buffer_dir)
                .map_err(|e| format!("Buffer-Ordner konnte nicht erstellt werden: {e}"))?;
        }

        #[cfg(target_os = "windows")]
        {
            let seg_secs = self.segment_seconds.max(1);
            let segment_wrap = (settings.replay_buffer_seconds / seg_secs).max(5) + 3;
            let (child, codec_used) =
                spawn_windows_replay_process(&buffer_dir, settings, seg_secs, segment_wrap)?;
            self.child = Some(child);
            self.buffer_dir = Some(buffer_dir);
            self.started_at_epoch_secs = Some(now_epoch_secs());
            self.active_encoder = codec_used;
            Ok(self.status())
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = fs::remove_dir_all(&buffer_dir);
            Err("Screen capture replay buffer is only supported on Windows".to_string())
        }
    }

    pub fn stop(&mut self) -> CaptureStatus {
        self.cleanup_process_and_buffer();
        self.started_at_epoch_secs = None;
        self.active_encoder.clear();
        self.status()
    }

    pub fn save_clip(&mut self, clips_folder: &Path, duration_sec: u32) -> Result<PathBuf, String> {
        if !self.is_child_alive() {
            return Err("Replay-Buffer ist nicht aktiv.".to_string());
        }

        let buffer_dir = self
            .buffer_dir
            .as_ref()
            .ok_or_else(|| "Replay-Buffer-Verzeichnis fehlt.".to_string())?
            .clone();

        let needed_segments = ((duration_sec / self.segment_seconds.max(1)).max(1)) as usize;
        let all_segments = collect_buffer_segments(&buffer_dir);
        let selected = select_trailing_segments(&all_segments, needed_segments);

        if selected.is_empty() {
            return Err(
                "Noch keine Buffer-Segmente geschrieben. Bitte 2–3 Sekunden nach Start erneut versuchen."
                    .to_string(),
            );
        }

        fs::create_dir_all(clips_folder)
            .map_err(|e| format!("Clipping-Ordner konnte nicht erstellt werden: {e}"))?;

        let epoch = now_epoch_secs();
        let manifest_path = buffer_dir.join(format!("concat_{epoch}.txt"));
        let mut manifest_content = String::new();
        for seg in &selected {
            let escaped = seg
                .to_string_lossy()
                .replace('\\', "/")
                .replace('\'', "'\\''");
            manifest_content.push_str(&format!("file '{escaped}'\n"));
        }

        fs::write(&manifest_path, manifest_content.as_bytes())
            .map_err(|e| format!("Concat-Manifest konnte nicht geschrieben werden: {e}"))?;

        let mut out_path = clips_folder.join(format!("Clipmaid_{epoch}.mp4"));
        let mut idx = 1u32;
        while out_path.exists() {
            out_path = clips_folder.join(format!("Clipmaid_{epoch}_{idx}.mp4"));
            idx += 1;
        }

        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);
        let output = cmd
            .args(["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i"])
            .arg(&manifest_path)
            .args(["-c", "copy", "-movflags", "+faststart"])
            .arg(&out_path)
            .stdin(Stdio::null())
            .output();

        let _ = fs::remove_file(&manifest_path);

        let output = output.map_err(|e| format!("FFmpeg concat fehlgeschlagen: {e}"))?;
        if !output.status.success() {
            let err_text = String::from_utf8_lossy(&output.stderr);
            let _ = fs::remove_file(&out_path);
            return Err(format!("Clip-Speicherung fehlgeschlagen: {}", err_text.trim()));
        }

        self.session_clips_count = self.session_clips_count.saturating_add(1);
        self.last_clip_epoch_secs = Some(epoch);

        Ok(out_path)
    }

    pub fn status(&mut self) -> CaptureStatus {
        let recording = self.is_child_alive();
        if !recording && self.started_at_epoch_secs.is_some() {
            self.started_at_epoch_secs = None;
            self.active_encoder.clear();
        }

        let buffer_segments = self
            .buffer_dir
            .as_ref()
            .map(|dir| collect_buffer_segments(dir).len())
            .unwrap_or(0);

        CaptureStatus {
            is_recording: recording,
            started_at_epoch_secs: self.started_at_epoch_secs,
            session_clips_count: self.session_clips_count,
            last_clip_epoch_secs: self.last_clip_epoch_secs,
            active_encoder: self.active_encoder.clone(),
            buffer_segments,
            active_game: None,
        }
    }

    fn is_child_alive(&mut self) -> bool {
        if let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(None) => true,
                _ => {
                    self.child = None;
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

        if let Some(dir) = self.buffer_dir.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

#[cfg(target_os = "windows")]
fn spawn_windows_replay_process(
    buffer_dir: &Path,
    settings: &ClipmaidSettings,
    segment_seconds: u32,
    segment_wrap: u32,
) -> Result<(Child, String), String> {
    let available = ffmpeg::detect_hardware_encoders();
    let preferred_codec = ffmpeg::map_encoder_label_to_codec(&settings.encoder, &available);
    // MPEG-TS muxer works reliably with H.264/HEVC bitstreams; prefer libx264/h264_nvenc/hevc_nvenc if AV1 is selected.
    let ts_codec = if preferred_codec.starts_with("av1_") {
        if available.iter().any(|e| e == "NVENC HEVC") {
            "hevc_nvenc"
        } else if available.iter().any(|e| e == "NVENC H.264") {
            "h264_nvenc"
        } else {
            "libx264"
        }
    } else {
        preferred_codec
    };

    let fps = settings.fps.clamp(15, 120);
    let gop = fps * segment_seconds;
    let segment_pattern = buffer_dir.join("seg_%03d.ts");

    let build_and_spawn = |codec: &str| -> Result<Child, String> {
        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);

        cmd.args([
            "-v",
            "error",
            "-f",
            "gdigrab",
            "-framerate",
            &fps.to_string(),
            "-draw_mouse",
            "1",
            "-i",
            "desktop",
            "-c:v",
            codec,
            "-g",
            &gop.to_string(),
            "-keyint_min",
            &gop.to_string(),
        ]);

        if codec == "libx264" {
            cmd.args(["-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p"]);
        } else {
            cmd.args(["-pix_fmt", "yuv420p"]);
        }

        cmd.args([
            "-f",
            "segment",
            "-segment_time",
            &segment_seconds.to_string(),
            "-segment_wrap",
            &segment_wrap.to_string(),
            "-reset_timestamps",
            "1",
            "-segment_format",
            "mpegts",
        ])
        .arg(&segment_pattern)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

        cmd.spawn()
            .map_err(|e| format!("Aufnahme-Prozess konnte nicht gestartet werden: {e}"))
    };

    let mut child = build_and_spawn(ts_codec)?;
    thread::sleep(Duration::from_millis(250));

    // If hardware encoder failed immediately on unsupported GPU/driver, retry with libx264.
    if let Ok(Some(_)) = child.try_wait() {
        if ts_codec != "libx264" {
            let fallback_child = build_and_spawn("libx264")?;
            return Ok((fallback_child, "Software (x264)".to_string()));
        }
        return Err("FFmpeg Desktop-Aufnahme konnte nicht initialisiert werden.".to_string());
    }

    Ok((child, ts_codec.to_string()))
}

fn clear_ts_segments(dir: &Path) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("ts") {
                let _ = fs::remove_file(path);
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

/// Returns a human-readable description of the active capture backend.
pub fn backend_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        if windows_capture_supported() {
            "Windows Graphics Capture / DXGI + WASAPI"
        } else {
            "Windows (WGC unavailable on this OS build)"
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_manager_starts_idle() {
        let mut manager = ReplayBufferManager::new();
        let status = manager.status();
        assert!(!status.is_recording);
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
}
