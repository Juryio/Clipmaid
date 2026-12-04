//! Capture pipeline abstraction, monitor/audio device enumeration,
//! fullscreen foreground application detection, native WASAPI loopback audio,
//! DXGI Desktop Duplication (`ddagrab`) / GDI capture, and rolling MPEG-TS replay buffer.

pub mod wasapi_loopback;

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::capture::wasapi_loopback::WasapiLoopbackPipe;
use crate::ffmpeg;
use crate::settings::ClipmaidSettings;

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
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CaptureRegion {
    output_idx: usize,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    label: String,
}

pub struct ReplayBufferManager {
    child: Option<Child>,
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

impl ReplayBufferManager {
    pub fn new() -> Self {
        Self {
            child: None,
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
            self.sync_capture_state()?;
            Ok(self.build_status_snapshot())
        }
    }

    pub fn stop(&mut self) -> CaptureStatus {
        self.is_armed = false;
        self.fullscreen_lost_since = None;
        self.cleanup_process_and_buffer();
        self.started_at_epoch_secs = None;
        self.active_encoder.clear();
        self.active_game = None;
        self.active_region = None;
        self.build_status_snapshot()
    }

    pub fn set_desktop_capture(
        &mut self,
        enabled: bool,
        settings: &ClipmaidSettings,
    ) -> Result<CaptureStatus, String> {
        let mode_changed = self.desktop_capture_enabled != enabled;
        self.desktop_capture_enabled = enabled;
        self.last_settings = Some(settings.clone());
        self.fullscreen_lost_since = None;

        if self.is_armed && mode_changed {
            self.cleanup_process_and_buffer();
            self.started_at_epoch_secs = None;
            self.active_encoder.clear();
            self.active_game = None;
            self.active_region = None;
        }

        if self.is_armed {
            #[cfg(target_os = "windows")]
            self.sync_capture_state()?;
        }

        Ok(self.build_status_snapshot())
    }

    pub fn apply_settings(&mut self, settings: &ClipmaidSettings) -> Result<CaptureStatus, String> {
        let needs_restart = self.last_settings.as_ref().is_some_and(|prev| {
            prev.selected_monitor_id != settings.selected_monitor_id
                || prev.resolution != settings.resolution
                || prev.format != settings.format
                || prev.fps != settings.fps
                || prev.encoder != settings.encoder
                || prev.capture_cursor != settings.capture_cursor
                || prev.video_quality != settings.video_quality
                || prev.record_microphone != settings.record_microphone
                || prev.game_audio_device != settings.game_audio_device
                || prev.chat_audio_device != settings.chat_audio_device
                || prev.mic_audio_device != settings.mic_audio_device
                || prev.replay_buffer_seconds != settings.replay_buffer_seconds
                || prev.desktop_capture_enabled != settings.desktop_capture_enabled
        });

        self.desktop_capture_enabled = settings.desktop_capture_enabled;
        self.last_settings = Some(settings.clone());

        if self.is_armed && needs_restart {
            self.cleanup_process_and_buffer();
            self.started_at_epoch_secs = None;
            self.active_encoder.clear();
            self.active_game = None;
            self.active_region = None;
            #[cfg(target_os = "windows")]
            self.sync_capture_state()?;
        }

        Ok(self.build_status_snapshot())
    }

