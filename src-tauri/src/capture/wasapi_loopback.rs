//! Native Windows WASAPI audio capture (Loopback, Per-App Process Loopback & Microphone)
//! streaming raw PCM into Named Pipes for low-overhead multi-track recording in FFmpeg.

use serde::Serialize;

#[derive(Debug, Clone, Serialize, Default)]
pub struct AudioAppSession {
    pub pid: u32,
    pub process_name: String,
    pub display_name: String,
    pub is_active: bool,
}

/// Negotiated raw PCM sample format emitted into the WASAPI named pipe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioPcmFormat {
    F32Le,
    S16Le,
    S24Le,
    S32Le,
}

impl AudioPcmFormat {
    pub const fn as_ffmpeg_str(self) -> &'static str {
        match self {
            Self::F32Le => "f32le",
            Self::S16Le => "s16le",
            Self::S24Le => "s24le",
            Self::S32Le => "s32le",
        }
    }
}

/// Resolves the negotiated [`AudioPcmFormat`] from Windows `WAVEFORMATEX` /
/// `WAVEFORMATEXTENSIBLE` fields.
pub fn determine_audio_pcm_format(
    w_format_tag: u16,
    bits_per_sample: u16,
    subformat_is_float: bool,
    subformat_is_pcm: bool,
) -> Option<AudioPcmFormat> {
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
            32 => Some(AudioPcmFormat::F32Le),
            _ => None,
        }
    } else {
        match bits_per_sample {
            16 => Some(AudioPcmFormat::S16Le),
            24 => Some(AudioPcmFormat::S24Le),
            32 => Some(AudioPcmFormat::S32Le),
            _ => None,
        }
    }
}

/// Resolves the FFmpeg raw PCM format string (`"f32le"`, `"s16le"`, `"s24le"`, `"s32le"`)
/// from Windows `WAVEFORMATEX` / `WAVEFORMATEXTENSIBLE` fields.
pub fn determine_ffmpeg_pcm_format(
    w_format_tag: u16,
    bits_per_sample: u16,
    subformat_is_float: bool,
    subformat_is_pcm: bool,
) -> Option<&'static str> {
    determine_audio_pcm_format(
        w_format_tag,
        bits_per_sample,
        subformat_is_float,
        subformat_is_pcm,
    )
    .map(AudioPcmFormat::as_ffmpeg_str)
}

/// Computes the peak amplitude in `0..=1000` from a raw little-endian PCM buffer.
pub(crate) fn compute_pcm_peak_scaled(slice: &[u8], format: AudioPcmFormat) -> u32 {
    let mut peak: f64 = 0.0;
    match format {
        AudioPcmFormat::F32Le => {
            for chunk in slice.chunks_exact(4).step_by(4) {
                let sample = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                if sample.is_finite() {
                    let abs = f64::from(sample).abs();
                    if abs > peak {
                        peak = abs;
                    }
                }
            }
        }
        AudioPcmFormat::S16Le => {
            for chunk in slice.chunks_exact(2).step_by(4) {
                let sample = (i16::from_le_bytes([chunk[0], chunk[1]]) as f64).abs() / 32_768.0;
                if sample > peak {
                    peak = sample;
                }
            }
        }
        AudioPcmFormat::S24Le => {
            for chunk in slice.chunks_exact(3).step_by(4) {
                let raw = i32::from_le_bytes([chunk[0], chunk[1], chunk[2], 0]);
                let signed = (raw << 8) >> 8;
                let sample = (signed as f64).abs() / 8_388_608.0;
                if sample > peak {
                    peak = sample;
                }
            }
        }
        AudioPcmFormat::S32Le => {
            for chunk in slice.chunks_exact(4).step_by(4) {
                let signed = i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                let sample = (signed as f64).abs() / 2_147_483_648.0;
                if sample > peak {
                    peak = sample;
                }
            }
        }
    }
    (peak.clamp(0.0, 1.0) * 1000.0) as u32
}

#[cfg(target_os = "windows")]
mod imp {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

    /// Live audio peak amplitude scaled `0..=1000` (max across active WASAPI capture threads
    /// since the previous read via [`current_live_audio_peak`]).
    static LIVE_AUDIO_PEAK: AtomicU32 = AtomicU32::new(0);

