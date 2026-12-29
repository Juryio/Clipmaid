//! Lightweight loopback HTTP control server for the Elgato Stream Deck plugin.
//!
//! Binds strictly to `127.0.0.1:47621` so local tools on the same PC can read live
//! capture status and dispatch allowlisted actions through the existing hotkey event bus.
//! Requests must pass loopback `Host` validation, carry no browser CSRF headers
//! (`Origin` / `Sec-Fetch-Site`), and include the matching `X-Clipmaid-Token` header.

use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::capture::{ManualRecorder, ReplayBufferManager};
use crate::settings::{config_dir, ClipmaidSettings};

pub const DEFAULT_PORT: u16 = 47621;
const TOKEN_FILE_NAME: &str = "streamdeck.token";
const TOKEN_HEADER_NAME: &str = "x-clipmaid-token";
const MAX_HEADER_BYTES: usize = 8 * 1024;
const MAX_REQUEST_BYTES: usize = 16 * 1024;
const MAX_CONCURRENT_CONNECTIONS: usize = 8;
const CONNECTION_READ_TIMEOUT: Duration = Duration::from_secs(2);
const CONNECTION_WRITE_TIMEOUT: Duration = Duration::from_secs(2);

static TOKEN_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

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
    headers: Vec<(String, String)>,
    body: String,
}