    pub fn toggle_mic_mute(&mut self) -> Result<CaptureStatus, String> {
        let next_muted = !self.mic_muted.load(Ordering::Relaxed);
        self.mic_muted.store(next_muted, Ordering::SeqCst);

        if self.is_armed
            && self
                .last_settings
                .as_ref()
                .is_some_and(|s| s.record_microphone)
        {
            self.cleanup_process_and_buffer();
            self.started_at_epoch_secs = None;
            self.active_encoder.clear();
            self.active_game = None;
            self.active_region = None;
            #[cfg(target_os = "windows")]
            self.sync_capture_state()?;
        }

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

    pub fn save_clip(&mut self, clips_folder: &Path, duration_sec: u32) -> Result<PathBuf, String> {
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

        let ext = self
            .last_settings
            .as_ref()
            .map(|s| ffmpeg::clip_extension_for_format(&s.format))
            .unwrap_or("mp4");

        let mut out_path = clips_folder.join(format!("Clipmaid_{epoch}.{ext}"));
        let mut idx = 1u32;
        while out_path.exists() {
            out_path = clips_folder.join(format!("Clipmaid_{epoch}_{idx}.{ext}"));
            idx += 1;
        }

        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);
        cmd.args(["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i"])
            .arg(&manifest_path)
            .args(["-map", "0:v?", "-map", "0:a?", "-c", "copy"]);
        if ext == "mp4" {
            cmd.args(["-movflags", "+faststart"]);
        }
        let output = cmd.arg(&out_path).stdin(Stdio::null()).output();

        let _ = fs::remove_file(&manifest_path);

        let output = output.map_err(|e| format!("FFmpeg concat fehlgeschlagen: {e}"))?;
        if !output.status.success() {
            let err_text = String::from_utf8_lossy(&output.stderr);
            let _ = fs::remove_file(&out_path);
            return Err(format!(
                "Clip-Speicherung fehlgeschlagen: {}",
                err_text.trim()
            ));
        }

        self.session_clips_count = self.session_clips_count.saturating_add(1);
        self.last_clip_epoch_secs = Some(epoch);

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

            if !alive || region_changed {
                if alive {
                    self.cleanup_process_and_buffer();
                }
                self.spawn_for_region(&settings, region, Some("Desktop".to_string()))?;
            } else {
                self.active_game = Some("Desktop".to_string());
            }
            return Ok(());
        }

        // Fullscreen-only mode
        if let Some(app) = detect_foreground_fullscreen() {
            self.fullscreen_lost_since = None;
            let output_idx = resolve_monitor_output_idx(app.monitor_x, app.monitor_y);
            let region = CaptureRegion {
                output_idx,
                x: app.monitor_x,
                y: app.monitor_y,
                width: app.monitor_width,
                height: app.monitor_height,
                label: format!(
                    "{} ({}×{})",
                    app.process_name, app.monitor_width, app.monitor_height
                ),
            };
            let alive = self.is_child_alive();
            let region_changed = self.active_region.as_ref() != Some(&region);

            if !alive || region_changed {
                if alive {
                    self.cleanup_process_and_buffer();
                }
                self.spawn_for_region(&settings, region, Some(app.title))?;
            } else {
                self.active_game = Some(app.title);
            }
        } else if self.is_child_alive() {
            let lost_at = self.fullscreen_lost_since.get_or_insert_with(Instant::now);
            if lost_at.elapsed() >= Duration::from_secs(5) {
                self.cleanup_process_and_buffer();
                self.started_at_epoch_secs = None;
                self.active_encoder.clear();
                self.active_game = None;
                self.active_region = None;
                self.fullscreen_lost_since = None;
            }
        } else {
            self.started_at_epoch_secs = None;
            self.active_encoder.clear();
            self.active_game = None;
            self.active_region = None;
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
        cleanup_stale_buffer_root(&buffer_root);

        self.session_seq = self.session_seq.saturating_add(1);
        let session_dir =
            buffer_root.join(format!("session_{}_{}", now_epoch_secs(), self.session_seq));
        fs::create_dir_all(&session_dir)
            .map_err(|e| format!("Session-Buffer-Ordner konnte nicht erstellt werden: {e}"))?;

        let seg_secs = self.segment_seconds.max(1);
        let segment_wrap = (settings.replay_buffer_seconds / seg_secs).max(5) + 3;

        let mic_muted = self.mic_muted.load(Ordering::Relaxed);
        let (child, audio_pipes, codec_used) = spawn_windows_replay_process(
            &session_dir,
            settings,
            &region,
            seg_secs,
            segment_wrap,
            mic_muted,
        )?;
        let _ = fs::write(buffer_root.join("capture.pid"), child.id().to_string());
        self.child = Some(child);
        self.audio_pipes = audio_pipes;
        self.buffer_dir = Some(session_dir);
        self.started_at_epoch_secs = Some(now_epoch_secs());
        self.active_encoder = codec_used;
        self.active_game = game_title;
        self.active_region = Some(region);
        Ok(())
    }

