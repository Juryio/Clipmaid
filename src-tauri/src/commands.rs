use serde::Serialize;

use crate::{capture, ffmpeg};

#[derive(Debug, Clone, Serialize)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
    pub capture_backend: String,
    pub ffmpeg_available: bool,
}

#[tauri::command]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        name: "Clipmaid".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        capture_backend: capture::backend_name().to_string(),
        ffmpeg_available: ffmpeg::is_available(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_clipmaid_metadata() {
        let info = get_app_info();
        assert_eq!(info.name, "Clipmaid");
        assert!(!info.version.is_empty());
        assert!(!info.capture_backend.is_empty());
    }
}
