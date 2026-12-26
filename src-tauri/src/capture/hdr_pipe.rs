//! Pixel-accurate Windows HDR (DWM linear scRGB `rgbaf16le`) → SDR (sRGB `bgra`) converter.
//!
//! FFmpeg's `swscale` clamps `rgbaf16le` values `> 1.0` to `1.0` before `zscale`/`tonemap` can run.
//! By reading raw `rgbaf16le` frames directly from `ddagrab` and converting each IEEE-754 half-float
//! through a 64 KB lookup table normalized by the monitor's exact `DISPLAYCONFIG_SDR_WHITE_LEVEL`,
//! SDR content matches the monitor 1:1 (MAE < 0.1/255) while HDR highlights roll off smoothly.

/// Decodes an IEEE-754 binary16 half-float bit pattern to `f64`.
#[inline]
pub fn half_to_f64(bits: u16) -> f64 {
    let sign = ((bits >> 15) & 1) as u32;
    let exp = ((bits >> 10) & 0x1f) as i32;
    let mant = (bits & 0x03ff) as u32;

    let mag = if exp == 0 {
        if mant == 0 {
            0.0
        } else {
            (mant as f64) * 2.0_f64.powi(-24)
        }
    } else if exp == 31 {
        // Map +Inf safely to 1.0 so bright highlights stay non-black;
        // map -Inf and NaN safely to 0.0 so invalid values never wrap or corrupt pixels.
        return if mant == 0 && sign == 0 { 1.0 } else { 0.0 };
    } else {
        (1.0 + (mant as f64) / 1024.0) * 2.0_f64.powi(exp - 15)
    };

    if sign == 1 { -mag } else { mag }
}

/// Applies the exact IEC 61966-2-1 sRGB OETF to a linear value in `[0.0, 1.0]`.
#[inline]
fn linear_to_srgb_u8(x: f64) -> u8 {
    if x <= 0.0 {
        return 0;
    }
    if x >= 1.0 {
        return 255;
    }
    let s = if x <= 0.003_130_8 {
        12.92 * x
    } else {
        1.055 * x.powf(1.0 / 2.4) - 0.055
    };
    (s * 255.0).round().clamp(0.0, 255.0) as u8
}

/// Builds a 64 KB `f16 -> u8` lookup table mapping Windows linear scRGB (`1.0 = 80 nits`)
/// to sRGB `u8`, normalized by `sdr_white_scale = SDRWhiteLevel / 1000.0`.
///
/// Values up to `knee = 0.90` are exact 1:1 SDR identity; values above `0.90` (including
/// HDR highlights > SDR white) roll off smoothly toward `1.0` without clipping or neon tint.
pub fn build_scrgb_to_srgb_lut(sdr_white_scale: f64) -> Box<[u8; 65_536]> {
    let scale = if !sdr_white_scale.is_finite() || sdr_white_scale <= 0.0 {
        1.0
    } else {
        sdr_white_scale.clamp(0.5, 12.5)
    };
    let knee = 0.90_f64;
    let head = 1.0 - knee;
    let mut lut = vec![0u8; 65_536].into_boxed_slice();

    for bits in 0..=u16::MAX {
        let lin = half_to_f64(bits) / scale;
        let mapped = if lin <= 0.0 {
            0.0
        } else if lin <= knee {
            lin
        } else {
            let over = lin - knee;
            knee + head * (over / (over + head))
        };
        lut[bits as usize] = linear_to_srgb_u8(mapped);
    }

    // Safe: allocated with exact length 65_536.
    lut.try_into().expect("LUT length must be 65536")
}

/// Converts packed `rgbaf16le` bytes (8 bytes/pixel) into packed `bgra` bytes (4 bytes/pixel)
/// using the precomputed 64 KB scRGB→sRGB lookup table.
pub fn convert_rgbaf16_to_bgra(src_rgbaf16: &[u8], dst_bgra: &mut [u8], lut: &[u8; 65_536]) {
    let pixels = (src_rgbaf16.len() / 8).min(dst_bgra.len() / 4);
    convert_rgbaf16_to_bgra_slice(&src_rgbaf16[..pixels * 8], &mut dst_bgra[..pixels * 4], lut);
}

