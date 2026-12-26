//! Lightweight loopback HTTP control server for the Elgato Stream Deck plugin.
//!
//! Binds strictly to `127.0.0.1:47621` so local tools on the same PC can read live
//! capture status and dispatch allowlisted actions through the existing hotkey event bus.

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::capture::{ManualRecorder, ReplayBufferManager};
use crate::settings::ClipmaidSettings;

pub const DEFAULT_PORT: u16 = 47621;
const MAX_REQUEST_BYTES: usize = 4096;

#[derive(Debug, Clone, Serialize)]
pub struct StreamDeckStatus {
    pub ok: bool,
    pub app: &'static str,
    pub version: &'static str,
    pub replay_armed: bool,
    pub replay_recording: bool,
    pub mic_muted: bool,
    pub manual_recording: bool,
    pub manual_recording_started_at: Option<u64>,
    pub session_clips_count: u32,
    pub active_game: Option<String>,
    pub default_clip_duration_sec: u32,
}

#[derive(Debug, Deserialize)]
struct ActionRequest {
    action: String,
    #[serde(default)]
    duration_sec: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedHttpRequest {
    method: String,
    path: String,
    body: String,
}

fn parse_http_request(raw: &str) -> Option<ParsedHttpRequest> {
    let mut parts = raw.splitn(2, "\r\n\r\n");
    let head = parts.next()?;
    let body = parts.next().unwrap_or("").to_string();

    let request_line = head.lines().next()?;
    let mut tokens = request_line.split_whitespace();
    let method = tokens.next()?.to_string();
    let raw_target = tokens.next()?;
    let path = raw_target
        .split('?')
        .next()
        .unwrap_or(raw_target)
        .to_string();

    Some(ParsedHttpRequest { method, path, body })
}

/// Maps an allowlisted Stream Deck action to the `clipmaid://hotkey` event payload.
fn map_action_to_hotkey_payload(
    action: &str,
    duration_sec: Option<u32>,
) -> Result<String, &'static str> {
    match action {
        "save_clip" => match duration_sec {
            Some(secs) if (1..=600).contains(&secs) => Ok(format!("save_clip:{secs}")),
            Some(_) => Err("invalid_duration"),
            None => Ok("save_clip".to_string()),
        },
        "toggle_replay" => Ok("toggle_desktop_capture".to_string()),
        "toggle_mic" => Ok("toggle_mic_mute".to_string()),
        "toggle_recording" => Ok("toggle_manual_recording".to_string()),
        "take_screenshot" => Ok("take_screenshot".to_string()),
        _ => Err("unknown_action"),
    }
}

fn write_json_response(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn handle_connection(
    mut stream: TcpStream,
    app_handle: &AppHandle,
    capture: &Arc<Mutex<ReplayBufferManager>>,
    manual_recorder: &Arc<Mutex<ManualRecorder>>,
    settings: &Arc<Mutex<ClipmaidSettings>>,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));

    let mut buf = [0u8; MAX_REQUEST_BYTES];
    let n = match stream.read(&mut buf) {
        Ok(0) | Err(_) => return,
        Ok(n) => n,
    };

    let raw = String::from_utf8_lossy(&buf[..n]);
    let Some(req) = parse_http_request(&raw) else {
        write_json_response(
            &mut stream,
            "400 Bad Request",
            r#"{"ok":false,"error":"malformed_request"}"#,
        );
        return;
    };

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/api/status") => {
            let cap = capture.lock().map(|mut g| g.status()).unwrap_or_default();
            let rec = manual_recorder
                .lock()
                .map(|mut g| g.status())
                .unwrap_or_default();
            let default_clip_duration_sec = settings
                .lock()
                .map(|g| g.replay_buffer_seconds)
                .unwrap_or(60);

            let status = StreamDeckStatus {
                ok: true,
                app: "Clipmaid",
                version: env!("CARGO_PKG_VERSION"),
                replay_armed: cap.is_armed,
                replay_recording: cap.is_recording,
                mic_muted: cap.is_mic_muted,
                manual_recording: rec.is_recording,
                manual_recording_started_at: rec.started_at_epoch_secs,
                session_clips_count: cap.session_clips_count,
                active_game: cap.active_game,
                default_clip_duration_sec,
            };

            let json = serde_json::to_string(&status)
                .unwrap_or_else(|_| r#"{"ok":false,"error":"serialize_failed"}"#.to_string());
            write_json_response(&mut stream, "200 OK", &json);
        }
        ("POST", "/api/action") => {
            let Ok(payload) = serde_json::from_str::<ActionRequest>(&req.body) else {
                write_json_response(
                    &mut stream,
                    "400 Bad Request",
                    r#"{"ok":false,"error":"invalid_json"}"#,
                );
                return;
            };

            match map_action_to_hotkey_payload(&payload.action, payload.duration_sec) {
                Ok(hotkey_event) => {
                    let _ = app_handle.emit("clipmaid://hotkey", &hotkey_event);
                    let json = serde_json::json!({
                        "ok": true,
                        "dispatched": hotkey_event,
                    })
                    .to_string();
                    write_json_response(&mut stream, "200 OK", &json);
                }
                Err(err_code) => {
                    let json = serde_json::json!({
                        "ok": false,
                        "error": err_code,
                    })
                    .to_string();
                    write_json_response(&mut stream, "400 Bad Request", &json);
                }
            }
        }
        _ => {
            write_json_response(
                &mut stream,
                "404 Not Found",
                r#"{"ok":false,"error":"not_found"}"#,
            );
        }
    }
}

