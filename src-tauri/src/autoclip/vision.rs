//! Windows-native OCR Vision detection (BETA) for games without free local Live APIs.
//! Uses Win32 GDI screen crop + `Windows.Media.Ocr.OcrEngine` with frame-hash deduplication.

/// Matches recognized HUD OCR text against known English and German event keywords.
/// Returns `Some((trigger_id, display_label))` when a highlight keyword is detected.
pub fn match_vision_text(game_id: &str, text: &str) -> Option<(&'static str, &'static str)> {
    let lower = text.to_ascii_lowercase();
    if lower.trim().is_empty() {
        return None;
    }

    match game_id {
        "valorant" => {
            if lower.contains("ace") || lower.contains("ass!") || lower.contains("penta") {
                Some(("multi_kill", "Ace"))
            } else if lower.contains("clutch") || lower.contains("flawless") || lower.contains("makellos") {
                Some(("clutch", "Clutch / Flawless"))
            } else if lower.contains("team ace") || lower.contains("quadra") || lower.contains("triple") {
                Some(("multi_kill", "Multi-Kill"))
            } else if lower.contains("victory") || lower.contains("sieg") {
                Some(("victory", "Sieg"))
            } else if lower.contains("eliminat") || lower.contains("killed") || lower.contains("eliminiert") {
                Some(("kill", "Kill"))
            } else {
                None
            }
        }
        "fortnite" => {
            if lower.contains("victory royale") || lower.contains("epischer sieg") || lower.contains("#1") {
                Some(("victory", "Victory Royale"))
            } else if lower.contains("double") || lower.contains("triple") || lower.contains("squad wipe") {
                Some(("multi_kill", "Multi-Kill"))
            } else if lower.contains("eliminat") || lower.contains("eliminiert") || lower.contains("knocked") {
                Some(("kill", "Eliminierung"))
            } else {
                None
            }
        }
        "cod" => {
            if lower.contains("warzone victory") || lower.contains("victory") || lower.contains("sieg") {
                Some(("victory", "Victory"))
            } else if lower.contains("fury kill")
                || lower.contains("frenzy kill")
                || lower.contains("triple kill")
                || lower.contains("double kill")
                || lower.contains("dreifachkill")
                || lower.contains("doppelkill")
                || lower.contains("quad feed")
            {
                Some(("multi_kill", "Multi-Kill"))
            } else if lower.contains("elimination") || lower.contains("eliminierung") || lower.contains("longshot") {
                Some(("kill", "Kill"))
            } else {
                None
            }
        }
        "apex" => {
            if lower.contains("champion") || lower.contains("you are the champion") {
                Some(("victory", "Champion"))
            } else if lower.contains("squad eliminated") || lower.contains("trupp eliminiert") {
                Some(("multi_kill", "Squad Eliminated"))
            } else if lower.contains("eliminated") || lower.contains("knockdown") || lower.contains("eliminiert") {
                Some(("kill", "Kill / Knockdown"))
            } else {
                None
            }
        }
        "overwatch2" => {
            if lower.contains("team kill")
                || lower.contains("quintuple")
                || lower.contains("quadruple")
                || lower.contains("triple kill")
                || lower.contains("double kill")
                || lower.contains("dreifach")
            {
                Some(("multi_kill", "Multi-Kill"))
            } else if lower.contains("victory") || lower.contains("sieg") {
                Some(("victory", "Victory"))
            } else {
                None
            }
        }
        "r6" => {
            if lower.contains("ace") {
                Some(("multi_kill", "Ace"))
            } else if lower.contains("double") || lower.contains("triple") || lower.contains("quadra") {
                Some(("multi_kill", "Multi-Kill"))
            } else if lower.contains("round won") || lower.contains("victory") || lower.contains("runde gewonnen") {
                Some(("victory", "Rundensieg"))
            } else if lower.contains("injured") || lower.contains("eliminat") || lower.contains("kill") {
                Some(("kill", "Kill"))
            } else {
                None
            }
        }
        "pubg" => {
            if lower.contains("winner winner") || lower.contains("chicken dinner") {
                Some(("victory", "Chicken Dinner"))
            } else if lower.contains("double") || lower.contains("triple") || lower.contains("multi") {
                Some(("multi_kill", "Multi-Kill"))
            } else if lower.contains("killed") || lower.contains("eliminat") || lower.contains("getötet") {
                Some(("kill", "Kill"))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Captures a lightweight center-HUD band of the primary monitor, skips OCR if the frame hash
/// has not changed, and runs Windows native OCR to detect highlight banners.
#[cfg(target_os = "windows")]
pub fn capture_and_ocr_hud(game_id: &str, prev_hash: &mut u64) -> Option<(String, String)> {
    use std::ffi::c_void;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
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

        let engine = OcrEngine::TryCreateFromUserProfileLanguages().ok()?;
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

#[cfg(not(target_os = "windows"))]
pub fn capture_and_ocr_hud(_game_id: &str, _prev_hash: &mut u64) -> Option<(String, String)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_vision_keywords_for_beta_games() {
        assert_eq!(
            match_vision_text("valorant", "TEAM ACE"),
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
        assert_eq!(match_vision_text("valorant", "random lobby text"), None);
    }
}
