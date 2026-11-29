//! Capture pipeline abstraction.
//!
//! On Windows, Clipmaid uses native Windows Graphics Capture / DXGI for video
//! and WASAPI for game & microphone audio, feeding a GPU hardware encoder
//! (NVENC / AMD AMF / Intel QuickSync) and a rolling replay buffer.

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
