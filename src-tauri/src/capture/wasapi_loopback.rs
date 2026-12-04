//! Native Windows WASAPI Loopback audio capture streaming PCM into a Named Pipe
//! for low-overhead multi-track recording in FFmpeg.

#[cfg(target_os = "windows")]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};

    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
        RPC_E_CHANGED_MODE,
    };
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX,
    };
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_SHARE_NONE,
        OPEN_EXISTING, PIPE_ACCESS_OUTBOUND,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    };

    static PIPE_SEQ: AtomicU64 = AtomicU64::new(1);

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
        /// Returns once the audio endpoint format is probed and the named pipe is listening.
        pub fn start(device_id: &str) -> Result<Self, String> {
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
                    run_loopback_thread(&target_device, &thread_pipe_path, thread_stop, ready_tx);
                })
                .map_err(|e| format!("Failed to spawn WASAPI loopback thread: {e}"))?;

            let (ffmpeg_format, sample_rate, channels) = ready_rx
                .recv_timeout(Duration::from_secs(4))
                .map_err(|_| "WASAPI loopback initialization timed out".to_string())??;

            Ok(Self {
                pipe_path,
                ffmpeg_format,
                sample_rate,
                channels,
                stop_flag,
                handle: Some(handle),
            })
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

    fn select_render_device(
        enumerator: &IMMDeviceEnumerator,
        device_id: &str,
    ) -> Result<IMMDevice, String> {
        unsafe {
            if !device_id.is_empty() && !device_id.eq_ignore_ascii_case("default") {
                let wide = to_wide_null(device_id);
                if let Ok(dev) = enumerator.GetDevice(PCWSTR(wide.as_ptr())) {
                    return Ok(dev);
                }
            }
            enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| format!("Failed to get default WASAPI render endpoint: {e}"))
        }
    }

    fn run_loopback_thread(
        device_id: &str,
        pipe_path: &str,
        stop_flag: Arc<AtomicBool>,
        ready_tx: mpsc::Sender<Result<(&'static str, u32, u16), String>>,
    ) {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            let should_uninit = hr.is_ok() && hr != RPC_E_CHANGED_MODE;
            if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                let _ = ready_tx.send(Err(format!("COM initialization failed: {hr:?}")));
                return;
            }

            let result = run_loopback_inner(device_id, pipe_path, &stop_flag, &ready_tx);
            if let Err(err) = result {
                let _ = ready_tx.send(Err(err));
            }

            if should_uninit {
                CoUninitialize();
            }
        }
    }

    unsafe fn run_loopback_inner(
        device_id: &str,
        pipe_path: &str,
        stop_flag: &AtomicBool,
        ready_tx: &mpsc::Sender<Result<(&'static str, u32, u16), String>>,
    ) -> Result<(), String> {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("Failed to create MMDeviceEnumerator: {e}"))?;

        let device = select_render_device(&enumerator, device_id)?;
        let audio_client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to activate IAudioClient: {e}"))?;

        let mix_format_ptr = audio_client
            .GetMixFormat()
            .map_err(|e| format!("Failed to query WASAPI mix format: {e}"))?;
        if mix_format_ptr.is_null() {
            return Err("WASAPI GetMixFormat returned null".to_string());
        }

        let fmt: WAVEFORMATEX = *mix_format_ptr;
        let sample_rate = fmt.nSamplesPerSec.max(8_000);
        let channels = fmt.nChannels.max(1);
        let bits_per_sample = fmt.wBitsPerSample;
        let block_align = (fmt.nBlockAlign as usize).max(1);

        let ffmpeg_format: &'static str = match bits_per_sample {
            16 => "s16le",
            32 => "f32le",
            other => {
                CoTaskMemFree(Some(mix_format_ptr as *const c_void));
                return Err(format!("Unsupported WASAPI sample bit depth: {other}"));
            }
        };

        // 100ms buffer duration in 100-nanosecond units
        let hns_buffer_duration: i64 = 1_000_000;
        let init_res = audio_client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            hns_buffer_duration,
            0,
            mix_format_ptr,
            None,
        );
        CoTaskMemFree(Some(mix_format_ptr as *const c_void));
        init_res.map_err(|e| format!("WASAPI loopback Initialize failed: {e}"))?;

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
        let mut last_idle_tick = Instant::now();

        'capture: while !stop_flag.load(Ordering::Relaxed) {
            let mut packet_len = capture_client.GetNextPacketSize().unwrap_or(0);

            if packet_len == 0 {
                // Render endpoint is currently idle; emit wall-clock silence so FFmpeg stays in sync.
                thread::sleep(Duration::from_millis(10));
                let elapsed = last_idle_tick.elapsed();
                last_idle_tick = Instant::now();
                let silence_frames = ((f64::from(sample_rate) * elapsed.as_secs_f64()).round()
                    as usize)
                    .clamp(1, (sample_rate as usize) / 4);
                let byte_len = silence_frames * block_align;
                if silence_buf.len() < byte_len {
                    silence_buf.resize(byte_len, 0);
                }
                if !write_all_pipe(pipe_handle, &silence_buf[..byte_len]) {
                    break 'capture;
                }
                continue;
            }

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

                let byte_len = (num_frames as usize) * block_align;
                let is_silent =
                    (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0 || data_ptr.is_null();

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

                packet_len = capture_client.GetNextPacketSize().unwrap_or(0);
            }

            last_idle_tick = Instant::now();
            thread::sleep(Duration::from_millis(5));
        }

        let _ = audio_client.Stop();
        let _ = DisconnectNamedPipe(pipe_handle);
        let _ = CloseHandle(pipe_handle);
        let _ = PWSTR::null();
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
    }
}

pub use imp::WasapiLoopbackPipe;

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    use super::WasapiLoopbackPipe;

    #[test]
    fn drop_unblocks_unconnected_pipe_promptly() {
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
}