impl ParsedHttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn header_values<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a str> + 'a {
        self.headers
            .iter()
            .filter(move |(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn has_header(&self, name: &str) -> bool {
        self.headers.iter().any(|(k, _)| k.eq_ignore_ascii_case(name))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HttpReadError {
    Closed,
    TimedOut,
    Malformed,
    HeadersTooLarge,
    PayloadTooLarge,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ValidationError {
    Forbidden,
    Unauthorized,
    UnsupportedMediaType,
}

fn token_file_path() -> PathBuf {
    config_dir().join(TOKEN_FILE_NAME)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn is_valid_token_hex(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

#[cfg(target_os = "windows")]
fn fill_os_random(buf: &mut [u8]) -> Result<(), String> {
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(
            h_algorithm: *mut core::ffi::c_void,
            pb_buffer: *mut u8,
            cb_buffer: u32,
            dw_flags: u32,
        ) -> i32;
    }
    const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    let status = unsafe {
        BCryptGenRandom(
            core::ptr::null_mut(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status != 0 {
        return Err(format!("BCryptGenRandom failed with NTSTATUS 0x{status:08x}"));
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn fill_os_random(buf: &mut [u8]) -> Result<(), String> {
    let mut f = fs::File::open("/dev/urandom")
        .map_err(|e| format!("Failed to open /dev/urandom: {e}"))?;
    f.read_exact(buf)
        .map_err(|e| format!("Failed to read random bytes: {e}"))
}

fn generate_auth_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    fill_os_random(&mut bytes)?;
    Ok(hex_encode(&bytes))
}

fn write_token_atomic(path: &Path, token: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            format!("Failed to create token directory '{}': {e}", parent.display())
        })?;
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(TOKEN_FILE_NAME);
    let pid = std::process::id();
    let seq = TOKEN_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = path.with_file_name(format!("{file_name}.{pid}.{seq}.tmp"));

    struct TmpGuard {
        path: PathBuf,
        armed: bool,
    }
    impl Drop for TmpGuard {
        fn drop(&mut self) {
            if self.armed {
                let _ = fs::remove_file(&self.path);
            }
        }
    }

    let mut guard = TmpGuard {
        path: tmp_path.clone(),
        armed: true,
    };

    {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temp token file: {e}"))?;
        file.write_all(token.as_bytes())
            .map_err(|e| format!("Failed to write temp token file: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("Failed to sync temp token file: {e}"))?;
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
        let ok = unsafe {
            MoveFileExW(
                PCWSTR(src.as_ptr()),
                PCWSTR(dst.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if let Err(e) = ok {
            return Err(format!("Failed to replace token file: {e}"));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        fs::rename(&tmp_path, path).map_err(|e| format!("Failed to rename token file: {e}"))?;
    }

    guard.armed = false;
    Ok(())
}

fn load_or_create_token_at(path: &Path) -> Result<String, String> {
    if let Ok(existing) = fs::read_to_string(path) {
        let trimmed = existing.trim();
        if is_valid_token_hex(trimmed) {
            return Ok(trimmed.to_ascii_lowercase());
        }
    }
    let token = generate_auth_token()?;
    write_token_atomic(path, &token)?;
    Ok(token)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff: u8 = if a.len() == b.len() { 0 } else { 1 };
    let len = a.len().min(b.len());
    for i in 0..len {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_http_head(
    head: &str,
) -> Result<(String, String, Vec<(String, String)>), HttpReadError> {
    let mut lines = head.split("\r\n");
    let request_line = lines.next().ok_or(HttpReadError::Malformed)?;
    let mut tokens = request_line.split_whitespace();
    let method = tokens.next().ok_or(HttpReadError::Malformed)?.to_string();
    let raw_target = tokens.next().ok_or(HttpReadError::Malformed)?;
    let version = tokens.next().ok_or(HttpReadError::Malformed)?;
    if tokens.next().is_some() || !version.starts_with("HTTP/1.") {
        return Err(HttpReadError::Malformed);
    }

    let path = raw_target
        .split('?')
        .next()
        .unwrap_or(raw_target)
        .to_string();

    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let (name, value) = line.split_once(':').ok_or(HttpReadError::Malformed)?;
        let name = name.trim().to_ascii_lowercase();
        if name.is_empty() || name.bytes().any(|b| b.is_ascii_whitespace()) {
            return Err(HttpReadError::Malformed);
        }
        headers.push((name, value.trim().to_string()));
    }

    Ok((method, path, headers))
}

fn parse_content_length(headers: &[(String, String)]) -> Result<usize, HttpReadError> {
    if headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("transfer-encoding"))
    {
        return Err(HttpReadError::Malformed);
    }

    let mut parsed: Option<usize> = None;
    for (k, v) in headers {
        if !k.eq_ignore_ascii_case("content-length") {
            continue;
        }
        if v.is_empty() || !v.bytes().all(|b| b.is_ascii_digit()) {
            return Err(HttpReadError::Malformed);
        }
        let len = v.parse::<usize>().map_err(|_| HttpReadError::PayloadTooLarge)?;
        if let Some(prev) = parsed {
            if prev != len {
                return Err(HttpReadError::Malformed);
            }
        } else {
            parsed = Some(len);
        }
    }

    Ok(parsed.unwrap_or(0))
}

fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, HttpReadError> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err(HttpReadError::HeadersTooLarge);
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Err(HttpReadError::Closed),
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if find_header_end(&buf).is_none() && buf.len() > MAX_HEADER_BYTES {
                    return Err(HttpReadError::HeadersTooLarge);
                }
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                return Err(HttpReadError::TimedOut);
            }
            Err(_) => return Err(HttpReadError::Closed),
        }
    };

    if header_end > MAX_HEADER_BYTES {
        return Err(HttpReadError::HeadersTooLarge);
    }

    let head_str = std::str::from_utf8(&buf[..header_end]).map_err(|_| HttpReadError::Malformed)?;
    let (method, path, headers) = parse_http_head(head_str)?;
    let content_length = parse_content_length(&headers)?;

    let body_start = header_end + 4;
    let total_needed = body_start
        .checked_add(content_length)
        .ok_or(HttpReadError::PayloadTooLarge)?;
    if content_length > MAX_REQUEST_BYTES || total_needed > MAX_REQUEST_BYTES {
        return Err(HttpReadError::PayloadTooLarge);
    }

    while buf.len() < total_needed {
        match stream.read(&mut chunk) {
            Ok(0) => return Err(HttpReadError::Closed),
            Ok(n) => {
                let remaining = total_needed - buf.len();
                let take = n.min(remaining);
                buf.extend_from_slice(&chunk[..take]);
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                return Err(HttpReadError::TimedOut);
            }
            Err(_) => return Err(HttpReadError::Closed),
        }
    }

    let body = String::from_utf8(buf[body_start..total_needed].to_vec())
        .map_err(|_| HttpReadError::Malformed)?;

    Ok(ParsedHttpRequest {
        method,
        path,
        headers,
        body,
    })
}

#[cfg(test)]
fn parse_http_request(raw: &str) -> Option<ParsedHttpRequest> {
    let bytes = raw.as_bytes();
    let header_end = find_header_end(bytes)?;
    let head_str = std::str::from_utf8(&bytes[..header_end]).ok()?;
    let (method, path, headers) = parse_http_head(head_str).ok()?;
    let body = raw[header_end + 4..].to_string();
    Some(ParsedHttpRequest {
        method,
        path,
        headers,
        body,
    })
}

fn is_valid_loopback_host(host: &str) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return false;
    }
    let (hostname, port) = match trimmed.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (trimmed, None),
    };
    if let Some(p) = port {
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        match p.parse::<u16>() {
            Ok(port_num) if port_num > 0 => {}
            _ => return false,
        }
    }
    hostname == "127.0.0.1" || hostname.eq_ignore_ascii_case("localhost")
}

fn validate_browser_security(req: &ParsedHttpRequest) -> Result<(), ValidationError> {
    let mut hosts = req.header_values("host");
    let Some(host) = hosts.next() else {
        return Err(ValidationError::Forbidden);
    };
    if hosts.next().is_some() || !is_valid_loopback_host(host) {
        return Err(ValidationError::Forbidden);
    }
    if req.has_header("origin") || req.has_header("sec-fetch-site") {
        return Err(ValidationError::Forbidden);
    }
    Ok(())
}

fn validate_auth_token(
    req: &ParsedHttpRequest,
    expected_token: &str,
) -> Result<(), ValidationError> {
    let Some(provided) = req.header(TOKEN_HEADER_NAME) else {
        return Err(ValidationError::Unauthorized);
    };
    if !constant_time_eq(provided.as_bytes(), expected_token.as_bytes()) {
        return Err(ValidationError::Unauthorized);
    }
    Ok(())
}

fn validate_json_content_type(req: &ParsedHttpRequest) -> Result<(), ValidationError> {
    let Some(ct) = req.header("content-type") else {
        return Err(ValidationError::UnsupportedMediaType);
    };
    let media_type = ct.split(';').next().unwrap_or("").trim();
    if !media_type.eq_ignore_ascii_case("application/json") {
        return Err(ValidationError::UnsupportedMediaType);
    }
    Ok(())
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

struct ConnectionGuard(Arc<AtomicUsize>);

impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn handle_connection(
    mut stream: TcpStream,
    app_handle: &AppHandle,
    capture: &Arc<Mutex<ReplayBufferManager>>,
    manual_recorder: &Arc<Mutex<ManualRecorder>>,
    settings: &Arc<Mutex<ClipmaidSettings>>,
    auth_token: &str,
) {
    let _ = stream.set_read_timeout(Some(CONNECTION_READ_TIMEOUT));
    let _ = stream.set_write_timeout(Some(CONNECTION_WRITE_TIMEOUT));

    let req = match read_http_request(&mut stream) {
        Ok(req) => req,
        Err(HttpReadError::Closed) => return,
        Err(HttpReadError::TimedOut) => {
            write_json_response(
                &mut stream,
                "408 Request Timeout",
                r#"{"ok":false,"error":"request_timeout"}"#,
            );
            return;
        }
        Err(HttpReadError::HeadersTooLarge) => {
            write_json_response(
                &mut stream,
                "431 Request Header Fields Too Large",
                r#"{"ok":false,"error":"headers_too_large"}"#,
            );
            return;
        }
        Err(HttpReadError::PayloadTooLarge) => {
            write_json_response(
                &mut stream,
                "413 Payload Too Large",
                r#"{"ok":false,"error":"payload_too_large"}"#,
            );
            return;
        }
        Err(HttpReadError::Malformed) => {
            write_json_response(
                &mut stream,
                "400 Bad Request",
                r#"{"ok":false,"error":"malformed_request"}"#,
            );
            return;
        }
    };

    if validate_browser_security(&req).is_err() {
        write_json_response(
            &mut stream,
            "403 Forbidden",
            r#"{"ok":false,"error":"forbidden"}"#,
        );
        return;
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/api/status") => {
            if validate_auth_token(&req, auth_token).is_err() {
                write_json_response(
                    &mut stream,
                    "401 Unauthorized",
                    r#"{"ok":false,"error":"unauthorized"}"#,
                );
                return;
            }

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
            if validate_auth_token(&req, auth_token).is_err() {
                write_json_response(
                    &mut stream,
                    "401 Unauthorized",
                    r#"{"ok":false,"error":"unauthorized"}"#,
                );
                return;
            }

            if validate_json_content_type(&req).is_err() {
                write_json_response(
                    &mut stream,
                    "415 Unsupported Media Type",
                    r#"{"ok":false,"error":"unsupported_content_type"}"#,
                );
                return;
            }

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

        let auth_token = match load_or_create_token_at(&token_file_path()) {
            Ok(token) => Arc::new(token),
            Err(err) => {
                eprintln!("[clipmaid] Stream Deck server failed to initialize token: {err}");
                return;
            }
        };

        let Ok(listener) = TcpListener::bind(("127.0.0.1", DEFAULT_PORT)) else {
            return;
        };
        if listener.set_nonblocking(true).is_err() {
            return;
        }

        let running = Arc::new(AtomicBool::new(true));
        self.running = Arc::clone(&running);
        let active_connections = Arc::new(AtomicUsize::new(0));

        let handle = thread::Builder::new()
            .name("clipmaid-streamdeck-api".to_string())
            .spawn(move || {
                while running.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let prev = active_connections.fetch_add(1, Ordering::AcqRel);
                            if prev >= MAX_CONCURRENT_CONNECTIONS {
                                active_connections.fetch_sub(1, Ordering::AcqRel);
                                let mut s = stream;
                                let _ = s.set_write_timeout(Some(CONNECTION_WRITE_TIMEOUT));
                                write_json_response(
                                    &mut s,
                                    "503 Service Unavailable",
                                    r#"{"ok":false,"error":"too_many_connections"}"#,
                                );
                                continue;
                            }

                            let guard = ConnectionGuard(Arc::clone(&active_connections));
                            let app_handle = app_handle.clone();
                            let capture = Arc::clone(&capture);
                            let manual_recorder = Arc::clone(&manual_recorder);
                            let settings = Arc::clone(&settings);
                            let token = Arc::clone(&auth_token);

                            let spawn_res = thread::Builder::new()
                                .name("clipmaid-streamdeck-conn".to_string())
                                .spawn(move || {
                                    let _guard = guard;
                                    handle_connection(
                                        stream,
                                        &app_handle,
                                        &capture,
                                        &manual_recorder,
                                        &settings,
                                        &token,
                                    );
                                });
                            if spawn_res.is_err() {
                                // `guard` is moved into the closure and dropped on spawn failure.
                                eprintln!("[clipmaid] Failed to spawn Stream Deck worker thread");
                            }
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
    fn reads_split_tcp_http_request_with_content_length() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr");

        let body = r#"{"action":"save_clip","duration_sec":45}"#;
        let raw = format!(
            "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nX-Clipmaid-Token: abc\r\nContent-Length: {}\r\n\r\n{body}",
            addr.port(),
            body.len()
        );

        let writer = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).expect("connect");
            let bytes = raw.as_bytes();
            for chunk in bytes.chunks(7) {
                client.write_all(chunk).expect("write chunk");
                client.flush().expect("flush");
                thread::sleep(Duration::from_millis(2));
            }
        });

        let (mut server, _) = listener.accept().expect("accept");
        server
            .set_read_timeout(Some(Duration::from_secs(2)))
            .expect("timeout");
        let req = read_http_request(&mut server).expect("split request should succeed");
        writer.join().expect("writer join");

        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/api/action");
        assert_eq!(req.header("x-clipmaid-token"), Some("abc"));
        assert_eq!(req.body, body);
    }

    #[test]
    fn rejects_oversized_content_length() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr");

        let raw = format!(
            "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: {}\r\n\r\n",
            MAX_REQUEST_BYTES + 1
        );

        let writer = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).expect("connect");
            client.write_all(raw.as_bytes()).expect("write");
            client.flush().expect("flush");
        });

        let (mut server, _) = listener.accept().expect("accept");
        server
            .set_read_timeout(Some(Duration::from_secs(2)))
            .expect("timeout");
        assert_eq!(
            read_http_request(&mut server),
            Err(HttpReadError::PayloadTooLarge)
        );
        writer.join().expect("writer join");
    }

    #[test]
    fn rejects_conflicting_content_length_and_transfer_encoding() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr");

        let raw = "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 2\r\nContent-Length: 4\r\n\r\n{}";
        let writer = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).expect("connect");
            client.write_all(raw.as_bytes()).expect("write");
        });
        let (mut server, _) = listener.accept().expect("accept");
        assert_eq!(read_http_request(&mut server), Err(HttpReadError::Malformed));
        writer.join().expect("writer join");

        let raw_chunked = "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n";
        let writer2 = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).expect("connect");
            client.write_all(raw_chunked.as_bytes()).expect("write");
        });
        let (mut server2, _) = listener.accept().expect("accept");
        assert_eq!(
            read_http_request(&mut server2),
            Err(HttpReadError::Malformed)
        );
        writer2.join().expect("writer join");
    }

    #[test]
    fn validates_loopback_host_and_rejects_csrf_headers() {
        for valid_host in [
            "127.0.0.1",
            "127.0.0.1:47621",
            "localhost",
            "LOCALHOST:47621",
        ] {
            let req = parse_http_request(&format!(
                "GET /api/status HTTP/1.1\r\nHost: {valid_host}\r\n\r\n"
            ))
            .expect("parse");
            assert_eq!(validate_browser_security(&req), Ok(()), "{valid_host}");
        }

        for bad_host in [
            "evil.com",
            "127.0.0.1.evil.com",
            "localhost.evil.com",
            "127.0.0.1:0",
            "127.0.0.1:99999",
            "127.0.0.1:abc",
        ] {
            let req = parse_http_request(&format!(
                "GET /api/status HTTP/1.1\r\nHost: {bad_host}\r\n\r\n"
            ))
            .expect("parse");
            assert_eq!(
                validate_browser_security(&req),
                Err(ValidationError::Forbidden),
                "{bad_host}"
            );
        }

        let no_host = parse_http_request("GET /api/status HTTP/1.1\r\n\r\n").expect("parse");
        assert_eq!(
            validate_browser_security(&no_host),
            Err(ValidationError::Forbidden)
        );

        let dup_host = parse_http_request(
            "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nHost: evil.com\r\n\r\n",
        )
        .expect("parse");
        assert_eq!(
            validate_browser_security(&dup_host),
            Err(ValidationError::Forbidden)
        );

        let with_origin = parse_http_request(
            "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1:47621\r\nOrigin: https://evil.example\r\n\r\n",
        )
        .expect("parse");
        assert_eq!(
            validate_browser_security(&with_origin),
            Err(ValidationError::Forbidden)
        );

        let with_fetch_site = parse_http_request(
            "GET /api/status HTTP/1.1\r\nHost: localhost:47621\r\nSec-Fetch-Site: cross-site\r\n\r\n",
        )
        .expect("parse");
        assert_eq!(
            validate_browser_security(&with_fetch_site),
            Err(ValidationError::Forbidden)
        );
    }

    #[test]
    fn enforces_json_content_type_on_post() {
        let ok_plain = parse_http_request(
            "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n\r\n{}",
        )
        .expect("parse");
        assert_eq!(validate_json_content_type(&ok_plain), Ok(()));

        let ok_charset = parse_http_request(
            "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{}",
        )
        .expect("parse");
        assert_eq!(validate_json_content_type(&ok_charset), Ok(()));

        let bad_type = parse_http_request(
            "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: text/plain\r\n\r\n{}",
        )
        .expect("parse");
        assert_eq!(
            validate_json_content_type(&bad_type),
            Err(ValidationError::UnsupportedMediaType)
        );

        let missing = parse_http_request(
            "POST /api/action HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n{}",
        )
        .expect("parse");
        assert_eq!(
            validate_json_content_type(&missing),
            Err(ValidationError::UnsupportedMediaType)
        );
    }

    #[test]
    fn generates_persists_and_validates_auth_token() {
        let temp_dir = std::env::temp_dir().join(format!(
            "clipmaid-sd-token-test-{}-{}",
            std::process::id(),
            TOKEN_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let token_path = temp_dir.join("streamdeck.token");

        let t1 = load_or_create_token_at(&token_path).expect("create token");
        assert!(is_valid_token_hex(&t1));
        assert_eq!(t1.len(), 64);

        let t2 = load_or_create_token_at(&token_path).expect("reload token");
        assert_eq!(t1, t2);

        let t_other = generate_auth_token().expect("generate second token");
        assert!(is_valid_token_hex(&t_other));
        assert_ne!(t1, t_other);

        let ok_req = parse_http_request(&format!(
            "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Clipmaid-Token: {t1}\r\n\r\n"
        ))
        .expect("parse");
        assert_eq!(validate_auth_token(&ok_req, &t1), Ok(()));

        let wrong_req = parse_http_request(&format!(
            "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Clipmaid-Token: {t_other}\r\n\r\n"
        ))
        .expect("parse");
        assert_eq!(
            validate_auth_token(&wrong_req, &t1),
            Err(ValidationError::Unauthorized)
        );

        let prefix_req = parse_http_request(&format!(
            "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Clipmaid-Token: {}\r\n\r\n",
            &t1[..32]
        ))
        .expect("parse");
        assert_eq!(
            validate_auth_token(&prefix_req, &t1),
            Err(ValidationError::Unauthorized)
        );

        let missing_req = parse_http_request(
            "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .expect("parse");
        assert_eq!(
            validate_auth_token(&missing_req, &t1),
            Err(ValidationError::Unauthorized)
        );

        let _ = fs::remove_dir_all(&temp_dir);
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