pub struct StreamDeckServer {
    running: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl Default for StreamDeckServer {
    fn default() -> Self {
        Self::new()
    }
}

impl StreamDeckServer {
    pub fn new() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            handle: None,
        }
    }

    pub fn start(
        &mut self,
        app_handle: AppHandle,
        capture: Arc<Mutex<ReplayBufferManager>>,
        manual_recorder: Arc<Mutex<ManualRecorder>>,
        settings: Arc<Mutex<ClipmaidSettings>>,
    ) {
        self.stop();

        let Ok(listener) = TcpListener::bind(("127.0.0.1", DEFAULT_PORT)) else {
            return;
        };
        if listener.set_nonblocking(true).is_err() {
            return;
        }

        let running = Arc::new(AtomicBool::new(true));
        self.running = Arc::clone(&running);

        let handle = thread::Builder::new()
            .name("clipmaid-streamdeck-api".to_string())
            .spawn(move || {
                while running.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            handle_connection(
                                stream,
                                &app_handle,
                                &capture,
                                &manual_recorder,
                                &settings,
                            );
                        }
                        Err(err) if err.kind() == ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(50));
                        }
                        Err(_) => {
                            thread::sleep(Duration::from_millis(100));
                        }
                    }
                }
            });

        if let Ok(join_handle) = handle {
            self.handle = Some(join_handle);
        }
    }

    pub fn stop(&mut self) {
        self.running.store(false, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for StreamDeckServer {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_http_get_and_post_requests() {
        let get = parse_http_request("GET /api/status?foo=1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .expect("GET request should parse");
        assert_eq!(get.method, "GET");
        assert_eq!(get.path, "/api/status");
        assert_eq!(get.body, "");

        let post = parse_http_request(
            "POST /api/action HTTP/1.1\r\nContent-Type: application/json\r\n\r\n{\"action\":\"save_clip\",\"duration_sec\":30}",
        )
        .expect("POST request should parse");
        assert_eq!(post.method, "POST");
        assert_eq!(post.path, "/api/action");
        assert_eq!(post.body, r#"{"action":"save_clip","duration_sec":30}"#);

        assert!(parse_http_request("").is_none());
    }

    #[test]
    fn maps_allowlisted_actions_and_rejects_invalid_ones() {
        assert_eq!(
            map_action_to_hotkey_payload("save_clip", None),
            Ok("save_clip".to_string())
        );
        assert_eq!(
            map_action_to_hotkey_payload("save_clip", Some(30)),
            Ok("save_clip:30".to_string())
        );
        assert_eq!(
            map_action_to_hotkey_payload("save_clip", Some(60)),
            Ok("save_clip:60".to_string())
        );
        assert_eq!(
            map_action_to_hotkey_payload("toggle_replay", None),
            Ok("toggle_desktop_capture".to_string())
        );
        assert_eq!(
            map_action_to_hotkey_payload("toggle_mic", None),
            Ok("toggle_mic_mute".to_string())
        );
        assert_eq!(
            map_action_to_hotkey_payload("toggle_recording", None),
            Ok("toggle_manual_recording".to_string())
        );
        assert_eq!(
            map_action_to_hotkey_payload("take_screenshot", None),
            Ok("take_screenshot".to_string())
        );

        assert_eq!(
            map_action_to_hotkey_payload("save_clip", Some(0)),
            Err("invalid_duration")
        );
        assert_eq!(
            map_action_to_hotkey_payload("save_clip", Some(601)),
            Err("invalid_duration")
        );
        assert_eq!(
            map_action_to_hotkey_payload("delete_all", None),
            Err("unknown_action")
        );
    }
}
