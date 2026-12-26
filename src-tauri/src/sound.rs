//! Warm PCM sound synthesizer (`winmm` `PlaySoundW`) and custom sound file playback.

use std::f32::consts::PI;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::UNIX_EPOCH;

use crate::ffmpeg;

const MAX_CUSTOM_WAV_BYTES: u64 = 10 * 1024 * 1024;

#[derive(Debug, Clone, Copy)]
pub enum SoundKind {
    Clip,
    Screenshot,
    RecordStart,
    RecordStop,
}

static ACTIVE_WAV: OnceLock<Mutex<Vec<u8>>> = OnceLock::new();
static CUSTOM_WAV_CACHE: OnceLock<Mutex<Option<(String, u64, Vec<u8>)>>> = OnceLock::new();
static PLAY_SEQ: AtomicU64 = AtomicU64::new(0);

struct WarmNote {
    freq_hz: f32,
    start_sec: f32,
    duration_sec: f32,
    amplitude: f32,
    attack_sec: f32,
    release_curve: f32,
    octave_harmonic: f32,
}

fn build_wav_for_kind(kind: SoundKind) -> Vec<u8> {
    let sample_rate: u32 = 44_100;
    let channels: u16 = 2;

    let (total_sec, notes): (f32, Vec<WarmNote>) = match kind {
        SoundKind::Clip => (
            0.42,
            vec![
                // Warm muted low-mid marimba / sub-chime: A3 -> D4 -> E4
                WarmNote {
                    freq_hz: 220.0, // A3
                    start_sec: 0.0,
                    duration_sec: 0.19,
                    amplitude: 0.24,
                    attack_sec: 0.018,
                    release_curve: 2.6,
                    octave_harmonic: 0.125,
                },
                WarmNote {
                    freq_hz: 293.66, // D4
                    start_sec: 0.09,
                    duration_sec: 0.21,
                    amplitude: 0.25,
                    attack_sec: 0.018,
                    release_curve: 2.4,
                    octave_harmonic: 0.125,
                },
                WarmNote {
                    freq_hz: 329.63, // E4
                    start_sec: 0.18,
                    duration_sec: 0.24,
                    amplitude: 0.26,
                    attack_sec: 0.018,
                    release_curve: 2.2,
                    octave_harmonic: 0.125,
                },
            ],
        ),
        SoundKind::Screenshot => (
            0.24,
            vec![
                // Soft muffled wooden shutter click + warm muted G4 bell
                WarmNote {
                    freq_hz: 160.0,
                    start_sec: 0.0,
                    duration_sec: 0.036,
                    amplitude: 0.22,
                    attack_sec: 0.005,
                    release_curve: 3.5,
                    octave_harmonic: 0.0,
                },
                WarmNote {
                    freq_hz: 210.0,
                    start_sec: 0.042,
                    duration_sec: 0.034,
                    amplitude: 0.20,
                    attack_sec: 0.005,
                    release_curve: 3.5,
                    octave_harmonic: 0.0,
                },
                WarmNote {
                    freq_hz: 392.0, // G4
                    start_sec: 0.075,
                    duration_sec: 0.165,
                    amplitude: 0.24,
                    attack_sec: 0.014,
                    release_curve: 2.8,
                    octave_harmonic: 0.125,
                },
            ],
        ),
        SoundKind::RecordStart => (
            0.28,
            vec![
                // Soft warm rising hum: A3 -> C#4
                WarmNote {
                    freq_hz: 220.0,
                    start_sec: 0.0,
                    duration_sec: 0.14,
                    amplitude: 0.23,
                    attack_sec: 0.018,
                    release_curve: 2.2,
                    octave_harmonic: 0.125,
                },
                WarmNote {
                    freq_hz: 277.18,
                    start_sec: 0.09,
                    duration_sec: 0.19,
                    amplitude: 0.25,
                    attack_sec: 0.018,
                    release_curve: 2.2,
                    octave_harmonic: 0.125,
                },
            ],
        ),
        SoundKind::RecordStop => (
            0.28,
            vec![
                // Soft warm falling hum: C#4 -> A3
                WarmNote {
                    freq_hz: 277.18,
                    start_sec: 0.0,
                    duration_sec: 0.14,
                    amplitude: 0.23,
                    attack_sec: 0.018,
                    release_curve: 2.2,
                    octave_harmonic: 0.125,
                },
                WarmNote {
                    freq_hz: 220.0,
                    start_sec: 0.09,
                    duration_sec: 0.19,
                    amplitude: 0.25,
                    attack_sec: 0.018,
                    release_curve: 2.2,
                    octave_harmonic: 0.125,
                },
            ],
        ),
    };

    let num_samples = (total_sec * sample_rate as f32).round() as usize;
    let data_bytes = num_samples * usize::from(channels) * 2;
    let mut wav = Vec::with_capacity(44 + data_bytes);

    // RIFF WAVE 44.1 kHz 16-bit stereo PCM header
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&((36 + data_bytes) as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * u32::from(channels) * 2).to_le_bytes());
    wav.extend_from_slice(&(channels * 2).to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(data_bytes as u32).to_le_bytes());

    for i in 0..num_samples {
        let t = i as f32 / sample_rate as f32;
        let mut mix = 0.0f32;
        for note in &notes {
            if t >= note.start_sec && t <= note.start_sec + note.duration_sec {
                let local_t = t - note.start_sec;
                let progress = (local_t / note.duration_sec).clamp(0.0, 1.0);
                let attack = if note.attack_sec > 0.0 && local_t < note.attack_sec {
                    0.5 * (1.0 - (PI * local_t / note.attack_sec).cos())
                } else {
                    1.0
                };
                let release = (-note.release_curve * progress).exp() * (1.0 - progress.powf(4.0));
                let env = attack * release * note.amplitude;

                let mut wave = (2.0 * PI * note.freq_hz * local_t).sin();
                if note.octave_harmonic > 0.0 {
                    wave += note.octave_harmonic * (2.0 * PI * (note.freq_hz * 2.0) * local_t).sin();
                }
                mix += wave * env;
            }
        }
        let clamped = (mix.clamp(-0.90, 0.90) * i16::MAX as f32) as i16;
        let bytes = clamped.to_le_bytes();
        wav.extend_from_slice(&bytes);
        wav.extend_from_slice(&bytes);
    }

    wav
}