    fn build_status_snapshot(&mut self) -> CaptureStatus {
        let recording = self.is_child_alive();
        if !recording && self.started_at_epoch_secs.is_some() {
            self.started_at_epoch_secs = None;
            self.active_encoder.clear();
            self.active_game = None;
            self.active_region = None;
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

        // Dropping audio pipes stops WASAPI loopback threads and closes named pipes cleanly.
        self.audio_pipes.clear();

        if let Some(dir) = self.buffer_dir.take() {
            if let Some(parent) = dir.parent() {
                let _ = fs::remove_file(parent.join("capture.pid"));
            }
            let _ = fs::remove_dir_all(dir);
        }
    }
}

#[cfg(target_os = "windows")]
fn resolve_monitor_output_idx(x: i32, y: i32) -> usize {
    let monitors = list_monitors(None);
    monitors
        .iter()
        .position(|m| m.x == x && m.y == y)
        .unwrap_or(0)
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
        CaptureRegion {
            output_idx: idx,
            x: m.x,
            y: m.y,
            width: m.width,
            height: m.height,
            label: format!("{} · {}×{}", m.name, m.width, m.height),
        }
    } else {
        CaptureRegion {
            output_idx: 0,
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            label: "Primärer Monitor".to_string(),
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
fn spawn_windows_replay_process(
    buffer_dir: &Path,
    settings: &ClipmaidSettings,
    region: &CaptureRegion,
    segment_seconds: u32,
    segment_wrap: u32,
    mic_muted: bool,
) -> Result<(Child, Vec<WasapiLoopbackPipe>, String), String> {
    let available = ffmpeg::detect_hardware_encoders();
    let preferred_codec = ffmpeg::map_encoder_label_to_codec(&settings.encoder, &available);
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
    let draw_mouse = if settings.capture_cursor { "1" } else { "0" };
    let bitrate = quality_bitrate_arg(&settings.video_quality);
    let target_height = ffmpeg::parse_target_height(&settings.resolution)
        .filter(|&h| region.height == 0 || h < region.height);

    let mic_device = if settings.record_microphone && !mic_muted {
        if !settings.mic_audio_device.is_empty() && settings.mic_audio_device != "default" {
            Some(settings.mic_audio_device.clone())
        } else {
            ffmpeg::list_dshow_audio_devices().into_iter().next()
        }
    } else {
        None
    };

    let start_loopback_pipes = || -> Vec<WasapiLoopbackPipe> {
        let mut pipes = Vec::new();
        let game_dev = settings.game_audio_device.trim();
        if !game_dev.eq_ignore_ascii_case("none") {
            if let Ok(pipe) = WasapiLoopbackPipe::start(game_dev, Arc::new(AtomicBool::new(false)))
            {
                pipes.push(pipe);
            }
        }

        let chat_dev = settings.chat_audio_device.trim();
        let distinct_chat = !chat_dev.is_empty()
            && !chat_dev.eq_ignore_ascii_case("none")
            && !chat_dev.eq_ignore_ascii_case("default")
            && !chat_dev.eq_ignore_ascii_case(game_dev);
        if distinct_chat {
            if let Ok(pipe) = WasapiLoopbackPipe::start(chat_dev, Arc::new(AtomicBool::new(false)))
            {
                pipes.push(pipe);
            }
        }
        pipes
    };

    let build_and_spawn = |codec: &str,
                           use_ddagrab: bool,
                           include_loopback: bool,
                           mic: Option<&str>|
     -> Result<(Child, Vec<WasapiLoopbackPipe>), String> {
        let pipes = if include_loopback {
            start_loopback_pipes()
        } else {
            Vec::new()
        };

        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);
        cmd.args(["-v", "error"]);

        let mut next_input_idx: usize = 0;
        let mut audio_input_indices: Vec<usize> = Vec::new();

        if use_ddagrab {
            // DXGI Desktop Duplication via ddagrab filter (zero-copy GPU frame grab)
            let mut filter = format!(
                "ddagrab=output_idx={}:framerate={}:draw_mouse={},hwdownload,format=bgra",
                region.output_idx, fps, draw_mouse
            );
            if let Some(h) = target_height {
                filter.push_str(&format!(",scale=-2:{h}"));
            }
            filter.push_str("[vout]");
            cmd.args(["-filter_complex", &filter]);
        } else {
            cmd.args([
                "-f",
                "gdigrab",
                "-framerate",
                &fps.to_string(),
                "-draw_mouse",
                draw_mouse,
            ]);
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
            cmd.args(["-i", "desktop"]);
            next_input_idx += 1;
        }

        // Track 1 (+ optional Track 2): Native WASAPI Loopback PCM via Named Pipes
        for pipe in &pipes {
            cmd.args([
                "-thread_queue_size",
                "512",
                "-f",
                pipe.ffmpeg_format,
                "-ar",
                &pipe.sample_rate.to_string(),
                "-ac",
                &pipe.channels.to_string(),
                "-i",
                &pipe.pipe_path,
            ]);
            audio_input_indices.push(next_input_idx);
            next_input_idx += 1;
        }

        // Optional Track 2/3: Microphone via DirectShow
        if let Some(mic_name) = mic {
            cmd.args([
                "-thread_queue_size",
                "512",
                "-f",
                "dshow",
                "-i",
                &format!("audio={mic_name}"),
            ]);
            audio_input_indices.push(next_input_idx);
        }

        if use_ddagrab {
            cmd.args(["-map", "[vout]"]);
        } else {
            cmd.args(["-map", "0:v"]);
            if let Some(h) = target_height {
                cmd.args(["-vf", &format!("scale=-2:{h}")]);
            }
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
            cmd.args(["-c:a", "aac", "-b:a", "192k", "-ac", "2"]);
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

        let child = cmd
            .spawn()
            .map_err(|e| format!("Aufnahme-Prozess konnte nicht gestartet werden: {e}"))?;
        Ok((child, pipes))
    };

    let prefer_ddagrab = ffmpeg::supports_ddagrab();
    let attempts: Vec<(&str, bool, bool, Option<&str>)> = {
        let mut list = Vec::new();
        if prefer_ddagrab {
            list.push((ts_codec, true, true, mic_device.as_deref()));
            if mic_device.is_some() {
                list.push((ts_codec, true, true, None));
            }
        }
        list.push((ts_codec, false, true, mic_device.as_deref()));
        if mic_device.is_some() {
            list.push((ts_codec, false, true, None));
        }
        list.push((ts_codec, false, false, None));
        if ts_codec != "libx264" {
            if prefer_ddagrab {
                list.push(("libx264", true, true, None));
            }
            list.push(("libx264", false, true, None));
            list.push(("libx264", false, false, None));
        }
        list
    };

    for (codec, use_dda, use_loopback, mic) in attempts {
        if let Ok((mut child, pipes)) = build_and_spawn(codec, use_dda, use_loopback, mic) {
            thread::sleep(Duration::from_millis(260));
            if !matches!(child.try_wait(), Ok(Some(_))) {
                let label = if codec == "libx264" {
                    "Software (x264)".to_string()
                } else {
                    codec.to_string()
                };
                return Ok((child, pipes, label));
            }
            // Process exited immediately; drop pipes and try next fallback.
            drop(pipes);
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
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with("session_") {
                        let _ = fs::remove_dir_all(&path);
                    }
                }
            } else if path.extension().and_then(|e| e.to_str()) == Some("ts") {
                let _ = fs::remove_file(&path);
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

/// Lists real Windows playback audio devices (WASAPI) and capture/microphone devices (DirectShow).
pub fn list_audio_devices() -> AudioDevicesSnapshot {
    #[cfg(target_os = "windows")]
    {
        let playback_devices = enumerate_wasapi_playback_devices();
        let capture_devices = ffmpeg::list_dshow_audio_devices()
            .into_iter()
            .enumerate()
            .map(|(idx, name)| AudioDeviceInfo {
                id: name.clone(),
                name,
                kind: "capture".to_string(),
                is_default: idx == 0,
            })
            .collect();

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
fn enumerate_wasapi_playback_devices() -> Vec<AudioDeviceInfo> {
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED, STGM_READ,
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
                    .GetDefaultAudioEndpoint(eRender, eConsole)
                    .ok()
                    .and_then(|dev| dev.GetId().ok())
                    .map(|pwstr| {
                        let s = pwstr.to_string().unwrap_or_default();
                        CoTaskMemFree(Some(pwstr.0 as *const _));
                        s
                    });

                if let Ok(collection) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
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
                            .unwrap_or_else(|| format!("Audiogerät {}", i + 1));

                        let is_default = default_id.as_ref().is_some_and(|d| d == &id);
                        devices.push(AudioDeviceInfo {
                            id,
                            name: friendly,
                            kind: "playback".to_string(),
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

        if !is_fullscreen {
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

        if title.is_empty() {
            title = if process_name.is_empty() {
                "Vollbildanwendung".to_string()
            } else {
                process_name.clone()
            };
        }
        if process_name.is_empty() {
            process_name = title.clone();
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
}