    /// Returns and resets the peak audio amplitude observed across active capture threads
    /// since the last poll, scaled to `0..=1000`.
    pub fn current_live_audio_peak() -> u32 {
        LIVE_AUDIO_PEAK.swap(0, Ordering::Relaxed)
    }

    fn update_live_audio_peak(slice: &[u8], format: AudioPcmFormat) {
        let scaled = compute_pcm_peak_scaled(slice, format);
        if scaled > 0 {
            LIVE_AUDIO_PEAK.fetch_max(scaled, Ordering::Relaxed);
        }
    }
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};

    use windows::core::{implement, Interface, GUID, PCWSTR, PROPVARIANT, PWSTR};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
        RPC_E_CHANGED_MODE, S_OK,
    };
    use windows::Win32::Media::Audio::{
        eCapture, eCommunications, eConsole, eRender, ActivateAudioInterfaceAsync,
        AudioSessionStateActive, AudioSessionStateExpired, IActivateAudioInterfaceAsyncOperation,
        IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
        IAudioCaptureClient, IAudioClient, IAudioSessionControl2, IAudioSessionManager2,
        IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
        AUDCLNT_E_DEVICE_INVALIDATED, AUDCLNT_E_SERVICE_NOT_RUNNING, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK, AUDIOCLIENT_ACTIVATION_PARAMS,
        AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, DEVICE_STATE_ACTIVE,
        PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
        PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
    };
    use windows::Win32::Storage::FileSystem::WriteFile;
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_SHARE_NONE, OPEN_EXISTING,
        PIPE_ACCESS_OUTBOUND,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, BLOB, CLSCTX_ALL,
        COINIT_MULTITHREADED, STGM_READ,
    };
    use windows::Win32::System::IO::CancelSynchronousIo;
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::System::Variant::VT_BLOB;

    use super::{
        compute_pcm_peak_scaled, determine_audio_pcm_format, AudioAppSession, AudioPcmFormat,
    };

    const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;
    const SUBTYPE_PCM: GUID = GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
    const SUBTYPE_IEEE_FLOAT: GUID = GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);

    static PIPE_SEQ: AtomicU64 = AtomicU64::new(1);

    #[derive(Debug, Clone, Copy)]
    enum CaptureKind {
        Loopback { use_communications_role: bool },
        ProcessLoopback { pid: u32, exclude: bool },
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

        /// Starts a Windows 10/11 Process Loopback capture thread isolating a single app's audio (by PID).
        pub fn start_process_loopback(pid: u32) -> Result<Self, String> {
            Self::start_internal(
                "",
                CaptureKind::ProcessLoopback {
                    pid,
                    exclude: false,
                },
                Arc::new(AtomicBool::new(false)),
            )
        }

        /// Starts a Windows 10/11 Process Loopback capture thread capturing all system audio
        /// EXCEPT the given process tree (by PID) so tracked apps are not recorded twice.
        pub fn start_process_loopback_exclude(pid: u32) -> Result<Self, String> {
            Self::start_internal(
                "",
                CaptureKind::ProcessLoopback { pid, exclude: true },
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

            let (ffmpeg_format, sample_rate, channels) =
                match ready_rx.recv_timeout(Duration::from_secs(4)) {
                    Ok(Ok(info)) => info,
                    Ok(Err(err)) => {
                        stop_and_join_capture_thread(
                            &stop_flag,
                            &pipe_path,
                            handle,
                            Duration::from_millis(500),
                        );
                        return Err(err);
                    }
                    Err(_) => {
                        stop_and_join_capture_thread(
                            &stop_flag,
                            &pipe_path,
                            handle,
                            Duration::from_secs(2),
                        );
                        return Err("WASAPI initialization timed out".to_string());
                    }
                };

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
            if let Some(handle) = self.handle.take() {
                stop_and_join_capture_thread(
                    &self.stop_flag,
                    &self.pipe_path,
                    handle,
                    Duration::from_secs(2),
                );
            } else {
                self.stop_flag.store(true, Ordering::SeqCst);
                wake_named_pipe(&self.pipe_path);
            }
        }
    }

    fn cancel_thread_io(handle: &JoinHandle<()>) {
        let raw = handle.as_raw_handle();
        if !raw.is_null() {
            unsafe {
                let _ = CancelSynchronousIo(HANDLE(raw));
            }
        }
    }

    fn stop_and_join_capture_thread(
        stop_flag: &AtomicBool,
        pipe_path: &str,
        handle: JoinHandle<()>,
        timeout: Duration,
    ) {
        stop_flag.store(true, Ordering::SeqCst);
        // Unblock ConnectNamedPipe if FFmpeg never connected.
        wake_named_pipe(pipe_path);
        // Cancel blocking synchronous WriteFile / ConnectNamedPipe on PIPE_WAIT handles.
        cancel_thread_io(&handle);

        let deadline = Instant::now() + timeout;
        while !handle.is_finished() {
            if Instant::now() >= deadline {
                eprintln!(
                    "[wasapi] Timed out waiting for capture thread to exit for pipe {pipe_path}"
                );
                return;
            }
            // Retry cancellation in case the thread entered a blocking syscall
            // right after our previous attempt.
            cancel_thread_io(&handle);
            wake_named_pipe(pipe_path);
            thread::sleep(Duration::from_millis(10));
        }

        let _ = handle.join();
    }

    fn is_device_lost_error(err: &windows::core::Error) -> bool {
        let code = err.code();
        code == AUDCLNT_E_DEVICE_INVALIDATED || code == AUDCLNT_E_SERVICE_NOT_RUNNING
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
            CaptureKind::ProcessLoopback { .. } => (eRender, eConsole),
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
    ) -> Result<(AudioPcmFormat, u32, u16, usize), String> {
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

        let pcm_format = determine_audio_pcm_format(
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

        Ok((pcm_format, sample_rate, channels, block_align))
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

    #[implement(IActivateAudioInterfaceCompletionHandler)]
    struct ActivationHandler {
        tx: std::sync::Mutex<Option<mpsc::Sender<Result<IAudioClient, String>>>>,
    }

    impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationHandler_Impl {
        fn ActivateCompleted(
            &self,
            operation: Option<&IActivateAudioInterfaceAsyncOperation>,
        ) -> windows::core::Result<()> {
            let result = (|| -> Result<IAudioClient, String> {
                let op = operation.ok_or_else(|| "Missing activation operation".to_string())?;
                let mut hr = windows::core::HRESULT(0);
                let mut iface = None;
                unsafe {
                    op.GetActivateResult(&mut hr, &mut iface)
                        .map_err(|e| format!("GetActivateResult failed: {e}"))?;
                }
                hr.ok()
                    .map_err(|e| format!("Process loopback activation HRESULT failed: {e}"))?;
                let unknown =
                    iface.ok_or_else(|| "Activated audio interface was null".to_string())?;
                unknown
                    .cast::<IAudioClient>()
                    .map_err(|e| format!("Failed to cast to IAudioClient: {e}"))
            })();

            if let Ok(mut guard) = self.tx.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(result);
                }
            }
            Ok(())
        }
    }

    unsafe fn activate_process_loopback_client(
        pid: u32,
        exclude: bool,
    ) -> Result<IAudioClient, String> {
        let mode = if exclude {
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
        } else {
            PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
        };
        let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
            ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                    TargetProcessId: pid,
                    ProcessLoopbackMode: mode,
                },
            },
        };

        #[repr(C)]
        struct RawPropVariantBlob {
            vt: u16,
            reserved1: u16,
            reserved2: u16,
            reserved3: u16,
            blob: BLOB,
        }

        let raw_pv = RawPropVariantBlob {
            vt: VT_BLOB.0,
            reserved1: 0,
            reserved2: 0,
            reserved3: 0,
            blob: BLOB {
                cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                pBlobData: (&mut params as *mut AUDIOCLIENT_ACTIVATION_PARAMS) as *mut u8,
            },
        };
        let prop_variant_ptr = (&raw_pv as *const RawPropVariantBlob) as *const PROPVARIANT;

        let (tx, rx) = mpsc::channel();
        let handler: IActivateAudioInterfaceCompletionHandler = ActivationHandler {
            tx: std::sync::Mutex::new(Some(tx)),
        }
        .into();

        let _op = ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(prop_variant_ptr),
            &handler,
        )
        .map_err(|e| format!("ActivateAudioInterfaceAsync failed: {e}"))?;

        let client = rx
            .recv_timeout(Duration::from_secs(3))
            .map_err(|_| "Process loopback activation timed out".to_string())??;

        Ok(client)
    }

    fn process_name_for_pid(pid: u32) -> Option<String> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 512];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut size,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok {
                return None;
            }
            let full = String::from_utf16_lossy(&buf[..size as usize]);
            Path::new(&full)
                .file_stem()
                .and_then(|s| s.to_str())
                .map(|s| s.to_string())
        }
    }

    fn is_ignored_background_process(process_name: &str) -> bool {
        let lower = process_name.to_ascii_lowercase();
        const IGNORED: &[&str] = &[
            "ledkeeper",
            "ledkeeper2",
            "msi.centralserver",
            "msicenter",
            "msi_companion",
            "lightingservice",
            "asusframework",
            "armourycrate",
            "armourycrate.usersessionhelper",
            "icue",
            "corsair.service",
            "lghub_agent",
            "lghub_updater",
            "razercentral",
            "rzsynapse",
            "nzxt_cam",
            "openrgb",
            "signalrgb",
            "audiodg",
            "svchost",
            "explorer",
            "searchhost",
            "searchapp",
            "shellexperiencehost",
            "startmenuexperiencehost",
            "runtimebroker",
            "textinputhost",
            "dwm",
            "conhost",
            "dllhost",
            "taskhostw",
            "msedgewebview2",
            "webview2",
            "nvcontainer",
            "widgets",
            "widgetservice",
            "phoneexperiencehost",
            "lockapp",
            "applicationframehost",
            "systemsettings",
            "cortana",
            "sihost",
            "ctfmon",
            "backgroundtaskhost",
            "clipmaid",
            "ffmpeg",
            "ffprobe",
        ];
        IGNORED
            .iter()
            .any(|pattern| lower == *pattern || lower.starts_with(pattern))
    }

    fn prettify_app_name(process_name: &str) -> String {
        let lower = process_name.to_ascii_lowercase();
        match lower.as_str() {
            "spotify" => "Spotify".to_string(),
            "discord" | "discordptb" | "discordcanary" => "Discord".to_string(),
            "medal" | "medalencoder" => "Medal.tv".to_string(),
            "chrome" => "Google Chrome".to_string(),
            "msedge" => "Microsoft Edge".to_string(),
            "firefox" => "Firefox".to_string(),
            "opera" | "opera_gx" => "Opera GX".to_string(),
            "brave" => "Brave Browser".to_string(),
            "vivaldi" => "Vivaldi".to_string(),
            "teamspeak" | "ts3client_win64" => "TeamSpeak".to_string(),
            "obs64" => "OBS Studio".to_string(),
            "vlc" => "VLC Media Player".to_string(),
            "steam" | "steamwebhelper" => "Steam".to_string(),
            "cs2" => "Counter-Strike 2".to_string(),
            "valorant-win64-shipping" => "VALORANT".to_string(),
            "fortniteclient-win64-shipping" => "Fortnite".to_string(),
            "r5apex" => "Apex Legends".to_string(),
            "rocketleague" => "Rocket League".to_string(),
            "robloxplayerbeta" => "Roblox".to_string(),
            "javaw" => "Minecraft (Java)".to_string(),
            _ => {
                let mut chars = process_name.chars();
                match chars.next() {
                    Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                    None => process_name.to_string(),
                }
            }
        }
    }

    fn process_name_from_session_id(ctrl2: &IAudioSessionControl2) -> Option<String> {
        unsafe {
            let pwstr = ctrl2.GetSessionIdentifier().ok()?;
            let text = pwstr.to_string().ok();
            CoTaskMemFree(Some(pwstr.0 as *const _));
            let text = text?;
            // Session identifier format typically contains "...|<full_path_to_exe>%b{guid}"
            let exe_idx = text.to_ascii_lowercase().find(".exe")?;
            let prefix = &text[..exe_idx];
            let last_sep = prefix.rfind(['\\', '/', '|']).map(|i| i + 1).unwrap_or(0);
            let stem = &prefix[last_sep..];
            if stem.is_empty() {
                None
            } else {
                Some(stem.to_string())
            }
        }
    }

    /// Enumerates all currently active Windows audio sessions across all active render endpoints.
    pub fn list_audio_sessions() -> Vec<AudioAppSession> {
        let mut by_key: HashMap<String, AudioAppSession> = HashMap::new();
        let self_pid = std::process::id();

        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            let should_uninit = hr.is_ok() && hr != RPC_E_CHANGED_MODE;
            if hr.is_ok() || hr == RPC_E_CHANGED_MODE {
                if let Ok(enumerator) = CoCreateInstance::<_, IMMDeviceEnumerator>(
                    &MMDeviceEnumerator,
                    None,
                    CLSCTX_ALL,
                ) {
                    if let Ok(collection) =
                        enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
                    {
                        let dev_count = collection.GetCount().unwrap_or(0);
                        for d in 0..dev_count {
                            let Ok(device) = collection.Item(d) else {
                                continue;
                            };
                            let Ok(manager) =
                                device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)
                            else {
                                continue;
                            };
                            let Ok(sessions) = manager.GetSessionEnumerator() else {
                                continue;
                            };
                            let count = sessions.GetCount().unwrap_or(0);
                            for i in 0..count {
                                let Ok(ctrl) = sessions.GetSession(i) else {
                                    continue;
                                };
                                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                                    continue;
                                };
                                // Note: IsSystemSoundsSession returns S_OK (0) if system sounds,
                                // and S_FALSE (1) for normal apps — both satisfy `.is_ok()`!
                                if ctrl2.IsSystemSoundsSession() == S_OK {
                                    continue;
                                }
                                let Ok(state) = ctrl.GetState() else {
                                    continue;
                                };
                                if state == AudioSessionStateExpired {
                                    continue;
                                }
                                let pid = ctrl2.GetProcessId().unwrap_or(0);
                                if pid == 0 || pid == self_pid {
                                    continue;
                                }
                                let Some(proc_name) = process_name_for_pid(pid)
                                    .or_else(|| process_name_from_session_id(&ctrl2))
                                else {
                                    continue;
                                };
                                if is_ignored_background_process(&proc_name) {
                                    continue;
                                }
                                let is_active = state == AudioSessionStateActive;
                                let key = proc_name.to_ascii_lowercase();
                                let display_name = prettify_app_name(&proc_name);

                                by_key
                                    .entry(key)
                                    .and_modify(|existing| {
                                        if is_active && !existing.is_active {
                                            existing.pid = pid;
                                            existing.is_active = true;
                                        }
                                    })
                                    .or_insert(AudioAppSession {
                                        pid,
                                        process_name: proc_name,
                                        display_name,
                                        is_active,
                                    });
                            }
                        }
                    }
                }
            }
            if should_uninit {
                CoUninitialize();
            }
        }

        let mut list: Vec<AudioAppSession> = by_key.into_values().collect();
        list.sort_by(|a, b| {
            b.is_active
                .cmp(&a.is_active)
                .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
        });
        list
    }

    unsafe fn run_capture_inner(
        device_id: &str,
        kind: CaptureKind,
        pipe_path: &str,
        stop_flag: &AtomicBool,
        muted_flag: &AtomicBool,
        ready_tx: &mpsc::Sender<Result<(&'static str, u32, u16), String>>,
    ) -> Result<(), String> {
        let (audio_client, pcm_format, sample_rate, channels, block_align) = match kind {
            CaptureKind::ProcessLoopback { pid, exclude } => {
                let client = activate_process_loopback_client(pid, exclude)?;
                if stop_flag.load(Ordering::Relaxed) {
                    return Ok(());
                }
                let sample_rate: u32 = 48_000;
                let channels: u16 = 2;
                let bits_per_sample: u16 = 32;
                let block_align: u16 = channels * (bits_per_sample / 8);
                let fmt = WAVEFORMATEX {
                    wFormatTag: 0x0003, // WAVE_FORMAT_IEEE_FLOAT
                    nChannels: channels,
                    nSamplesPerSec: sample_rate,
                    nAvgBytesPerSec: sample_rate * u32::from(block_align),
                    nBlockAlign: block_align,
                    wBitsPerSample: bits_per_sample,
                    cbSize: 0,
                };
                client
                    .Initialize(
                        AUDCLNT_SHAREMODE_SHARED,
                        AUDCLNT_STREAMFLAGS_LOOPBACK,
                        1_000_000,
                        0,
                        &fmt,
                        None,
                    )
                    .map_err(|e| format!("Process loopback Initialize failed: {e}"))?;
                (
                    client,
                    AudioPcmFormat::F32Le,
                    sample_rate,
                    channels,
                    usize::from(block_align),
                )
            }
            CaptureKind::Loopback { .. } | CaptureKind::Microphone => {
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                        .map_err(|e| format!("Failed to create MMDeviceEnumerator: {e}"))?;

                let device = select_endpoint(&enumerator, kind, device_id)?;
                let client: IAudioClient = device
                    .Activate(CLSCTX_ALL, None)
                    .map_err(|e| format!("Failed to activate IAudioClient: {e}"))?;

                let mix_format_ptr = client
                    .GetMixFormat()
                    .map_err(|e| format!("Failed to query WASAPI mix format: {e}"))?;
                if mix_format_ptr.is_null() {
                    return Err("WASAPI GetMixFormat returned null".to_string());
                }

                let format_probe = probe_mix_ffmpeg_format(mix_format_ptr);
                let (fmt_name, rate, ch, align) = match format_probe {
                    Ok(parsed) => parsed,
                    Err(err) => {
                        CoTaskMemFree(Some(mix_format_ptr as *const c_void));
                        return Err(err);
                    }
                };

                let stream_flags = match kind {
                    CaptureKind::Loopback { .. } => AUDCLNT_STREAMFLAGS_LOOPBACK,
                    CaptureKind::Microphone => 0,
                    CaptureKind::ProcessLoopback { .. } => AUDCLNT_STREAMFLAGS_LOOPBACK,
                };

                // 100ms buffer duration in 100-nanosecond units
                let hns_buffer_duration: i64 = 1_000_000;
                let init_res = client.Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    stream_flags,
                    hns_buffer_duration,
                    0,
                    mix_format_ptr,
                    None,
                );

                CoTaskMemFree(Some(mix_format_ptr as *const c_void));
                init_res.map_err(|e| format!("WASAPI Initialize failed: {e}"))?;
                (client, fmt_name, rate, ch, align)
            }
        };

        if stop_flag.load(Ordering::Relaxed) {
            return Ok(());
        }

        let capture_client: IAudioCaptureClient = audio_client
            .GetService()
            .map_err(|e| format!("Failed to acquire IAudioCaptureClient: {e}"))?;

        if stop_flag.load(Ordering::Relaxed) {
            return Ok(());
        }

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

        if stop_flag.load(Ordering::Relaxed) {
            let _ = CloseHandle(pipe_handle);
            return Ok(());
        }

        // Notify caller that pipe is ready and listening.
        let _ = ready_tx.send(Ok((pcm_format.as_ffmpeg_str(), sample_rate, channels)));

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

        if let Err(err) = audio_client.Start() {
            eprintln!("[wasapi] audio_client.Start() failed for pipe {pipe_path}: {err}");
            let _ = DisconnectNamedPipe(pipe_handle);
            let _ = CloseHandle(pipe_handle);
            return Err(format!("WASAPI audio_client.Start() failed: {err}"));
        }

        let mut silence_buf: Vec<u8> = Vec::new();
        let stream_start = Instant::now();
        let mut total_frames_written: u64 = 0;
        let mut last_real_packet = Instant::now();

        'capture: while !stop_flag.load(Ordering::Relaxed) {
            let mut packet_len = match capture_client.GetNextPacketSize() {
                Ok(len) => len,
                Err(err) => {
                    if is_device_lost_error(&err) {
                        eprintln!(
                            "[wasapi] Audio endpoint invalidated for pipe {pipe_path}: {err}"
                        );
                        break 'capture;
                    }
                    0
                }
            };
            let mut got_packet = false;

            while packet_len > 0 && !stop_flag.load(Ordering::Relaxed) {
                let mut data_ptr: *mut u8 = std::ptr::null_mut();
                let mut num_frames: u32 = 0;
                let mut flags: u32 = 0;

                if let Err(err) = capture_client
                    .GetBuffer(&mut data_ptr, &mut num_frames, &mut flags, None, None)
                {
                    if is_device_lost_error(&err) {
                        eprintln!(
                            "[wasapi] Audio endpoint invalidated during GetBuffer for pipe {pipe_path}: {err}"
                        );
                        break 'capture;
                    }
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
                    update_live_audio_peak(slice, pcm_format);
                    write_all_pipe(pipe_handle, slice)
                };

                if let Err(err) = capture_client.ReleaseBuffer(num_frames) {
                    if is_device_lost_error(&err) {
                        eprintln!(
                            "[wasapi] Audio endpoint invalidated during ReleaseBuffer for pipe {pipe_path}: {err}"
                        );
                        break 'capture;
                    }
                }

                if !write_ok {
                    break 'capture;
                }

                total_frames_written = total_frames_written.saturating_add(u64::from(num_frames));
                last_real_packet = Instant::now();
                packet_len = match capture_client.GetNextPacketSize() {
                    Ok(len) => len,
                    Err(err) => {
                        if is_device_lost_error(&err) {
                            eprintln!(
                                "[wasapi] Audio endpoint invalidated for pipe {pipe_path}: {err}"
                            );
                            break 'capture;
                        }
                        0
                    }
                };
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

        pub fn start_process_loopback(_pid: u32) -> Result<Self, String> {
            Err("WASAPI process loopback is only supported on Windows".to_string())
        }

        pub fn start_process_loopback_exclude(_pid: u32) -> Result<Self, String> {
            Err("WASAPI process loopback is only supported on Windows".to_string())
        }

        pub fn resolve_endpoint_id(
            _is_capture: bool,
            _use_communications_role: bool,
            _device_id: &str,
        ) -> Option<String> {
            None
        }
    }

    pub fn list_audio_sessions() -> Vec<super::AudioAppSession> {
        Vec::new()
    }

    pub fn current_live_audio_peak() -> u32 {
        0
    }
}

