//! Floating always-on-top overlay banner notifications.

use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};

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

/// Scales a logical pixel dimension by a monitor DPI scale factor.
pub fn scale_logical_px(logical: i32, scale_factor: f64) -> i32 {
    let factor = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    (f64::from(logical) * factor).round().max(0.0) as i32
}

/// Computes the physical top-left `(x, y)` coordinates for the overlay banner
/// on the target monitor according to `overlay_position` (`"top-left"` or `"top-right"`),
/// scaling logical `overlay_width` and `margin` by `scale_factor`.
pub fn compute_overlay_position(
    mon_x: i32,
    mon_y: i32,
    mon_width: u32,
    overlay_width: i32,
    margin: i32,
    scale_factor: f64,
    overlay_position: &str,
) -> (i32, i32) {
    let scaled_overlay_width = scale_logical_px(overlay_width, scale_factor);
    let scaled_margin = scale_logical_px(margin, scale_factor);
    let is_left = overlay_position.eq_ignore_ascii_case("top-left");
    let x = if is_left {
        mon_x + scaled_margin
    } else {
        mon_x + mon_width as i32 - scaled_overlay_width - scaled_margin
    };
    let y = mon_y + scaled_margin;
    (x, y)
}

fn resolve_target_scale_factor(
    win: &tauri::WebviewWindow,
    target: Option<&capture::MonitorInfo>,
) -> f64 {
    if let Some(mon) = target {
        if let Ok(tauri_monitors) = win.available_monitors() {
            if let Some(matched) = tauri_monitors.iter().find(|tm| {
                let p = tm.position();
                let s = tm.size();
                p.x == mon.x && p.y == mon.y && s.width == mon.width && s.height == mon.height
            }) {
                let sf = matched.scale_factor();
                if sf.is_finite() && sf > 0.0 {
                    return sf;
                }
            }
        }
    }
    win.current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())
        .map(|m| m.scale_factor())
        .or_else(|| win.scale_factor().ok())
        .filter(|sf| sf.is_finite() && *sf > 0.0)
        .unwrap_or(1.0)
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

    let scale_factor = resolve_target_scale_factor(&win, target);
    let scaled_w = scale_logical_px(OVERLAY_WIDTH, scale_factor);
    let scaled_h = scale_logical_px(OVERLAY_HEIGHT, scale_factor);
    let scaled_margin = scale_logical_px(MARGIN, scale_factor);

    let (pos_x, pos_y) = if let Some(mon) = target {
        let (x, y) = compute_overlay_position(
            mon.x,
            mon.y,
            mon.width,
            OVERLAY_WIDTH,
            MARGIN,
            scale_factor,
            &settings.overlay_position,
        );
        let _ = win.set_size(PhysicalSize::new(scaled_w as u32, scaled_h as u32));
        let _ = win.set_position(PhysicalPosition::new(x, y));
        (x, y)
    } else if let Ok(pos) = win.outer_position() {
        let _ = win.set_size(PhysicalSize::new(scaled_w as u32, scaled_h as u32));
        (pos.x, pos.y)
    } else {
        let _ = win.set_size(PhysicalSize::new(scaled_w as u32, scaled_h as u32));
        (scaled_margin, scaled_margin)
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

    // Apply Win32 topmost / non-activating / click-through styles BEFORE showing
    // the banner so it never steals focus or flashes underneath fullscreen games.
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
                scaled_w,
                scaled_h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER,
            );
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    } else {
        let _ = win.show();
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (pos_x, pos_y, scaled_w, scaled_h);
        let _ = win.show();
    }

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
            compute_overlay_position(0, 0, 2560, 390, 24, 1.0, "top-left"),
            (24, 24)
        );
        assert_eq!(
            compute_overlay_position(-1920, 100, 1920, 390, 24, 1.0, "TOP-LEFT"),
            (-1896, 124)
        );
    }

    #[test]
    fn computes_top_right_overlay_position() {
        assert_eq!(
            compute_overlay_position(0, 0, 2560, 390, 24, 1.0, "top-right"),
            (2146, 24)
        );
        assert_eq!(
            compute_overlay_position(1920, 50, 1920, 390, 24, 1.0, "top-right"),
            (3426, 74)
        );
    }

    #[test]
    fn scales_overlay_position_and_dimensions_for_hidpi() {
        assert_eq!(scale_logical_px(390, 1.5), 585);
        assert_eq!(scale_logical_px(96, 1.5), 144);
        assert_eq!(scale_logical_px(24, 1.5), 36);
        assert_eq!(scale_logical_px(390, 2.0), 780);
        assert_eq!(scale_logical_px(390, f64::NAN), 390);
        assert_eq!(scale_logical_px(390, 0.0), 390);

        // 150% DPI on 2560px monitor: overlay = 585, margin = 36 => x = 2560 - 585 - 36 = 1939
        assert_eq!(
            compute_overlay_position(0, 0, 2560, 390, 24, 1.5, "top-right"),
            (1939, 36)
        );
        assert_eq!(
            compute_overlay_position(0, 0, 2560, 390, 24, 1.5, "top-left"),
            (36, 36)
        );
        // 125% DPI on 1920px monitor: overlay = 488, margin = 30 => x = 1920 - 488 - 30 = 1402
        assert_eq!(
            compute_overlay_position(0, 0, 1920, 390, 24, 1.25, "top-right"),
            (1402, 30)
        );
    }
}
