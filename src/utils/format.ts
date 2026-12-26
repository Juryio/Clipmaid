import type { AutoClipConfig, ClipmaidSettings, StreakDay } from "../types/clipmaid";

export const DEFAULT_AUTO_CLIP_CONFIG: AutoClipConfig = {
  enabled: false,
  post_event_delay_secs: 3,
  default_cooldown_secs: 20,
  gsi_port: 42891,
  voice_hype_enabled: false,
  voice_hype_threshold: 78,
  voice_hype_duration_sec: 30,
  games: [],
};

export const DEFAULT_SETTINGS: ClipmaidSettings = {
  clips_folder: "",
  max_storage_gb: 250,
  auto_delete_days: 30,
  resolution: "1440p",
  fps: 60,
  encoder: "NVENC AV1",
  auto_clip_enabled: true,
  hotkey: "F8 / Alt+C",
  replay_buffer_seconds: 60,
  desktop_capture_enabled: true,
  selected_monitor_id: "",
  capture_cursor: true,
  video_quality: "Hoch",
  record_microphone: false,
  game_audio_device: "default",
  chat_audio_device: "default",
  mic_audio_device: "default",
  mic_mute_hotkey: "Alt+M",
  desktop_capture_hotkey: "Alt+P",
  tracked_audio_apps: [],
  autostart_with_windows: false,
  clip_hotkeys: [
    { id: "clip-30", label: "30s Clip", hotkey: "Ctrl+F8", duration_sec: 30 },
    { id: "clip-60", label: "1 Min Clip", hotkey: "F8", duration_sec: 60 },
    {
      id: "clip-120",
      label: "2 Min Clip",
      hotkey: "Ctrl+Shift+F8",
      duration_sec: 120,
    },
  ],
  recording_hotkey: "Alt+R",
  screenshot_hotkey: "F9",
  bookmark_hotkey: "Alt+B",
  ui_theme: "arctic",
  ui_font: "modern",
  overlay_position: "top-right",
  sound_enabled: true,
  custom_clip_sound_path: "",
  ui_radius: "rounded",
  ui_border_style: "crisp",
  ui_density: "comfortable",
  auto_clip_config: DEFAULT_AUTO_CLIP_CONFIG,
};

const WEEKDAY_LABELS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const;

/**
 * Computes the current week's Mon-Sun streak status based on clip timestamps.
 */
export function computeWeeklyStreak(clipTimestampsMs: number[]): {
  days: StreakDay[];
  currentStreak: number;
} {
  const now = new Date();
  const todayIndex = (now.getDay() + 6) % 7; // Monday = 0, Sunday = 6

  const startOfWeek = new Date(now);
  startOfWeek.setHours(0, 0, 0, 0);
  startOfWeek.setDate(startOfWeek.getDate() - todayIndex);

  const clippedDayKeys = new Set(
    clipTimestampsMs
      .filter((ts) => Number.isFinite(ts))
      .map((ts) => {
        const d = new Date(ts);
        return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      }),
  );

  const days: StreakDay[] = WEEKDAY_LABELS.map((label, idx) => {
    const dayDate = new Date(startOfWeek);
    dayDate.setDate(startOfWeek.getDate() + idx);
    const key = `${dayDate.getFullYear()}-${dayDate.getMonth()}-${dayDate.getDate()}`;
    const hasClip = clippedDayKeys.has(key);

    if (idx === todayIndex) {
      return { label, status: hasClip ? "done" : "today" };
    }
    return { label, status: hasClip ? "done" : "missed" };
  });

  let currentStreak = 0;
  const cursor = new Date(now);
  cursor.setHours(0, 0, 0, 0);

  for (let i = 0; i < 365; i++) {
    const key = `${cursor.getFullYear()}-${cursor.getMonth()}-${cursor.getDate()}`;
    if (clippedDayKeys.has(key)) {
      currentStreak += 1;
      cursor.setDate(cursor.getDate() - 1);
    } else if (i === 0) {
      cursor.setDate(cursor.getDate() - 1);
    } else {
      break;
    }
  }

  return { days, currentStreak };
}

export function formatDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.floor(totalSeconds))
    : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatShortTime(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.floor(totalSeconds))
    : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatTimecode(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, totalSeconds) : 0;
  const tenthsTotal = Math.round(safe * 10);
  const mins = Math.floor(tenthsTotal / 600);
  const secs = Math.floor((tenthsTotal % 600) / 10);
  const tenths = tenthsTotal % 10;
  return `${mins}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function formatRulerTime(
  totalSeconds: number,
  showFrames: boolean,
  fps = 60,
): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, totalSeconds) : 0;
  const whole = Math.floor(safe);
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  const base =
    hrs > 0
      ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
      : `${pad(mins)}:${pad(secs)}`;
  if (!showFrames) return base;
  const f = Number.isFinite(fps) && fps > 0 ? fps : 60;
  const frames =
    Math.floor((safe - whole) * f + 1e-6) % Math.max(1, Math.round(f));
  return `${base}:${pad(frames)}`;
}

export function formatSessionClock(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.floor(totalSeconds))
    : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatGbGerman(gb: number): string {
  const safe = Number.isFinite(gb) ? gb : 0;
  return safe.toFixed(1).replace(".", ",");
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const tb = bytes / 1_099_511_627_776;
  if (tb >= 1) return `${tb.toFixed(2)} TB`;
  const gb = bytes / 1_073_741_824;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / 1_048_576;
  return `${mb.toFixed(2)} MB`;
}

export function formatRelativeTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs)) return "Gerade eben";
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return "Gerade eben";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Vor ${diffMin} Min`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `Vor ${diffHrs} Std`;
  const diffDays = Math.floor(diffHrs / 24);
  if (diffDays === 1) return "Gestern";
  return `Vor ${diffDays} Tagen`;
}
