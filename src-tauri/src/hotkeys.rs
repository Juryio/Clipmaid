//! Native Windows global hotkey manager (`RegisterHotKey` / `UnregisterHotKey`)
//! so Clipmaid shortcuts work even while fullscreen games have focus.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HotkeyAction {
    SaveClip(Option<u32>),
    ToggleDesktopCapture,
    ToggleMicMute,
    ToggleManualRecording,
    TakeScreenshot,
    AddBookmark,
}

impl HotkeyAction {
    pub fn event_payload(&self) -> String {
        match self {
            HotkeyAction::SaveClip(Some(secs)) => format!("save_clip:{secs}"),
            HotkeyAction::SaveClip(None) => "save_clip".to_string(),
            HotkeyAction::ToggleDesktopCapture => "toggle_desktop_capture".to_string(),
            HotkeyAction::ToggleMicMute => "toggle_mic_mute".to_string(),
            HotkeyAction::ToggleManualRecording => "toggle_manual_recording".to_string(),
            HotkeyAction::TakeScreenshot => "take_screenshot".to_string(),
            HotkeyAction::AddBookmark => "add_bookmark".to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedHotkey {
    /// Win32 modifier bitmask (`MOD_ALT = 0x0001`, `MOD_CONTROL = 0x0002`,
    /// `MOD_SHIFT = 0x0004`, `MOD_WIN = 0x0008`, `MOD_NOREPEAT = 0x4000`).
    pub modifiers: u32,
    /// Win32 Virtual-Key code (`VK_*`).
    pub vk: u32,
}

const MOD_ALT_BIT: u32 = 0x0001;
const MOD_CONTROL_BIT: u32 = 0x0002;
const MOD_SHIFT_BIT: u32 = 0x0004;
const MOD_WIN_BIT: u32 = 0x0008;
const MOD_NOREPEAT_BIT: u32 = 0x4000;

/// Parses a single hotkey combo like `"F8"`, `"Alt+C"`, or `"Ctrl+Shift+S"`.
pub fn parse_single_hotkey(raw: &str) -> Option<ParsedHotkey> {
    let mut modifiers = MOD_NOREPEAT_BIT;
    let mut vk: Option<u32> = None;

    for token in raw.split('+').map(str::trim).filter(|t| !t.is_empty()) {
        let lower = token.to_ascii_lowercase();
        match lower.as_str() {
            "alt" | "option" => modifiers |= MOD_ALT_BIT,
            "ctrl" | "control" | "strg" => modifiers |= MOD_CONTROL_BIT,
            "shift" | "umschalt" => modifiers |= MOD_SHIFT_BIT,
            "win" | "super" | "meta" | "cmd" => modifiers |= MOD_WIN_BIT,
            _ => {
                vk = parse_virtual_key(&lower);
            }
        }
    }

    vk.map(|code| ParsedHotkey {
        modifiers,
        vk: code,
    })
}

/// Parses a slash-separated hotkey list like `"F8 / Alt+C"` into all valid combos.
pub fn parse_hotkey_list(raw: &str) -> Vec<ParsedHotkey> {
    raw.split('/')
        .filter_map(|part| parse_single_hotkey(part.trim()))
        .collect()
}

fn parse_virtual_key(token: &str) -> Option<u32> {
    // Function keys F1..F24 (VK_F1 = 0x70)
    if let Some(num_str) = token.strip_prefix('f') {
        if let Ok(n) = num_str.parse::<u32>() {
            if (1..=24).contains(&n) {
                return Some(0x70 + (n - 1));
            }
        }
    }

    // Single ASCII letter A..Z (0x41..=0x5A) or digit 0..9 (0x30..=0x39)
    if token.len() == 1 {
        let b = token.as_bytes()[0];
        if b.is_ascii_alphabetic() {
            return Some(u32::from(b.to_ascii_uppercase()));
        }
        if b.is_ascii_digit() {
            return Some(u32::from(b));
        }
    }

    // Numpad keys Numpad0..Numpad9 (VK_NUMPAD0 = 0x60)
    if let Some(num_str) = token.strip_prefix("numpad") {
        if let Ok(n) = num_str.parse::<u32>() {
            if n <= 9 {
                return Some(0x60 + n);
            }
        }
    }

    match token {
        "space" | "leertaste" => Some(0x20),
        "insert" | "ins" | "einfg" => Some(0x2D),
        "delete" | "del" | "entf" => Some(0x2E),
        "home" | "pos1" => Some(0x24),
        "end" | "ende" => Some(0x23),
        "pageup" | "pgup" => Some(0x21),
        "pagedown" | "pgdn" => Some(0x22),
        "pause" => Some(0x13),
        "printscreen" | "prtsc" | "druck" => Some(0x2C),
        "scrolllock" => Some(0x91),
        "up" | "arrowup" => Some(0x26),
        "down" | "arrowdown" => Some(0x28),
        "left" | "arrowleft" => Some(0x25),
        "right" | "arrowright" => Some(0x27),
        "numpadadd" | "num+" => Some(0x6B),
        "numpadsubtract" | "num-" => Some(0x6D),
        "numpadmultiply" | "num*" => Some(0x6A),
        "numpaddivide" | "num/" => Some(0x6F),
        "minus" | "-" => Some(0xBD),
        "equal" | "=" => Some(0xBB),
        "comma" | "," => Some(0xBC),
        "period" | "." => Some(0xBE),
        "slash" | "/" => Some(0xBF),
        "semicolon" | ";" => Some(0xBA),
        "bracketleft" | "[" => Some(0xDB),
        "bracketright" | "]" => Some(0xDD),
        "backslash" | "\\" => Some(0xDC),
        "backquote" | "`" => Some(0xC0),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use std::collections::HashMap;
    use std::sync::mpsc;
    use std::thread::{self, JoinHandle};
    use std::time::Duration;

    use tauri::{AppHandle, Emitter};
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_HOTKEY, WM_QUIT,
    };

    use super::{parse_hotkey_list, HotkeyAction, ParsedHotkey};
    use crate::settings::ClipmaidSettings;

    pub struct HotkeysManager {
        thread_id: Option<u32>,
        handle: Option<JoinHandle<()>>,
    }

    impl Default for HotkeysManager {
        fn default() -> Self {
            Self::new()
        }
    }

    impl HotkeysManager {
        pub fn new() -> Self {
            Self {
                thread_id: None,
                handle: None,
            }
        }

        pub fn start(&mut self, app_handle: AppHandle, settings: &ClipmaidSettings) {
            self.stop();

            let bindings = collect_bindings(settings);
            if bindings.is_empty() {
                return;
            }

            let (tx, rx) = mpsc::channel::<u32>();
            let handle = thread::Builder::new()
                .name("clipmaid-global-hotkeys".to_string())
                .spawn(move || unsafe {
                    // Ensure this thread has a Win32 message queue before reporting its thread ID.
                    let mut dummy = MSG::default();
                    let _ = PeekMessageW(&mut dummy, HWND::default(), 0, 0, PM_NOREMOVE);

                    let tid = GetCurrentThreadId();
                    let _ = tx.send(tid);

                    let mut registered: HashMap<i32, HotkeyAction> = HashMap::new();
                    for (idx, (hotkey, action)) in bindings.into_iter().enumerate() {
                        let id = (idx as i32) + 1;
                        if RegisterHotKey(
                            HWND::default(),
                            id,
                            HOT_KEY_MODIFIERS(hotkey.modifiers),
                            hotkey.vk,
                        )
                        .is_ok()
                        {
                            registered.insert(id, action);
                        }
                    }

                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                        if msg.message == WM_HOTKEY {
                            let id = msg.wParam.0 as i32;
                            if let Some(action) = registered.get(&id) {
                                let _ = app_handle.emit("clipmaid://hotkey", action.event_payload());
                            }
                        }
                    }

                    for id in registered.keys() {
                        let _ = UnregisterHotKey(HWND::default(), *id);
                    }
                });

            if let Ok(join_handle) = handle {
                if let Ok(tid) = rx.recv_timeout(Duration::from_secs(2)) {
                    self.thread_id = Some(tid);
                }
                self.handle = Some(join_handle);
            }
        }

        pub fn stop(&mut self) {
            if let Some(tid) = self.thread_id.take() {
                unsafe {
                    let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    impl Drop for HotkeysManager {
        fn drop(&mut self) {
            self.stop();
        }
    }

    fn collect_bindings(settings: &ClipmaidSettings) -> Vec<(ParsedHotkey, HotkeyAction)> {
        let mut out = Vec::new();
        let mut seen: std::collections::HashSet<(u32, u32)> = std::collections::HashSet::new();

        for preset in &settings.clip_hotkeys {
            for hk in parse_hotkey_list(&preset.hotkey) {
                if seen.insert((hk.modifiers, hk.vk)) {
                    out.push((hk, HotkeyAction::SaveClip(Some(preset.duration_sec))));
                }
            }
        }
        for hk in parse_hotkey_list(&settings.hotkey) {
            if seen.insert((hk.modifiers, hk.vk)) {
                out.push((hk, HotkeyAction::SaveClip(None)));
            }
        }
        for hk in parse_hotkey_list(&settings.desktop_capture_hotkey) {
            if seen.insert((hk.modifiers, hk.vk)) {
                out.push((hk, HotkeyAction::ToggleDesktopCapture));
            }
        }
        for hk in parse_hotkey_list(&settings.mic_mute_hotkey) {
            if seen.insert((hk.modifiers, hk.vk)) {
                out.push((hk, HotkeyAction::ToggleMicMute));
            }
        }
        for hk in parse_hotkey_list(&settings.recording_hotkey) {
            if seen.insert((hk.modifiers, hk.vk)) {
                out.push((hk, HotkeyAction::ToggleManualRecording));
            }
        }
        for hk in parse_hotkey_list(&settings.screenshot_hotkey) {
            if seen.insert((hk.modifiers, hk.vk)) {
                out.push((hk, HotkeyAction::TakeScreenshot));
            }
        }
        for hk in parse_hotkey_list(&settings.bookmark_hotkey) {
            if seen.insert((hk.modifiers, hk.vk)) {
                out.push((hk, HotkeyAction::AddBookmark));
            }
        }
        out
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use tauri::AppHandle;

    use crate::settings::ClipmaidSettings;

    #[derive(Default)]
    pub struct HotkeysManager;

    impl HotkeysManager {
        pub fn new() -> Self {
            Self
        }

        pub fn start(&mut self, _app_handle: AppHandle, _settings: &ClipmaidSettings) {}

        pub fn stop(&mut self) {}
    }
}

pub use imp::HotkeysManager;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_and_multi_hotkeys() {
        let list = parse_hotkey_list("F8 / Alt+C");
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].vk, 0x77); // VK_F8
        assert_eq!(list[0].modifiers, MOD_NOREPEAT_BIT);

        assert_eq!(list[1].vk, b'C' as u32);
        assert_eq!(list[1].modifiers, MOD_ALT_BIT | MOD_NOREPEAT_BIT);
    }

    #[test]
    fn parses_complex_modifier_combinations() {
        let hk = parse_single_hotkey("Ctrl+Shift+M").expect("should parse Ctrl+Shift+M");
        assert_eq!(hk.vk, b'M' as u32);
        assert_eq!(
            hk.modifiers,
            MOD_CONTROL_BIT | MOD_SHIFT_BIT | MOD_NOREPEAT_BIT
        );

        assert!(parse_single_hotkey("").is_none());
        assert!(parse_single_hotkey("Ctrl+Alt").is_none());
    }
}
