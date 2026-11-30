import type { ClipmaidSettings, StreakDay } from "../types/clipmaid";

export const DEFAULT_SETTINGS: ClipmaidSettings = {
  clips_folder: "",
  max_storage_gb: 250,
  auto_delete_days: 30,
  format: "MP4 (AV1)",
  resolution: "1440p",
  fps: 60,
  encoder: "NVENC AV1",
  auto_clip_enabled: true,
  hotkey: "F8 / Alt+C",
  replay_buffer_seconds: 60,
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
    clipTimestampsMs.map((ts) => {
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

  // Count consecutive days ending today (or yesterday if not yet clipped today)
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
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatShortTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatSessionClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatGbGerman(gb: number): string {
  return gb.toFixed(1).replace(".", ",");
}

export function formatRelativeTime(timestampMs: number): string {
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