pub use imp::{current_live_audio_peak, list_audio_sessions, WasapiLoopbackPipe};

#[cfg(test)]
mod tests {
    use super::{compute_pcm_peak_scaled, determine_ffmpeg_pcm_format, AudioPcmFormat};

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

    #[test]
    fn computes_peak_accurately_for_all_pcm_formats() {
        // f32le: 0.5 -> 500, NaN/Inf ignored
        let mut f32_buf = Vec::new();
        f32_buf.extend_from_slice(&0.5_f32.to_le_bytes());
        f32_buf.extend_from_slice(&f32::NAN.to_le_bytes());
        f32_buf.extend_from_slice(&f32::INFINITY.to_le_bytes());
        f32_buf.extend_from_slice(&0.25_f32.to_le_bytes());
        assert_eq!(compute_pcm_peak_scaled(&f32_buf, AudioPcmFormat::F32Le), 500);

        // s16le: -16384 / 32768 = 0.5 -> 500
        let s16_buf = (-16_384_i16).to_le_bytes();
        assert_eq!(compute_pcm_peak_scaled(&s16_buf, AudioPcmFormat::S16Le), 500);

        // s24le: half-scale positive (+4194304 = 0x400000 -> 500)
        let s24_pos = [0x00, 0x00, 0x40];
        assert_eq!(compute_pcm_peak_scaled(&s24_pos, AudioPcmFormat::S24Le), 500);
        // s24le: full-scale negative (-8388608 = 0x800000 -> 1000)
        let s24_neg = [0x00, 0x00, 0x80];
        assert_eq!(
            compute_pcm_peak_scaled(&s24_neg, AudioPcmFormat::S24Le),
            1000
        );
        // s24le: quarter-scale negative (-2097152 = 0xE00000 -> 250)
        let s24_qneg = [0x00, 0x00, 0xE0];
        assert_eq!(
            compute_pcm_peak_scaled(&s24_qneg, AudioPcmFormat::S24Le),
            250
        );

        // s32le: half-scale positive (+1073741824 -> 500)
        let s32_pos = (1_073_741_824_i32).to_le_bytes();
        assert_eq!(compute_pcm_peak_scaled(&s32_pos, AudioPcmFormat::S32Le), 500);
        // s32le: full-scale negative (i32::MIN -> 1000)
        let s32_min = i32::MIN.to_le_bytes();
        assert_eq!(
            compute_pcm_peak_scaled(&s32_min, AudioPcmFormat::S32Le),
            1000
        );
        // s32le: silence -> 0
        let s32_zero = 0_i32.to_le_bytes();
        assert_eq!(compute_pcm_peak_scaled(&s32_zero, AudioPcmFormat::S32Le), 0);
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
