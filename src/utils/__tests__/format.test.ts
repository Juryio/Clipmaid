import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeWeeklyStreak,
  formatBytesCompact,
  formatDuration,
  formatGbGerman,
  formatRelativeTime,
  formatRulerTime,
  formatSessionClock,
  formatShortTime,
} from "../format";

describe("format utilities", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("formatDuration", () => {
    it("handles non-finite and negative inputs safely", () => {
      expect(formatDuration(Number.NaN)).toBe("00:00");
      expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("00:00");
      expect(formatDuration(Number.NEGATIVE_INFINITY)).toBe("00:00");
      expect(formatDuration(-1)).toBe("00:00");
      expect(formatDuration(-125.9)).toBe("00:00");
      expect(formatDuration(0)).toBe("00:00");
    });

    it("formats normal and large durations with zero-padding", () => {
      expect(formatDuration(5.8)).toBe("00:05");
      expect(formatDuration(65)).toBe("01:05");
      expect(formatDuration(600)).toBe("10:00");
      expect(formatDuration(3661)).toBe("61:01");
    });
  });

  describe("formatShortTime", () => {
    it("handles non-finite and negative inputs safely", () => {
      expect(formatShortTime(Number.NaN)).toBe("0:00");
      expect(formatShortTime(Number.POSITIVE_INFINITY)).toBe("0:00");
      expect(formatShortTime(Number.NEGATIVE_INFINITY)).toBe("0:00");
      expect(formatShortTime(-42)).toBe("0:00");
      expect(formatShortTime(0)).toBe("0:00");
    });

    it("formats normal durations without leading zero on minutes", () => {
      expect(formatShortTime(5.9)).toBe("0:05");
      expect(formatShortTime(75)).toBe("1:15");
      expect(formatShortTime(600)).toBe("10:00");
    });
  });

  describe("formatRulerTime", () => {
    it("handles non-finite and negative durations safely", () => {
      expect(formatRulerTime(Number.NaN, false)).toBe("00:00");
      expect(formatRulerTime(Number.POSITIVE_INFINITY, false)).toBe("00:00");
      expect(formatRulerTime(Number.NEGATIVE_INFINITY, false)).toBe("00:00");
      expect(formatRulerTime(-10, false)).toBe("00:00");
      expect(formatRulerTime(Number.NaN, true, 60)).toBe("00:00:00");
      expect(formatRulerTime(0, true, 60)).toBe("00:00:00");
    });

    it("formats mm:ss, hh:mm:ss, and frames with safe fps fallback", () => {
      expect(formatRulerTime(65.5, false)).toBe("01:05");
      expect(formatRulerTime(3661, false)).toBe("01:01:01");
      expect(formatRulerTime(65.5, true, 60)).toBe("01:05:30");
      expect(formatRulerTime(3661.25, true, 60)).toBe("01:01:01:15");
      // Invalid fps falls back to 60
      expect(formatRulerTime(1.5, true, 0)).toBe("00:01:30");
      expect(formatRulerTime(1.5, true, -30)).toBe("00:01:30");
      expect(formatRulerTime(1.5, true, Number.NaN)).toBe("00:01:30");
      expect(formatRulerTime(1.5, true, Number.POSITIVE_INFINITY)).toBe("00:01:30");
    });
  });

  describe("formatSessionClock", () => {
    it("handles non-finite and negative inputs safely", () => {
      expect(formatSessionClock(Number.NaN)).toBe("00:00:00");
      expect(formatSessionClock(Number.POSITIVE_INFINITY)).toBe("00:00:00");
      expect(formatSessionClock(Number.NEGATIVE_INFINITY)).toBe("00:00:00");
      expect(formatSessionClock(-5)).toBe("00:00:00");
      expect(formatSessionClock(0)).toBe("00:00:00");
    });

    it("formats normal session durations", () => {
      expect(formatSessionClock(59.9)).toBe("00:00:59");
      expect(formatSessionClock(3661)).toBe("01:01:01");
      expect(formatSessionClock(36000)).toBe("10:00:00");
    });
  });

  describe("formatGbGerman", () => {
    it("handles non-finite inputs safely", () => {
      expect(formatGbGerman(Number.NaN)).toBe("0,0");
      expect(formatGbGerman(Number.POSITIVE_INFINITY)).toBe("0,0");
      expect(formatGbGerman(Number.NEGATIVE_INFINITY)).toBe("0,0");
    });

    it("formats zero, negative, and normal values with comma decimal", () => {
      expect(formatGbGerman(0)).toBe("0,0");
      expect(formatGbGerman(-2.5)).toBe("-2,5");
      expect(formatGbGerman(12.34)).toBe("12,3");
      expect(formatGbGerman(250)).toBe("250,0");
    });
  });

  describe("formatBytesCompact", () => {
    it("handles non-finite, negative, and zero values safely", () => {
      expect(formatBytesCompact(Number.NaN)).toBe("0 MB");
      expect(formatBytesCompact(Number.POSITIVE_INFINITY)).toBe("0 MB");
      expect(formatBytesCompact(Number.NEGATIVE_INFINITY)).toBe("0 MB");
      expect(formatBytesCompact(-1024)).toBe("0 MB");
      expect(formatBytesCompact(0)).toBe("0 MB");
    });

    it("formats MB, GB, and TB values", () => {
      expect(formatBytesCompact(512 * 1024)).toBe("0.50 MB");
      expect(formatBytesCompact(2.5 * 1_048_576)).toBe("2.50 MB");
      expect(formatBytesCompact(1_073_741_824)).toBe("1.00 GB");
      expect(formatBytesCompact(1.5 * 1_099_511_627_776)).toBe("1.50 TB");
    });
  });

  describe("formatRelativeTime", () => {
    it("handles non-finite and future timestamps safely", () => {
      vi.useFakeTimers();
      const now = new Date("2026-06-10T12:00:00Z").getTime();
      vi.setSystemTime(now);

      expect(formatRelativeTime(Number.NaN)).toBe("Gerade eben");
      expect(formatRelativeTime(Number.POSITIVE_INFINITY)).toBe("Gerade eben");
      expect(formatRelativeTime(Number.NEGATIVE_INFINITY)).toBe("Gerade eben");
      expect(formatRelativeTime(now + 60_000)).toBe("Gerade eben");
      expect(formatRelativeTime(now)).toBe("Gerade eben");
    });

    it("formats seconds, minutes, hours, yesterday, and days ago", () => {
      vi.useFakeTimers();
      const now = new Date("2026-06-10T12:00:00Z").getTime();
      vi.setSystemTime(now);

      expect(formatRelativeTime(now - 30_000)).toBe("Gerade eben");
      expect(formatRelativeTime(now - 5 * 60_000)).toBe("Vor 5 Min");
      expect(formatRelativeTime(now - 3 * 3_600_000)).toBe("Vor 3 Std");
      expect(formatRelativeTime(now - 24 * 3_600_000)).toBe("Gestern");
      expect(formatRelativeTime(now - 4 * 86_400_000)).toBe("Vor 4 Tagen");
    });
  });

  describe("computeWeeklyStreak", () => {
    it("ignores invalid timestamps and returns clean empty state", () => {
      vi.useFakeTimers();
      // Wednesday
      vi.setSystemTime(new Date("2026-06-10T12:00:00"));

      const result = computeWeeklyStreak([
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ]);

      expect(result.currentStreak).toBe(0);
      expect(result.days).toEqual([
        { label: "Mo", status: "missed" },
        { label: "Di", status: "missed" },
        { label: "Mi", status: "today" },
        { label: "Do", status: "missed" },
        { label: "Fr", status: "missed" },
        { label: "Sa", status: "missed" },
        { label: "So", status: "missed" },
      ]);
    });

    it("counts consecutive days including today and ignores invalid entries mixed in", () => {
      vi.useFakeTimers();
      // Wednesday 2026-06-10
      vi.setSystemTime(new Date("2026-06-10T12:00:00"));

      const result = computeWeeklyStreak([
        Number.NaN,
        new Date("2026-06-08T10:00:00").getTime(), // Mon
        new Date("2026-06-09T18:30:00").getTime(), // Tue
        Number.POSITIVE_INFINITY,
        new Date("2026-06-10T09:15:00").getTime(), // Wed (today)
        Number.NEGATIVE_INFINITY,
      ]);

      expect(result.currentStreak).toBe(3);
      expect(result.days[0]).toEqual({ label: "Mo", status: "done" });
      expect(result.days[1]).toEqual({ label: "Di", status: "done" });
      expect(result.days[2]).toEqual({ label: "Mi", status: "done" });
      expect(result.days[3]).toEqual({ label: "Do", status: "missed" });
    });

    it("preserves streak when today has no clip yet but yesterday does", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-10T12:00:00"));

      const result = computeWeeklyStreak([
        new Date("2026-06-08T10:00:00").getTime(), // Mon
        new Date("2026-06-09T18:30:00").getTime(), // Tue
      ]);

      expect(result.currentStreak).toBe(2);
      expect(result.days[2]).toEqual({ label: "Mi", status: "today" });
    });

    it("handles negative epoch timestamp gracefully without throwing", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-10T12:00:00"));

      const result = computeWeeklyStreak([-1]);
      expect(result.currentStreak).toBe(0);
      expect(result.days).toHaveLength(7);
    });
  });
});