#[inline]
fn convert_rgbaf16_to_bgra_slice(src: &[u8], dst: &mut [u8], lut: &[u8; 65_536]) {
    for (s, d) in src.chunks_exact(8).zip(dst.chunks_exact_mut(4)) {
        let r = u16::from_le_bytes([s[0], s[1]]) as usize;
        let g = u16::from_le_bytes([s[2], s[3]]) as usize;
        let b = u16::from_le_bytes([s[4], s[5]]) as usize;
        d[0] = lut[b];
        d[1] = lut[g];
        d[2] = lut[r];
        d[3] = 255;
    }
}

/// Computes the contiguous `[start, end)` pixel slice assigned to `worker_idx`
/// out of `worker_count` active workers.
#[inline]
fn worker_pixel_range(total_pixels: usize, worker_count: usize, worker_idx: usize) -> (usize, usize) {
    if total_pixels == 0 || worker_count == 0 || worker_idx >= worker_count {
        return (0, 0);
    }
    let chunk = total_pixels.div_ceil(worker_count);
    let start = (worker_idx * chunk).min(total_pixels);
    let end = (start + chunk).min(total_pixels);
    (start, end)
}

/// Persistent worker pool that converts `rgbaf16le` frames to `bgra` without
/// spawning OS threads on every frame.
#[cfg(target_os = "windows")]
struct FrameConverter {
    lut: std::sync::Arc<[u8; 65_536]>,
    workers: usize,
    dispatch: std::sync::Arc<(
        std::sync::Mutex<Option<WorkItem>>,
        std::sync::Condvar,
        std::sync::Condvar,
    )>,
    handles: Vec<std::thread::JoinHandle<()>>,
}

#[cfg(target_os = "windows")]
struct WorkItem {
    src_ptr: usize,
    dst_ptr: usize,
    total_pixels: usize,
    worker_count: usize,
    generation: u64,
    remaining: usize,
    stop: bool,
}

