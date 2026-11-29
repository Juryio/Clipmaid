//! FFmpeg CLI / sidecar integration for clip trimming, audio mixing,
//! thumbnail generation, and export compression (e.g., Discord size targets).

use std::process::Command;

/// Checks whether `ffmpeg` is available on the system PATH.
/// Once the Windows FFmpeg sidecar binary is bundled, this will resolve the
/// sidecar first and fall back to PATH for development.
pub fn is_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffmpeg_cli_check_runs_without_panicking() {
        let _ = is_available();
    }
}
