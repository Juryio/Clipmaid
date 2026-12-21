//! Floating always-on-top overlay banner notifications.

use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition};

use crate::capture;
use crate::settings::ClipmaidSettings;

const OVERLAY_WIDTH: i32 = 390;
const OVERLAY_HEIGHT: i32 = 96;
const MARGIN: i32 = 24;

#[derive(Debug, Clone, Serialize)]
pub struct OverlayNotification {
    pub title: String,
    pub subtitle: String,
    pub kind: String,
    pub theme: String,
    pub font: String,
    pub radius: String,
    pub border: String,
    pub seq: u64,
}

static OVERLAY_SEQ: AtomicU64 = AtomicU64::new(1);

/// Computes the physical top-left `(x, y)` coordinates for the overlay banner
/// on the target monitor according to `overlay_position` (`"top-left"` or `"top-right"`).
pub fn compute_overlay_position(
    mon_x: i32,
    mon_y: i32,
    mon_width: u32,
    overlay_width: i32,
    margin: i32,
    overlay_position: &str,
) -> (i32, i32) {
    let is_left = overlay_position.eq_ignore_ascii_case("top-left");
    let x = if is_left {
        mon_x + margin
    } else {
        mon_x + mon_width as i32 - overlay_width - margin
    };
    let y = mon_y + margin;
    (x, y)
}

/// Positions and displays the translucent floating notification banner on the selected monitor.
pub fn show_overlay(
    app_handle: &AppHandle,
    settings: &ClipmaidSettings,
    title: &str,
    subtitle: &str,
    kind: &str,
) {
    let Some(win) = app_handle.get_webview_window("overlay") else {
        return;
    };

    let monitors = capture::list_monitors(None);
    let target = monitors
        .iter()
        .find(|m| !settings.selected_monitor_id.is_empty() && m.id == settings.selected_monitor_id)
        .or_else(|| monitors.iter().find(|m| m.is_primary))
        .or_else(|| monitors.first());

    let (pos_x, pos_y) = if let Some(mon) = target {
        let (x, y) = compute_overlay_position(
            mon.x,
            mon.y,
            mon.width,
            OVERLAY_WIDTH,
            MARGIN,
            &settings.overlay_position,
        );
        let _ = win.set_position(PhysicalPosition::new(x, y));
        (x, y)
    } else if let Ok(pos) = win.outer_position() {
        (pos.x, pos.y)
    } else {
        (MARGIN, MARGIN)
    };

    let seq = OVERLAY_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let payload = OverlayNotification {
        title: title.to_string(),
        subtitle: subtitle.to_string(),
        kind: kind.to_string(),
        theme: settings.ui_theme.clone(),
        font: settings.ui_font.clone(),
        radius: settings.ui_radius.clone(),
        border: settings.ui_border_style.clone(),
        seq,
    };

    let _ = win.set_ignore_cursor_events(true);
    let _ = win.emit("clipmaid://overlay-notify", payload);
    let _ = win.show();

    // Re-assert Win32 topmost / non-activating / click-through styles so the banner
    // remains visible above borderless and fullscreen games without stealing focus.
    #[cfg(target_os = "windows")]
    if let Ok(hwnd_raw) = win.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongW, SetWindowLongW, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_TOPMOST,
            SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_SHOWWINDOW, SW_SHOWNOACTIVATE, WS_EX_NOACTIVATE,
            WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
        };

        let hwnd = HWND(hwnd_raw.0);
        unsafe {
            let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
            let enforced = ex_style
                | (WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT).0
                    as i32;
            SetWindowLongW(hwnd, GWL_EXSTYLE, enforced);
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                pos_x,
                pos_y,
                OVERLAY_WIDTH,
                OVERLAY_HEIGHT,
                SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER,
            );
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    }

    #[cfg(not(target_os = "windows"))]
    let _ = (pos_x, pos_y);

    let win_clone = win.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(3500));
        if OVERLAY_SEQ.load(Ordering::SeqCst) == seq {
            let _ = win_clone.hide();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_top_left_overlay_position() {
        assert_eq!(
            compute_overlay_position(0, 0, 2560, 390, 24, "top-left"),
            (24, 24)
        );
        assert_eq!(
            compute_overlay_position(-1920, 100, 1920, 390, 24, "TOP-LEFT"),
            (-1896, 124)
        );
    }

    #[test]
    fn computes_top_right_overlay_position() {
        assert_eq!(
            compute_overlay_position(0, 0, 2560, 390, 24, "top-right"),
            (2146, 24)
        );
        assert_eq!(
            compute_overlay_position(1920, 50, 1920, 390, 24, "top-right"),
            (3426, 74)
        );
    }
}
