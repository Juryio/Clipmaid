//! Native Windows WASAPI audio capture (Loopback + Microphone) streaming raw PCM
//! into a Named Pipe for low-overhead multi-track recording in FFmpeg.

/// Resolves the FFmpeg raw PCM format string (`"f32le"`, `"s16le"`, `"s24le"`, `"s32le"`)
/// from Windows `WAVEFORMATEX` / `WAVEFORMATEXTENSIBLE` fields.
pub fn determine_ffmpeg_pcm_format(
    w_format_tag: u16,
    bits_per_sample: u16,
    subformat_is_float: bool,
    subformat_is_pcm: bool,
) -> Option<&'static str> {
    const WAVE_FORMAT_PCM_TAG: u16 = 0x0001;
    const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 0x0003;
    const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;

    let is_float = match w_format_tag {
        WAVE_FORMAT_IEEE_FLOAT_TAG => true,
        WAVE_FORMAT_PCM_TAG => false,
        WAVE_FORMAT_EXTENSIBLE_TAG => {
            if subformat_is_float {
                true
            } else if subformat_is_pcm {
                false
            } else {
                return None;
            }
        }
        _ => return None,
    };

    if is_float {
        match bits_per_sample {
            32 => Some("f32le"),
            _ => None,
        }
    } else {
        match bits_per_sample {
            16 => Some("s16le"),
            24 => Some("s24le"),
            32 => Some("s32le"),
            _ => None,
        }
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};

    use windows::core::{GUID, PCWSTR};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
        RPC_E_CHANGED_MODE,
    };
    use windows::Win32::Media::Audio::{
        eCapture, eCommunications, eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDevice,
        IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, DEVICE_STATE_ACTIVE, WAVEFORMATEX,
        WAVEFORMATEXTENSIBLE,
    };
    use windows::Win32::Storage::FileSystem::WriteFile;
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_SHARE_NONE, OPEN_EXISTING,
        PIPE_ACCESS_OUTBOUND,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED, STGM_READ,
    };
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    };

    use super::determine_ffmpeg_pcm_format;

    const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;
    const SUBTYPE_PCM: GUID = GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
    const SUBTYPE_IEEE_FLOAT: GUID = GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);

    static PIPE_SEQ: AtomicU64 = AtomicU64::new(1);

    #[derive(Debug, Clone, Copy)]
    enum CaptureKind {
        Loopback { use_communications_role: bool },
        Microphone,
    }

    pub struct WasapiLoopbackPipe {
        pub pipe_path: String,
        pub ffmpeg_format: &'static str,
        pub sample_rate: u32,
        pub channels: u16,
        stop_flag: Arc<AtomicBool>,
        handle: Option<JoinHandle<()>>,
    }

    impl WasapiLoopbackPipe {
        /// Starts a WASAPI loopback capture thread for `device_id` (`"default"` or empty for system default).
        pub fn start(device_id: &str) -> Result<Self, String> {
            Self::start_loopback(device_id, false)
        }

        /// Starts a WASAPI loopback capture thread on a render endpoint (`eConsole` or `eCommunications`).
        pub fn start_loopback(
            device_id: &str,
            use_communications_role: bool,
        ) -> Result<Self, String> {
            Self::start_internal(
                device_id,
                CaptureKind::Loopback {
                    use_communications_role,
                },
                Arc::new(AtomicBool::new(false)),
            )
        }

        /// Starts a WASAPI capture thread on a microphone (`eCapture`) endpoint with live mute control.
        pub fn start_microphone(device_id: &str, muted: Arc<AtomicBool>) -> Result<Self, String> {
            Self::start_internal(device_id, CaptureKind::Microphone, muted)
        }

        fn start_internal(
            device_id: &str,
            kind: CaptureKind,
            muted_flag: Arc<AtomicBool>,
        ) -> Result<Self, String> {
            let seq = PIPE_SEQ.fetch_add(1, Ordering::Relaxed);
            let pipe_path = format!(r"\\.\pipe\clipmaid_wasapi_{}_{}", std::process::id(), seq);

            let stop_flag = Arc::new(AtomicBool::new(false));
            let thread_stop = Arc::clone(&stop_flag);
            let thread_pipe_path = pipe_path.clone();
            let target_device = device_id.trim().to_string();

            let (ready_tx, ready_rx) = mpsc::channel::<Result<(&'static str, u32, u16), String>>();

            let handle = thread::Builder::new()
                .name(format!("clipmaid-wasapi-{seq}"))
                .spawn(move || {
                    run_capture_thread(
                        &target_device,
                        kind,
                        &thread_pipe_path,
                        thread_stop,
                        muted_flag,
                        ready_tx,
                    );
                })
                .map_err(|e| format!("Failed to spawn WASAPI thread: {e}"))?;

            let (ffmpeg_format, sample_rate, channels) = ready_rx
                .recv_timeout(Duration::from_secs(4))
                .map_err(|_| "WASAPI initialization timed out".to_string())??;

            Ok(Self {
                pipe_path,
                ffmpeg_format,
                sample_rate,
                channels,
                stop_flag,
                handle: Some(handle),
            })
        }

        /// Resolves a configured `device_id` (`"default"`, empty, WASAPI endpoint ID, or friendly name)
        /// to its concrete Windows WASAPI endpoint ID for endpoint deduplication.
        pub fn resolve_endpoint_id(
            is_capture: bool,
            use_communications_role: bool,
            device_id: &str,
        ) -> Option<String> {
            let kind = if is_capture {
                CaptureKind::Microphone
            } else {
                CaptureKind::Loopback {
                    use_communications_role,
                }
            };

            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                let should_uninit = hr.is_ok() && hr != RPC_E_CHANGED_MODE;
                if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                    return None;
                }

                let result = (|| {
                    let enumerator: IMMDeviceEnumerator =
                        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
                    let device = select_endpoint(&enumerator, kind, device_id.trim()).ok()?;
                    let pwstr = device.GetId().ok()?;
                    let id = pwstr.to_string().ok();
                    CoTaskMemFree(Some(pwstr.0 as *const c_void));
                    id
                })();

                if should_uninit {
                    CoUninitialize();
                }

                result
            }
        }
    }

    impl Drop for WasapiLoopbackPipe {
        fn drop(&mut self) {
            self.stop_flag.store(true, Ordering::SeqCst);
            // Unblock ConnectNamedPipe if FFmpeg never connected.
            wake_named_pipe(&self.pipe_path);
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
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

    unsafe fn select_endpoint(
        enumerator: &IMMDeviceEnumerator,
        kind: CaptureKind,
        device_id: &str,
    ) -> Result<IMMDevice, String> {
        let (data_flow, role) = match kind {
            CaptureKind::Loopback {
                use_communications_role,
            } => (
                eRender,
                if use_communications_role {
                    eCommunications
                } else {
                    eConsole
                },
            ),
            CaptureKind::Microphone => (eCapture, eConsole),
        };

        if !device_id.is_empty() && !device_id.eq_ignore_ascii_case("default") {
            let wide = to_wide_null(device_id);
            if let Ok(dev) = enumerator.GetDevice(PCWSTR(wide.as_ptr())) {
                return Ok(dev);
            }

            // Fallback: match legacy friendly names stored in settings.json against active endpoints.
            if let Ok(collection) = enumerator.EnumAudioEndpoints(data_flow, DEVICE_STATE_ACTIVE) {
                let count = collection.GetCount().unwrap_or(0);
                for i in 0..count {
                    let Ok(dev) = collection.Item(i) else {
                        continue;
                    };
                    let friendly = dev
                        .OpenPropertyStore(STGM_READ)
                        .ok()
                        .and_then(|store| store.GetValue(&PKEY_Device_FriendlyName).ok())
                        .map(|prop| prop.to_string())
                        .unwrap_or_default();
                    if !friendly.is_empty() && friendly.eq_ignore_ascii_case(device_id) {
                        return Ok(dev);
                    }
                }
            }
        }

        enumerator
            .GetDefaultAudioEndpoint(data_flow, role)
            .map_err(|e| format!("Failed to get default WASAPI endpoint: {e}"))
    }

    unsafe fn probe_mix_ffmpeg_format(
        mix_format_ptr: *const WAVEFORMATEX,
    ) -> Result<(&'static str, u32, u16, usize), String> {
        let fmt = std::ptr::read_unaligned(mix_format_ptr);
        let sample_rate = fmt.nSamplesPerSec.max(8_000);
        let channels = fmt.nChannels.max(1);
        let bits_per_sample = fmt.wBitsPerSample;
        let block_align = (fmt.nBlockAlign as usize).max(1);
        let format_tag = fmt.wFormatTag;

        let (subformat_is_float, subformat_is_pcm) = if format_tag == WAVE_FORMAT_EXTENSIBLE_TAG {
            let ext = std::ptr::read_unaligned(mix_format_ptr as *const WAVEFORMATEXTENSIBLE);
            let sub = ext.SubFormat;
            (sub == SUBTYPE_IEEE_FLOAT, sub == SUBTYPE_PCM)
        } else {
            (false, false)
        };

        let ffmpeg_format = determine_ffmpeg_pcm_format(
            format_tag,
            bits_per_sample,
            subformat_is_float,
            subformat_is_pcm,
        )
        .ok_or_else(|| {
            format!(
                "Unsupported WASAPI mix format (tag=0x{format_tag:04x}, bits={bits_per_sample})"
            )
        })?;

        Ok((ffmpeg_format, sample_rate, channels, block_align))
    }

    fn run_capture_thread(
        device_id: &str,
        kind: CaptureKind,
        pipe_path: &str,
        stop_flag: Arc<AtomicBool>,
        muted_flag: Arc<AtomicBool>,
        ready_tx: mpsc::Sender<Result<(&'static str, u32, u16), String>>,
    ) {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            let should_uninit = hr.is_ok() && hr != RPC_E_CHANGED_MODE;
            if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                let _ = ready_tx.send(Err(format!("COM initialization failed: {hr:?}")));
                return;
            }

            let result = run_capture_inner(
                device_id,
                kind,
                pipe_path,
                &stop_flag,
                &muted_flag,
                &ready_tx,
            );
            if let Err(err) = result {
                let _ = ready_tx.send(Err(err));
            }

            if should_uninit {
                CoUninitialize();
            }
        }
    }

    unsafe fn run_capture_inner(
        device_id: &str,
        kind: CaptureKind,
        pipe_path: &str,
        stop_flag: &AtomicBool,
        muted_flag: &AtomicBool,
        ready_tx: &mpsc::Sender<Result<(&'static str, u32, u16), String>>,
    ) -> Result<(), String> {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("Failed to create MMDeviceEnumerator: {e}"))?;

        let device = select_endpoint(&enumerator, kind, device_id)?;
        let audio_client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to activate IAudioClient: {e}"))?;

        let mix_format_ptr = audio_client
            .GetMixFormat()
            .map_err(|e| format!("Failed to query WASAPI mix format: {e}"))?;
        if mix_format_ptr.is_null() {
            return Err("WASAPI GetMixFormat returned null".to_string());
        }

        let format_probe = probe_mix_ffmpeg_format(mix_format_ptr);
        let (ffmpeg_format, sample_rate, channels, block_align) = match format_probe {
            Ok(parsed) => parsed,
            Err(err) => {
                CoTaskMemFree(Some(mix_format_ptr as *const c_void));
                return Err(err);
            }
        };

        let stream_flags = match kind {
            CaptureKind::Loopback { .. } => AUDCLNT_STREAMFLAGS_LOOPBACK,
            CaptureKind::Microphone => 0,
        };

        // 100ms buffer duration in 100-nanosecond units
        let hns_buffer_duration: i64 = 1_000_000;
        let init_res = audio_client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            stream_flags,
            hns_buffer_duration,
            0,
            mix_format_ptr,
            None,
        );

        CoTaskMemFree(Some(mix_format_ptr as *const c_void));
        init_res.map_err(|e| format!("WASAPI Initialize failed: {e}"))?;

        let capture_client: IAudioCaptureClient = audio_client
            .GetService()
            .map_err(|e| format!("Failed to acquire IAudioCaptureClient: {e}"))?;

        let wide_pipe = to_wide_null(pipe_path);
        let pipe_handle = CreateNamedPipeW(
            PCWSTR(wide_pipe.as_ptr()),
            PIPE_ACCESS_OUTBOUND,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
            1,
            262_144,
            0,
            0,
            None,
        );
        if pipe_handle == INVALID_HANDLE_VALUE {
            return Err("Failed to create WASAPI named pipe".to_string());
        }

        // Notify caller that pipe is ready and listening.
        let _ = ready_tx.send(Ok((ffmpeg_format, sample_rate, channels)));

        if stop_flag.load(Ordering::Relaxed) {
            let _ = CloseHandle(pipe_handle);
            return Ok(());
        }

        let connected =
            ConnectNamedPipe(pipe_handle, None).is_ok() || GetLastError() == ERROR_PIPE_CONNECTED;
        if !connected || stop_flag.load(Ordering::Relaxed) {
            let _ = DisconnectNamedPipe(pipe_handle);
            let _ = CloseHandle(pipe_handle);
            return Ok(());
        }

        if audio_client.Start().is_err() {
            let _ = DisconnectNamedPipe(pipe_handle);
            let _ = CloseHandle(pipe_handle);
            return Ok(());
        }

        let mut silence_buf: Vec<u8> = Vec::new();
        let stream_start = Instant::now();
        let mut total_frames_written: u64 = 0;
        let mut last_real_packet = Instant::now();

        'capture: while !stop_flag.load(Ordering::Relaxed) {
            let mut packet_len = capture_client.GetNextPacketSize().unwrap_or(0);
            let mut got_packet = false;

            while packet_len > 0 && !stop_flag.load(Ordering::Relaxed) {
                let mut data_ptr: *mut u8 = std::ptr::null_mut();
                let mut num_frames: u32 = 0;
                let mut flags: u32 = 0;

                if capture_client
                    .GetBuffer(&mut data_ptr, &mut num_frames, &mut flags, None, None)
                    .is_err()
                {
                    break;
                }

                got_packet = true;
                let byte_len = (num_frames as usize) * block_align;
                let is_silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0
                    || data_ptr.is_null()
                    || muted_flag.load(Ordering::Relaxed);

                let write_ok = if byte_len == 0 {
                    true
                } else if is_silent {
                    if silence_buf.len() < byte_len {
                        silence_buf.resize(byte_len, 0);
                    }
                    write_all_pipe(pipe_handle, &silence_buf[..byte_len])
                } else {
                    let slice = std::slice::from_raw_parts(data_ptr, byte_len);
                    write_all_pipe(pipe_handle, slice)
                };

                let _ = capture_client.ReleaseBuffer(num_frames);

                if !write_ok {
                    break 'capture;
                }

                total_frames_written = total_frames_written.saturating_add(u64::from(num_frames));
                last_real_packet = Instant::now();
                packet_len = capture_client.GetNextPacketSize().unwrap_or(0);
            }

            // Clock-locked fallback only if WASAPI genuinely stalled (> 50ms with zero packets),
            // preventing fake silence insertion between normal 10ms WASAPI frames.
            if !got_packet && last_real_packet.elapsed() >= Duration::from_millis(50) {
                let expected =
                    (stream_start.elapsed().as_secs_f64() * f64::from(sample_rate)).floor() as u64;
                let max_chunk = u64::from(sample_rate) / 10;
                let deficit = expected.saturating_sub(total_frames_written).min(max_chunk);
                if deficit > 0 {
                    let byte_len = (deficit as usize) * block_align;
                    if silence_buf.len() < byte_len {
                        silence_buf.resize(byte_len, 0);
                    }
                    if !write_all_pipe(pipe_handle, &silence_buf[..byte_len]) {
                        break 'capture;
                    }
                    total_frames_written = total_frames_written.saturating_add(deficit);
                }
            }

            thread::sleep(Duration::from_millis(4));
        }

        let _ = audio_client.Stop();
        let _ = DisconnectNamedPipe(pipe_handle);
        let _ = CloseHandle(pipe_handle);
        Ok(())
    }

    unsafe fn write_all_pipe(pipe: HANDLE, mut data: &[u8]) -> bool {
        while !data.is_empty() {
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
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;

    pub struct WasapiLoopbackPipe {
        pub pipe_path: String,
        pub ffmpeg_format: &'static str,
        pub sample_rate: u32,
        pub channels: u16,
    }

    impl WasapiLoopbackPipe {
        pub fn start(_device_id: &str) -> Result<Self, String> {
            Err("WASAPI loopback is only supported on Windows".to_string())
        }

        pub fn start_loopback(
            _device_id: &str,
            _use_communications_role: bool,
        ) -> Result<Self, String> {
            Err("WASAPI loopback is only supported on Windows".to_string())
        }

        pub fn start_microphone(_device_id: &str, _muted: Arc<AtomicBool>) -> Result<Self, String> {
            Err("WASAPI microphone capture is only supported on Windows".to_string())
        }

        pub fn resolve_endpoint_id(
            _is_capture: bool,
            _use_communications_role: bool,
            _device_id: &str,
        ) -> Option<String> {
            None
        }
    }
}

pub use imp::WasapiLoopbackPipe;

#[cfg(test)]
mod tests {
    use super::determine_ffmpeg_pcm_format;

    #[test]
    fn maps_waveformat_to_ffmpeg_pcm_demuxer() {
        assert_eq!(
            determine_ffmpeg_pcm_format(0x0003, 32, false, false),
            Some("f32le")
        );
        assert_eq!(
            determine_ffmpeg_pcm_format(0x0001, 16, false, false),
            Some("s16le")
        );
        assert_eq!(
            determine_ffmpeg_pcm_format(0x0001, 24, false, false),
            Some("s24le")
        );
        assert_eq!(
            determine_ffmpeg_pcm_format(0x0001, 32, false, false),
            Some("s32le")
        );
        assert_eq!(
            determine_ffmpeg_pcm_format(0xFFFE, 32, true, false),
            Some("f32le")
        );
        assert_eq!(
            determine_ffmpeg_pcm_format(0xFFFE, 24, false, true),
            Some("s24le")
        );
        assert_eq!(determine_ffmpeg_pcm_format(0xFFFE, 32, false, false), None);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn drop_unblocks_unconnected_pipe_promptly() {
        use super::WasapiLoopbackPipe;
        use std::sync::mpsc;
        use std::thread;
        use std::time::Duration;

        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            if let Ok(pipe) = WasapiLoopbackPipe::start("default") {
                drop(pipe);
            }
            let _ = tx.send(());
        });
        assert!(
            rx.recv_timeout(Duration::from_secs(3)).is_ok(),
            "WasapiLoopbackPipe::drop deadlocked waiting for unconnected pipe"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "requires live Windows WASAPI render endpoint and FFmpeg"]
    fn live_wasapi_loopback_pipes_valid_aac_into_mp4() {
        use super::WasapiLoopbackPipe;
        use crate::ffmpeg;
        use std::fs;
        use std::process::{Command, Stdio};

        assert!(ffmpeg::is_available(), "ffmpeg must be available");
        let pipe = WasapiLoopbackPipe::start_loopback("default", false)
            .expect("WASAPI default render loopback should start");

        let out_path = std::env::temp_dir().join(format!(
            "clipmaid_live_audio_verify_{}.mp4",
            std::process::id()
        ));
        let _ = fs::remove_file(&out_path);

        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);
        let output = cmd
            .args([
                "-v",
                "error",
                "-y",
                "-f",
                pipe.ffmpeg_format,
                "-ar",
                &pipe.sample_rate.to_string(),
                "-ac",
                &pipe.channels.to_string(),
                "-i",
                &pipe.pipe_path,
                "-t",
                "0.6",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-ar",
                "48000",
                "-ac",
                "2",
            ])
            .arg(&out_path)
            .stdin(Stdio::null())
            .output()
            .expect("ffmpeg should execute");

        drop(pipe);
        assert!(
            output.status.success(),
            "ffmpeg failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );

        let probe = ffmpeg::probe_video(&out_path).expect("ffprobe should inspect temp mp4");
        let _ = fs::remove_file(&out_path);
        assert_eq!(probe.audio_tracks, 1, "expected 1 AAC audio track in MP4");
    }
}
