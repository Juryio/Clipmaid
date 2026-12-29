//! Windows-native OCR Vision detection (BETA) for games without free local Live APIs.
//! Uses Win32 GDI screen crop + `Windows.Media.Ocr.OcrEngine` with frame-hash deduplication.

/// Returns `true` if `needle` appears in `haystack` bounded by non-alphanumeric characters
/// (or string boundaries) on both sides.
fn contains_word_phrase(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut search_start = 0;
    while let Some(rel_idx) = haystack[search_start..].find(needle) {
        let start = search_start + rel_idx;
        let end = start + needle.len();
        let before_ok = haystack[..start]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let after_ok = haystack[end..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
        // Advance past the current character safely along UTF-8 boundaries.
        let step = haystack[start..].chars().next().map_or(1, char::len_utf8);
        search_start = start + step;
    }
    false
}

/// Matches recognized HUD OCR text against known English and German event keywords.
/// Returns `Some((trigger_id, display_label))` when a highlight keyword is detected.
pub fn match_vision_text(game_id: &str, text: &str) -> Option<(&'static str, &'static str)> {
    let lower = text.to_lowercase();
    if lower.trim().is_empty() {
        return None;
    }
    let has = |phrase: &str| contains_word_phrase(&lower, phrase);

    match game_id {
        "valorant" => {
            if has("team ace") || has("quadra") || has("triple") {
                Some(("multi_kill", "Multi-Kill"))
            } else if has("ace") || has("ass!") || has("penta") {
                Some(("multi_kill", "Ace"))
            } else if has("clutch") || has("flawless") || has("makellos") {
                Some(("clutch", "Clutch / Flawless"))
            } else if has("victory") || has("sieg") {
                Some(("victory", "Sieg"))
            } else if has("eliminated") || has("elimination") || has("killed") || has("eliminiert") {
                Some(("kill", "Kill"))
            } else {
                None
            }
        }
        "fortnite" => {
            if has("victory royale") || has("epischer sieg") || has("#1") {
                Some(("victory", "Victory Royale"))
            } else if has("double") || has("triple") || has("squad wipe") {
                Some(("multi_kill", "Multi-Kill"))
            } else if has("eliminated")
                || has("elimination")
                || has("eliminiert")
                || has("knocked")
            {
                Some(("kill", "Eliminierung"))
            } else {
                None
            }
        }
        "cod" => {
            if has("warzone victory") || has("victory") || has("sieg") {
                Some(("victory", "Victory"))
            } else if has("fury kill")
                || has("frenzy kill")
                || has("triple kill")
                || has("double kill")
                || has("dreifachkill")
                || has("doppelkill")
                || has("quad feed")
            {
                Some(("multi_kill", "Multi-Kill"))
            } else if has("elimination") || has("eliminierung") || has("longshot") {
                Some(("kill", "Kill"))
            } else {
                None
            }
        }
        "apex" => {
            if has("champion") || has("you are the champion") {
                Some(("victory", "Champion"))
            } else if has("squad eliminated") || has("trupp eliminiert") {
                Some(("multi_kill", "Squad Eliminated"))
            } else if has("eliminated") || has("knockdown") || has("eliminiert") {
                Some(("kill", "Kill / Knockdown"))
            } else {
                None
            }
        }
        "overwatch2" => {
            if has("team kill")
                || has("quintuple")
                || has("quadruple")
                || has("triple kill")
                || has("double kill")
                || has("dreifach")
            {
                Some(("multi_kill", "Multi-Kill"))
            } else if has("victory") || has("sieg") {
                Some(("victory", "Victory"))
            } else {
                None
            }
        }
        "r6" => {
            if has("ace") {
                Some(("multi_kill", "Ace"))
            } else if has("double") || has("triple") || has("quadra") {
                Some(("multi_kill", "Multi-Kill"))
            } else if has("round won") || has("victory") || has("runde gewonnen") {
                Some(("victory", "Rundensieg"))
            } else if has("injured") || has("eliminated") || has("elimination") || has("kill") {
                Some(("kill", "Kill"))
            } else {
                None
            }
        }
        "pubg" => {
            if has("winner winner") || has("chicken dinner") {
                Some(("victory", "Chicken Dinner"))
            } else if has("double")
                || has("triple")
                || has("multi kill")
                || has("multi-kill")
                || has("multikill")
            {
                Some(("multi_kill", "Multi-Kill"))
            } else if has("killed") || has("eliminated") || has("elimination") || has("getötet") {
                Some(("kill", "Kill"))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Holds thread-scoped WinRT initialization and a cached `OcrEngine` instance for the poller thread.
#[cfg(target_os = "windows")]
pub struct VisionOcrSession {
    ro_initialized: bool,
    engine: Option<windows::Media::Ocr::OcrEngine>,
}

#[cfg(target_os = "windows")]
impl VisionOcrSession {
    /// Initializes WinRT as multithreaded (`RO_INIT_MULTITHREADED`) once on the calling thread
    /// and caches `OcrEngine`.
    pub fn new() -> Self {
        const RO_INIT_MULTITHREADED: i32 = 1;
        const S_OK: i32 = 0;
        const S_FALSE: i32 = 1;

        #[link(name = "runtimeobject")]
        extern "system" {
            fn RoInitialize(init_type: i32) -> i32;
        }

        let hr = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        let ro_initialized = hr == S_OK || hr == S_FALSE;
        let engine = windows::Media::Ocr::OcrEngine::TryCreateFromUserProfileLanguages().ok();
        Self {
            ro_initialized,
            engine,
        }
    }

    /// Captures a lightweight center-HUD band of the primary monitor, skips OCR if the frame hash
    /// has not changed, and runs the cached Windows native OCR engine to detect highlight banners.
    pub fn capture_and_ocr_hud(
        &mut self,
        game_id: &str,
        prev_hash: &mut u64,
    ) -> Option<(String, String)> {
        if self.engine.is_none() {
            self.engine = windows::Media::Ocr::OcrEngine::TryCreateFromUserProfileLanguages().ok();
        }
        let engine = self.engine.as_ref()?;
        capture_and_ocr_hud_with_engine(engine, game_id, prev_hash)
    }
}

#[cfg(target_os = "windows")]
impl Default for VisionOcrSession {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(target_os = "windows")]
impl Drop for VisionOcrSession {
    fn drop(&mut self) {
        if self.ro_initialized {
            #[link(name = "runtimeobject")]
            extern "system" {
                fn RoUninitialize();
            }
            unsafe {
                RoUninitialize();
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub struct VisionOcrSession;

#[cfg(not(target_os = "windows"))]
impl VisionOcrSession {
    pub fn new() -> Self {
        Self
    }

    pub fn capture_and_ocr_hud(
        &mut self,
        _game_id: &str,
        _prev_hash: &mut u64,
    ) -> Option<(String, String)> {
        None
    }
}

#[cfg(not(target_os = "windows"))]
impl Default for VisionOcrSession {
    fn default() -> Self {
        Self::new()
    }
}

/// Captures a lightweight center-HUD band of the primary monitor, skips OCR if the frame hash
/// has not changed, and runs Windows native OCR using the supplied cached engine.
#[cfg(target_os = "windows")]
fn capture_and_ocr_hud_with_engine(
    engine: &windows::Media::Ocr::OcrEngine,
    game_id: &str,
    prev_hash: &mut u64,
) -> Option<(String, String)> {
    use std::ffi::c_void;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Storage::Streams::DataWriter;
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        SRCCOPY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    unsafe {
        let screen_w = GetSystemMetrics(SM_CXSCREEN);
        let screen_h = GetSystemMetrics(SM_CYSCREEN);
        if screen_w < 320 || screen_h < 240 {
            return None;
        }

        // Crop center-horizontal HUD band (middle 60% width, upper-center 15%..65% height)
        let crop_x = (screen_w as f32 * 0.20) as i32;
        let crop_y = (screen_h as f32 * 0.15) as i32;
        let crop_w = ((screen_w as f32 * 0.60) as i32).max(160);
        let crop_h = ((screen_h as f32 * 0.50) as i32).max(120);

        let hdc_screen = GetDC(None);
        if hdc_screen.is_invalid() {
            return None;
        }
        let hdc_mem = CreateCompatibleDC(hdc_screen);
        let hbm = CreateCompatibleBitmap(hdc_screen, crop_w, crop_h);
        if hdc_mem.is_invalid() || hbm.is_invalid() {
            if !hbm.is_invalid() {
                let _ = DeleteObject(hbm);
            }
            if !hdc_mem.is_invalid() {
                let _ = DeleteDC(hdc_mem);
            }
            let _ = ReleaseDC(None, hdc_screen);
            return None;
        }

        let old_obj = SelectObject(hdc_mem, hbm);
        let blt_ok = BitBlt(
            hdc_mem, 0, 0, crop_w, crop_h, hdc_screen, crop_x, crop_y, SRCCOPY,
        )
        .is_ok();

        let mut buf = vec![0u8; (crop_w as usize) * (crop_h as usize) * 4];
        let mut got_bits = false;
        if blt_ok {
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: crop_w,
                    biHeight: -crop_h, // top-down BGRA
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let lines = GetDIBits(
                hdc_mem,
                hbm,
                0,
                crop_h as u32,
                Some(buf.as_mut_ptr() as *mut c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            got_bits = lines > 0;
        }

        let _ = SelectObject(hdc_mem, old_obj);
        let _ = DeleteObject(hbm);
        let _ = DeleteDC(hdc_mem);
        let _ = ReleaseDC(None, hdc_screen);

        if !got_bits {
            return None;
        }

        // Fast sampled FNV-1a hash to skip OCR when the HUD did not change
        let mut hash: u64 = 0xcbf29ce484222325;
        for &b in buf.iter().step_by(97) {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(0x100000001b3);
        }
        if hash == *prev_hash {
            return None;
        }
        *prev_hash = hash;

        let writer = DataWriter::new().ok()?;
        writer.WriteBytes(&buf).ok()?;
        let ibuf = writer.DetachBuffer().ok()?;
        let bitmap =
            SoftwareBitmap::CreateCopyFromBuffer(&ibuf, BitmapPixelFormat::Bgra8, crop_w, crop_h)
                .ok()?;
        let result = engine.RecognizeAsync(&bitmap).ok()?.get().ok()?;
        let text = result.Text().ok()?.to_string();

        match_vision_text(game_id, &text).map(|(id, label)| (id.to_string(), label.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_vision_keywords_for_beta_games() {
        assert_eq!(
            match_vision_text("valorant", "TEAM ACE"),
            Some(("multi_kill", "Multi-Kill"))
        );
        assert_eq!(
            match_vision_text("valorant", "ACE"),
            Some(("multi_kill", "Ace"))
        );
        assert_eq!(
            match_vision_text("valorant", "FLAWLESS"),
            Some(("clutch", "Clutch / Flawless"))
        );
        assert_eq!(
            match_vision_text("fortnite", "VICTORY ROYALE!"),
            Some(("victory", "Victory Royale"))
        );
        assert_eq!(
            match_vision_text("fortnite", "You placed #1!"),
            Some(("victory", "Victory Royale"))
        );
        assert_eq!(
            match_vision_text("cod", "TRIPLE KILL +300"),
            Some(("multi_kill", "Multi-Kill"))
        );
        assert_eq!(
            match_vision_text("apex", "SQUAD ELIMINATED"),
            Some(("multi_kill", "Squad Eliminated"))
        );
        assert_eq!(
            match_vision_text("overwatch2", "TEAM KILL!"),
            Some(("multi_kill", "Multi-Kill"))
        );
        assert_eq!(
            match_vision_text("r6", "ROUND WON"),
            Some(("victory", "Rundensieg"))
        );
        assert_eq!(
            match_vision_text("pubg", "Winner Winner Chicken Dinner"),
            Some(("victory", "Chicken Dinner"))
        );
        assert_eq!(
            match_vision_text("pubg", "GETÖTET"),
            Some(("kill", "Kill"))
        );
        assert_eq!(match_vision_text("valorant", "random lobby text"), None);
    }

    #[test]
    fn rejects_substring_false_positives() {
        assert_eq!(match_vision_text("valorant", "space"), None);
        assert_eq!(match_vision_text("valorant", "place"), None);
        assert_eq!(match_vision_text("r6", "space"), None);
        assert_eq!(match_vision_text("r6", "place"), None);
        assert_eq!(match_vision_text("fortnite", "#12"), None);
        assert_eq!(match_vision_text("r6", "skill"), None);
        assert_eq!(match_vision_text("pubg", "multiplayer"), None);
    }
}