fn load_custom_wav(custom_path: &str) -> Option<Vec<u8>> {
    let trimmed = custom_path.trim();
    if trimmed.is_empty() {
        return None;
    }

    let path = Path::new(trimmed);
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }

    let modified_epoch_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let cache = CUSTOM_WAV_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((cached_path, cached_mtime, cached_bytes)) = guard.as_ref() {
            if cached_path == trimmed && *cached_mtime == modified_epoch_secs {
                return Some(cached_bytes.clone());
            }
        }
    }

    let is_wav = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("wav"))
        .unwrap_or(false);

    if is_wav && meta.len() > MAX_CUSTOM_WAV_BYTES {
        return None;
    }

    let wav_bytes = if is_wav {
        fs::read(path).ok()?
    } else {
        let mut cmd = Command::new(ffmpeg::resolve_binary("ffmpeg"));
        ffmpeg::configure_no_window(&mut cmd);
        let output = cmd
            .args([
                "-v",
                "error",
                "-i",
                trimmed,
                "-f",
                "wav",
                "-ar",
                "44100",
                "-ac",
                "2",
                "-t",
                "6",
                "pipe:1",
            ])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        output.stdout
    };

    if wav_bytes.len() as u64 > MAX_CUSTOM_WAV_BYTES
        || wav_bytes.len() <= 44
        || &wav_bytes[0..4] != b"RIFF"
        || &wav_bytes[8..12] != b"WAVE"
    {
        return None;
    }

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((trimmed.to_string(), modified_epoch_secs, wav_bytes.clone()));
    }

    Some(wav_bytes)
}

/// Plays a non-blocking notification sound, using `custom_path` when valid or falling
/// back to the warm synthesized default sound for `kind`.
/// Disk/FFmpeg loading is offloaded to a background thread so callers never block.
pub fn play_sound_with_custom(kind: SoundKind, custom_path: Option<&str>) {
    let seq = PLAY_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let custom_owned = custom_path.map(str::to_string);

    thread::spawn(move || {
        let wav = custom_owned
            .as_deref()
            .and_then(load_custom_wav)
            .unwrap_or_else(|| build_wav_for_kind(kind));

        if PLAY_SEQ.load(Ordering::SeqCst) != seq {
            return;
        }

        #[cfg(target_os = "windows")]
        {
            #[link(name = "winmm")]
            extern "system" {
                fn PlaySoundW(psz_sound: *const u16, hmod: isize, fdw_sound: u32) -> i32;
            }

            const SND_ASYNC: u32 = 0x0001;
            const SND_NODEFAULT: u32 = 0x0002;
            const SND_MEMORY: u32 = 0x0004;

            let store = ACTIVE_WAV.get_or_init(|| Mutex::new(Vec::new()));
            if let Ok(mut guard) = store.lock() {
                if PLAY_SEQ.load(Ordering::SeqCst) != seq {
                    return;
                }
                unsafe {
                    // Stop any in-flight async sound before overwriting ACTIVE_WAV.
                    PlaySoundW(std::ptr::null(), 0, 0);
                }
                *guard = wav;
                unsafe {
                    PlaySoundW(
                        guard.as_ptr() as *const u16,
                        0,
                        SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
                    );
                }
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = wav;
        }
    });
}

/// Plays the warm synthesized default notification sound for `kind`.
pub fn play_sound(kind: SoundKind) {
    play_sound_with_custom(kind, None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_warm_default_wav_buffers() {
        let cases = [
            (SoundKind::Clip, 0.42_f32),
            (SoundKind::Screenshot, 0.24_f32),
            (SoundKind::RecordStart, 0.28_f32),
            (SoundKind::RecordStop, 0.28_f32),
        ];

        for (kind, expected_sec) in cases {
            let wav = build_wav_for_kind(kind);
            let expected_samples = (expected_sec * 44_100.0).round() as usize;
            let expected_data_bytes = expected_samples * 2 * 2;
            assert_eq!(wav.len(), 44 + expected_data_bytes);
            assert_eq!(&wav[0..4], b"RIFF");
            assert_eq!(&wav[8..12], b"WAVE");
            assert_eq!(&wav[12..16], b"fmt ");
            assert_eq!(&wav[36..40], b"data");

            let riff_size = u32::from_le_bytes(wav[4..8].try_into().unwrap());
            let data_size = u32::from_le_bytes(wav[40..44].try_into().unwrap());
            assert_eq!(riff_size as usize, 36 + expected_data_bytes);
            assert_eq!(data_size as usize, expected_data_bytes);
        }
    }
}