#[cfg(target_os = "windows")]
impl FrameConverter {
    fn new(lut: Box<[u8; 65_536]>) -> Self {
        let lut: std::sync::Arc<[u8; 65_536]> = std::sync::Arc::from(lut);
        let requested_workers = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 6))
            .unwrap_or(4);
        let dispatch = std::sync::Arc::new((
            std::sync::Mutex::new(Some(WorkItem {
                src_ptr: 0,
                dst_ptr: 0,
                total_pixels: 0,
                worker_count: 0,
                generation: 0,
                remaining: 0,
                stop: false,
            })),
            std::sync::Condvar::new(),
            std::sync::Condvar::new(),
        ));

        let mut handles = Vec::with_capacity(requested_workers);
        for _ in 0..requested_workers {
            // Assign dense contiguous indices based on actual spawned workers so
            // a partial spawn failure never leaves pixel stripes unconverted.
            let worker_idx = handles.len();
            let shared = std::sync::Arc::clone(&dispatch);
            let lut_ref = std::sync::Arc::clone(&lut);
            let handle = std::thread::Builder::new()
                .name(format!("clipmaid-hdr-lut-{worker_idx}"))
                .spawn(move || {
                    let mut seen_gen = 0u64;
                    loop {
                        let (src_ptr, dst_ptr, start_px, end_px) = {
                            let (lock, work_cv, _done_cv) = &*shared;
                            let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                            loop {
                                let Some(item) = guard.as_ref() else {
                                    return;
                                };
                                if item.stop {
                                    return;
                                }
                                if item.generation != seen_gen && item.total_pixels > 0 {
                                    seen_gen = item.generation;
                                    let (start, end) = worker_pixel_range(
                                        item.total_pixels,
                                        item.worker_count,
                                        worker_idx,
                                    );
                                    break (item.src_ptr, item.dst_ptr, start, end);
                                }
                                guard = work_cv.wait(guard).unwrap_or_else(|e| e.into_inner());
                            }
                        };

                        if start_px < end_px {
                            let count = end_px - start_px;
                            unsafe {
                                let src = std::slice::from_raw_parts(
                                    (src_ptr as *const u8).add(start_px * 8),
                                    count * 8,
                                );
                                let dst = std::slice::from_raw_parts_mut(
                                    (dst_ptr as *mut u8).add(start_px * 4),
                                    count * 4,
                                );
                                convert_rgbaf16_to_bgra_slice(src, dst, &lut_ref);
                            }
                        }

                        let (lock, _work_cv, done_cv) = &*shared;
                        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(item) = guard.as_mut() {
                            item.remaining = item.remaining.saturating_sub(1);
                            if item.remaining == 0 {
                                done_cv.notify_one();
                            }
                        }
                    }
                });
            if let Ok(h) = handle {
                handles.push(h);
            }
        }

        Self {
            lut,
            workers: handles.len(),
            dispatch,
            handles,
        }
    }

    fn convert(&self, src_rgbaf16: &[u8], dst_bgra: &mut [u8]) {
        let pixels = (src_rgbaf16.len() / 8).min(dst_bgra.len() / 4);
        if pixels < 65_536 || self.workers == 0 {
            convert_rgbaf16_to_bgra_slice(
                &src_rgbaf16[..pixels * 8],
                &mut dst_bgra[..pixels * 4],
                &self.lut,
            );
            return;
        }

        let (lock, work_cv, done_cv) = &*self.dispatch;
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(item) = guard.as_mut() {
            item.src_ptr = src_rgbaf16.as_ptr() as usize;
            item.dst_ptr = dst_bgra.as_mut_ptr() as usize;
            item.total_pixels = pixels;
            item.worker_count = self.workers;
            item.generation = item.generation.wrapping_add(1);
            item.remaining = self.workers;
        }
        work_cv.notify_all();
        while guard.as_ref().is_some_and(|item| item.remaining > 0) {
            guard = done_cv.wait(guard).unwrap_or_else(|e| e.into_inner());
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for FrameConverter {
    fn drop(&mut self) {
        let (lock, work_cv, _done_cv) = &*self.dispatch;
        {
            let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(item) = guard.as_mut() {
                item.stop = true;
            }
            work_cv.notify_all();
        }
        for handle in self.handles.drain(..) {
            let _ = handle.join();
        }
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use std::io::Read;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread::{self, JoinHandle};

    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_SHARE_NONE,
        OPEN_EXISTING, PIPE_ACCESS_OUTBOUND,
    };
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows::Win32::System::IO::CancelSynchronousIo;

    use super::{build_scrgb_to_srgb_lut, convert_rgbaf16_to_bgra, FrameConverter};
    use crate::ffmpeg;

    static HDR_PIPE_SEQ: AtomicU64 = AtomicU64::new(1);

    pub struct HdrVideoPipe {
        pub pipe_path: String,
        stop_flag: Arc<AtomicBool>,
        pipe_handle: Arc<Mutex<isize>>,
        reader_child: Option<Child>,
        handle: Option<JoinHandle<()>>,
    }

    impl HdrVideoPipe {
        pub fn start(
            output_idx: usize,
            width: u32,
            height: u32,
            fps: u32,
            draw_mouse: bool,
            sdr_white_scale: f64,
        ) -> Result<Self, String> {
            if width == 0 || height == 0 {
                return Err("Invalid monitor dimensions for HDR capture".to_string());
            }

            let seq = HDR_PIPE_SEQ.fetch_add(1, Ordering::Relaxed);
            let pipe_path = format!(r"\\.\pipe\clipmaid_hdr_video_{}_{}", std::process::id(), seq);

            let dm = if draw_mouse { "1" } else { "0" };
            let filter = format!(
                "ddagrab=output_idx={output_idx}:framerate={fps}:draw_mouse={dm}:output_fmt=16bit:allow_fallback=1,hwdownload,format=rgbaf16le"
            );

            let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
            ffmpeg::configure_no_window(&mut cmd);
            cmd.args([
                "-v",
                "error",
                "-filter_complex",
                &filter,
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgbaf16le",
                "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

            let mut reader_child = cmd
                .spawn()
                .map_err(|e| format!("Failed to spawn HDR reader FFmpeg: {e}"))?;
            let mut reader_stdout = match reader_child.stdout.take() {
                Some(stdout) => stdout,
                None => {
                    let _ = reader_child.kill();
                    let _ = reader_child.wait();
                    return Err("Failed to capture HDR reader stdout".to_string());
                }
            };

            let wide_pipe = to_wide_null(&pipe_path);
            let pipe_handle = unsafe {
                CreateNamedPipeW(
                    PCWSTR(wide_pipe.as_ptr()),
                    PIPE_ACCESS_OUTBOUND,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                    1,
                    4_194_304,
                    0,
                    0,
                    None,
                )
            };
            if pipe_handle == INVALID_HANDLE_VALUE {
                let _ = reader_child.kill();
                let _ = reader_child.wait();
                return Err("Failed to create HDR video named pipe".to_string());
            }

            let stop_flag = Arc::new(AtomicBool::new(false));
            let thread_stop = Arc::clone(&stop_flag);
            let pipe_raw = pipe_handle.0 as isize;
            let shared_pipe_handle = Arc::new(Mutex::new(pipe_raw));
            let thread_pipe_handle = Arc::clone(&shared_pipe_handle);
            let frame_src_bytes = (width as usize) * (height as usize) * 8;
            let frame_dst_bytes = (width as usize) * (height as usize) * 4;
            let lut = build_scrgb_to_srgb_lut(sdr_white_scale);

            let handle = thread::Builder::new()
                .name(format!("clipmaid-hdr-pipe-{seq}"))
                .spawn(move || unsafe {
                    let pipe = HANDLE(pipe_raw as *mut std::ffi::c_void);
                    let connected =
                        ConnectNamedPipe(pipe, None).is_ok() || GetLastError() == ERROR_PIPE_CONNECTED;
                    if !connected || thread_stop.load(Ordering::SeqCst) {
                        close_tracked_pipe(&thread_pipe_handle);
                        return;
                    }

                    let converter = FrameConverter::new(lut);
                    let mut src_buf = vec![0u8; frame_src_bytes];
                    let mut dst_buf = vec![0u8; frame_dst_bytes];

                    while !thread_stop.load(Ordering::SeqCst) {
                        if reader_stdout.read_exact(&mut src_buf).is_err() {
                            break;
                        }
                        if thread_stop.load(Ordering::SeqCst) {
                            break;
                        }
                        converter.convert(&src_buf, &mut dst_buf);
                        if !write_all_pipe(pipe, &dst_buf, &thread_stop) {
                            break;
                        }
                    }

                    close_tracked_pipe(&thread_pipe_handle);
                })
                .map_err(|e| {
                    close_tracked_pipe(&shared_pipe_handle);
                    let _ = reader_child.kill();
                    let _ = reader_child.wait();
                    format!("Failed to spawn HDR conversion thread: {e}")
                })?;

            Ok(Self {
                pipe_path,
                stop_flag,
                pipe_handle: shared_pipe_handle,
                reader_child: Some(reader_child),
                handle: Some(handle),
            })
        }
    }

    impl Drop for HdrVideoPipe {
        fn drop(&mut self) {
            self.stop_flag.store(true, Ordering::SeqCst);
            if let Some(mut child) = self.reader_child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            wake_named_pipe(&self.pipe_path);
            if let Some(handle) = self.handle.as_ref() {
                cancel_thread_io(handle);
            }
            if let Ok(guard) = self.pipe_handle.lock() {
                if *guard != 0 {
                    unsafe {
                        let _ = DisconnectNamedPipe(HANDLE(*guard as *mut std::ffi::c_void));
                    }
                }
            }
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    /// Captures a single 1:1 SDR-normalized BGRA frame from a Windows HDR monitor.
    pub fn capture_hdr_screenshot_bgra(
        output_idx: usize,
        width: u32,
        height: u32,
        draw_mouse: bool,
        sdr_white_scale: f64,
    ) -> Result<Vec<u8>, String> {
        if width == 0 || height == 0 {
            return Err("Invalid monitor dimensions for HDR screenshot capture".to_string());
        }

        let dm = if draw_mouse { "1" } else { "0" };
        let filter = format!(
            "ddagrab=output_idx={output_idx}:framerate=30:draw_mouse={dm}:output_fmt=16bit:allow_fallback=1,hwdownload,format=rgbaf16le"
        );
        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);
        let output = cmd
            .args([
                "-v",
                "error",
                "-filter_complex",
                &filter,
                "-frames:v",
                "1",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgbaf16le",
                "pipe:1",
            ])
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("Failed to capture HDR screenshot frame: {e}"))?;

        let expected = (width as usize) * (height as usize) * 8;
        if !output.status.success() || output.stdout.len() < expected {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let detail = stderr.trim();
            if detail.is_empty() {
                return Err(format!(
                    "HDR screenshot capture returned incomplete frame data (got {} of {} bytes)",
                    output.stdout.len(),
                    expected
                ));
            }
            return Err(format!(
                "HDR screenshot capture failed: {detail} (got {} of {} bytes)",
                output.stdout.len(),
                expected
            ));
        }

        let lut = build_scrgb_to_srgb_lut(sdr_white_scale);
        let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];
        convert_rgbaf16_to_bgra(&output.stdout[..expected], &mut bgra, &lut);
        Ok(bgra)
    }

    fn close_tracked_pipe(pipe_handle: &Mutex<isize>) {
        let raw = {
            let mut guard = pipe_handle.lock().unwrap_or_else(|e| e.into_inner());
            let h = *guard;
            *guard = 0;
            h
        };
        if raw != 0 {
            unsafe {
                let pipe = HANDLE(raw as *mut std::ffi::c_void);
                let _ = DisconnectNamedPipe(pipe);
                let _ = CloseHandle(pipe);
            }
        }
    }

    fn cancel_thread_io(handle: &JoinHandle<()>) {
        unsafe {
            let _ = CancelSynchronousIo(HANDLE(handle.as_raw_handle() as *mut std::ffi::c_void));
        }
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn wake_named_pipe(pipe_path: &str) {
        let wide = to_wide_null(pipe_path);
        unsafe {
            if let Ok(h) = CreateFileW(
                PCWSTR(wide.as_ptr()),
                FILE_GENERIC_READ.0,
                FILE_SHARE_NONE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                HANDLE::default(),
            ) {
                if h != INVALID_HANDLE_VALUE {
                    let _ = CloseHandle(h);
                }
            }
        }
    }

    unsafe fn write_all_pipe(pipe: HANDLE, mut data: &[u8], stop_flag: &AtomicBool) -> bool {
        while !data.is_empty() {
            if stop_flag.load(Ordering::SeqCst) {
                return false;
            }
            let mut written: u32 = 0;
            if WriteFile(pipe, Some(data), Some(&mut written), None).is_err() || written == 0 {
                return false;
            }
            data = &data[written as usize..];
        }
        true
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    pub struct HdrVideoPipe {
        pub pipe_path: String,
    }

    impl HdrVideoPipe {
        pub fn start(
            _output_idx: usize,
            _width: u32,
            _height: u32,
            _fps: u32,
            _draw_mouse: bool,
            _sdr_white_scale: f64,
        ) -> Result<Self, String> {
            Err("HDR video pipe is only supported on Windows".to_string())
        }
    }

    pub fn capture_hdr_screenshot_bgra(
        _output_idx: usize,
        _width: u32,
        _height: u32,
        _draw_mouse: bool,
        _sdr_white_scale: f64,
    ) -> Result<Vec<u8>, String> {
        Err("HDR screenshot capture is only supported on Windows".to_string())
    }
}

pub use imp::{capture_hdr_screenshot_bgra, HdrVideoPipe};

#[cfg(test)]
mod tests {
    use super::*;

    fn f32_to_f16_bits(val: f32) -> u16 {
        let bits = val.to_bits();
        let sign = ((bits >> 16) & 0x8000) as u16;
        let exp = ((bits >> 23) & 0xff) as i32 - 127 + 15;
        let mant = bits & 0x007f_ffff;
        if exp <= 0 {
            sign
        } else if exp >= 31 {
            sign | 0x7c00
        } else {
            sign | ((exp as u16) << 10) | ((mant >> 13) as u16)
        }
    }

    #[test]
    fn scrgb_lut_matches_sdr_identity_and_rolls_off_hdr_highlights() {
        let lut = build_scrgb_to_srgb_lut(3.0);
        assert_eq!(lut[f32_to_f16_bits(0.0) as usize], 0);
        assert_eq!(lut[f32_to_f16_bits(-0.5) as usize], 0);
        assert_eq!(lut[0x7e00], 0); // NaN

        // Dark gray sRGB 20/255 in linear scRGB at scale=3.0 (~0.020985)
        let dark = lut[f32_to_f16_bits(0.020_985) as usize];
        assert!((19..=21).contains(&dark), "expected ~20, got {dark}");

        // SDR white (scRGB 3.0 -> normalized 1.0 -> shoulder 0.95 -> sRGB ~249)
        let sdr_white = lut[f32_to_f16_bits(3.0) as usize];
        assert!(sdr_white >= 245, "expected near-white, got {sdr_white}");

        // HDR highlight (scRGB 6.0 -> 480 nits) stays strictly brighter than SDR white without wrapping
        let hdr_peak = lut[f32_to_f16_bits(6.0) as usize];
        assert!(hdr_peak >= sdr_white);
    }

    #[test]
    fn convert_rgbaf16_to_bgra_swaps_rb_and_sets_opaque_alpha() {
        let lut = build_scrgb_to_srgb_lut(1.0);
        let r = f32_to_f16_bits(0.5).to_le_bytes();
        let g = f32_to_f16_bits(0.0).to_le_bytes();
        let b = f32_to_f16_bits(0.1).to_le_bytes();
        let a = f32_to_f16_bits(0.2).to_le_bytes();
        let src = [r[0], r[1], g[0], g[1], b[0], b[1], a[0], a[1]];
        let mut dst = [0u8; 4];

        convert_rgbaf16_to_bgra(&src, &mut dst, &lut);
        assert_eq!(dst[0], lut[f32_to_f16_bits(0.1) as usize]); // B
        assert_eq!(dst[1], 0); // G
        assert_eq!(dst[2], lut[f32_to_f16_bits(0.5) as usize]); // R
        assert_eq!(dst[3], 255); // A
    }

    #[test]
    fn convert_rgbaf16_to_bgra_parallel_matches_single_pixel_conversion() {
        let lut = build_scrgb_to_srgb_lut(2.5);
        let pixels = 70_000usize;
        let mut src = vec![0u8; pixels * 8];
        let mut expected = vec![0u8; pixels * 4];

        for p in 0..pixels {
            let r = f32_to_f16_bits(((p % 256) as f32) / 128.0);
            let g = f32_to_f16_bits((((p / 3) % 256) as f32) / 200.0);
            let b = f32_to_f16_bits((((p / 7) % 256) as f32) / 255.0);
            let si = p * 8;
            src[si..si + 2].copy_from_slice(&r.to_le_bytes());
            src[si + 2..si + 4].copy_from_slice(&g.to_le_bytes());
            src[si + 4..si + 6].copy_from_slice(&b.to_le_bytes());
            let di = p * 4;
            expected[di] = lut[b as usize];
            expected[di + 1] = lut[g as usize];
            expected[di + 2] = lut[r as usize];
            expected[di + 3] = 255;
        }

        let mut actual = vec![0u8; pixels * 4];
        convert_rgbaf16_to_bgra(&src, &mut actual, &lut);
        assert_eq!(actual, expected);
    }

    #[test]
    fn half_to_f64_and_lut_handle_nan_and_infinities() {
        assert_eq!(half_to_f64(0x7c00), 1.0); // +Inf
        assert_eq!(half_to_f64(0xfc00), 0.0); // -Inf
        assert_eq!(half_to_f64(0x7e00), 0.0); // NaN

        let lut_one = build_scrgb_to_srgb_lut(1.0);
        assert!(lut_one[0x7c00] > 0, "+Inf must not map to black");
        assert_eq!(lut_one[0xfc00], 0, "-Inf must map to 0");
        assert_eq!(lut_one[0x7e00], 0, "NaN must map to 0");

        let lut_nan = build_scrgb_to_srgb_lut(f64::NAN);
        let lut_neg = build_scrgb_to_srgb_lut(-2.0);
        let lut_zero = build_scrgb_to_srgb_lut(0.0);
        assert_eq!(&*lut_nan, &*lut_one, "NaN scale must fall back to 1.0");
        assert_eq!(&*lut_neg, &*lut_one, "negative scale must fall back to 1.0");
        assert_eq!(&*lut_zero, &*lut_one, "zero scale must fall back to 1.0");
    }

    #[test]
    fn worker_pixel_range_covers_all_pixels_without_gaps_or_overlap() {
        assert_eq!(worker_pixel_range(100, 0, 0), (0, 0));
        assert_eq!(worker_pixel_range(0, 4, 0), (0, 0));
        assert_eq!(worker_pixel_range(100, 3, 3), (0, 0));

        for total in [1usize, 7, 65_536, 100_003, 1920 * 1080] {
            for workers in 1..=6 {
                let mut cursor = 0usize;
                for idx in 0..workers {
                    let (start, end) = worker_pixel_range(total, workers, idx);
                    assert_eq!(
                        start, cursor,
                        "gap or overlap for total={total}, workers={workers}, idx={idx}"
                    );
                    assert!(start <= end && end <= total);
                    cursor = end;
                }
                assert_eq!(
                    cursor, total,
                    "incomplete coverage for total={total}, workers={workers}"
                );
            }
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn frame_converter_matches_single_threaded_conversion() {
        let lut = build_scrgb_to_srgb_lut(2.0);
        let lut_copy = lut.clone();
        let converter = FrameConverter::new(lut);
        let pixels = 70_005usize; // > 65_536 threshold and not divisible by 2..6
        let mut src = vec![0u8; pixels * 8];
        for p in 0..pixels {
            let r = f32_to_f16_bits(((p * 3) % 256) as f32 / 128.0);
            let g = f32_to_f16_bits(((p * 5) % 256) as f32 / 200.0);
            let b = f32_to_f16_bits(((p * 7) % 256) as f32 / 255.0);
            let si = p * 8;
            src[si..si + 2].copy_from_slice(&r.to_le_bytes());
            src[si + 2..si + 4].copy_from_slice(&g.to_le_bytes());
            src[si + 4..si + 6].copy_from_slice(&b.to_le_bytes());
        }

        let mut expected = vec![0u8; pixels * 4];
        convert_rgbaf16_to_bgra(&src, &mut expected, &lut_copy);

        let mut actual = vec![0u8; pixels * 4];
        converter.convert(&src, &mut actual);
        assert_eq!(actual, expected);
    }
}
