import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Star, Upload } from "lucide-react";
import { ClipCard } from "./components/ClipCard";
import { ClipPreviewModal } from "./components/ClipPreviewModal";
import { EditorView, type StudioExportParams } from "./components/EditorView";
import { LibraryView } from "./components/LibraryView";
import { LiveSessionHero } from "./components/LiveSessionHero";
import { RightPanel } from "./components/RightPanel";
import { SettingsView } from "./components/SettingsView";
import { Sidebar } from "./components/Sidebar";
import { StorageCard } from "./components/StorageCard";
import { TopBar } from "./components/TopBar";
import { isTauri } from "@tauri-apps/api/core";
import {
  captureFrameSnapshot,
  checkForUpdates,
  cleanupOldClips,
  copyFileToClipboard,
  deleteClipFile,
  deleteScreenshotFile,
  exportTimelineProject,
  fetchAppInfo,
  fetchAudioDevices,
  fetchAudioSessions,
  fetchCaptureStatus,
  fetchClips,
  fetchDrives,
  fetchManualRecordingStatus,
  fetchMonitors,
  fetchScreenshots,
  fetchSettings,
  fetchStorageStats,
  onAutoClipSaved,
  onGlobalHotkey,
  openClipsFolderInExplorer,
  openReleaseUrl,
  persistSettings,
  pickClipsFolder,
  pickCustomSoundFile,
  pickMediaFiles,
  revealFileInExplorer,
  saveReplayClip,
  startManualRecording,
  startReplayBuffer,
  stopManualRecording,
  stopReplayBuffer,
  take4kScreenshot,
  testNotificationOverlay,
  toAssetUrl,
  toggleMicMute,
  triggerAddBookmark,
  trimAndExportClip,
  updateClipMetadata,
} from "./services/tauriBridge";
import type {
  AppInfo,
  AudioAppSession,
  AudioDevicesSnapshot,
  CaptureStatus,
  ClipBadge,
  ClipFilter,
  ClipItem,
  ClipmaidSettings,
  ClipRecord,
  DriveInfo,
  ExportResult,
  MonitorInfo,
  NavTab,
  ScreenshotItem,
  ScreenshotRecord,
  StorageStats,
  TimelineExportPayload,
  ToastMessage,
  TrimExportRequest,
  UpdateCheckResult,
  UpdateClipMetadataRequest,
} from "./types/clipmaid";
import {
  computeWeeklyStreak,
  DEFAULT_SETTINGS,
  formatRelativeTime,
} from "./utils/format";

function mapBadgeTone(label: string): ClipBadge["tone"] {
  const lower = label.toLowerCase();
  if (lower.includes("voice") || lower.includes("auto")) return "voice";
  if (lower.includes("kill")) return "kill";
  if (
    lower.includes("export") ||
    lower.includes("desktop") ||
    lower.includes("import")
  ) {
    return "desktop";
  }
  return "default";
}

function clipRecordToItem(record: ClipRecord): ClipItem {
  return {
    id: record.id,
    game: record.game,
    gameColor: record.category === "desktop" ? "desktop" : "gaming",
    title: record.title,
    category: record.category === "desktop" ? "desktop" : "gaming",
    durationSec: record.duration_sec,
    trimStartSec: record.trim_start_sec,
    trimEndSec: record.trim_end_sec,
    resolution: record.resolution,
    fps: record.fps,
    sizeMb: Math.max(1, Math.round(record.size_bytes / (1024 * 1024))),
    createdAtMs: record.modified_epoch_secs * 1000,
    isFavorite: record.is_favorite,
    badges: record.badges.map((label) => ({
      label,
      tone: mapBadgeTone(label),
    })),
    filePath: record.file_path,
    thumbnailUrl: toAssetUrl(record.thumbnail_path),
    videoUrl: toAssetUrl(record.file_path),
    audioTracks: record.audio_tracks,
    audioTrackRoles: record.audio_track_roles ?? [],
    description: record.description ?? "",
    aspectRatio:
      record.aspect_ratio === "9:16" ||
      record.aspect_ratio === "1:1" ||
      record.aspect_ratio === "4:5"
        ? record.aspect_ratio
        : "original",
    gameVolumePct: record.game_volume_pct ?? 100,
    chatVolumePct: record.chat_volume_pct ?? 100,
    micVolumePct: record.mic_volume_pct ?? 100,
    gameMuted: record.game_muted ?? false,
    chatMuted: record.chat_muted ?? false,
    micMuted: record.mic_muted ?? false,
    trackVolumes: record.track_volumes ?? {},
    trackMutes: record.track_mutes ?? {},
    bookmarks: record.bookmarks ?? [],
  };
}

function screenshotRecordToItem(record: ScreenshotRecord): ScreenshotItem {
  return {
    id: record.id,
    fileName: record.file_name,
    filePath: record.file_path,
    game: record.game,
    sizeBytes: record.size_bytes,
    sizeKb: Math.max(1, Math.round(record.size_bytes / 1024)),
    createdAtMs: record.modified_epoch_secs * 1000,
    imageUrl: toAssetUrl(record.file_path),
  };
}

function formatErrorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "Unbekannter Fehler";
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("dashboard");
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [settings, setSettings] = useState<ClipmaidSettings>(DEFAULT_SETTINGS);
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [monitorPreviewVersion, setMonitorPreviewVersion] = useState(1);
  const [isRefreshingMonitors, setIsRefreshingMonitors] = useState(false);
  const [audioDevices, setAudioDevices] = useState<AudioDevicesSnapshot>({
    playback_devices: [],
    capture_devices: [],
  });
  const [audioSessions, setAudioSessions] = useState<AudioAppSession[]>([]);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [clips, setClips] = useState<ClipItem[]>([]);
  const [screenshots, setScreenshots] = useState<ScreenshotItem[]>([]);
  const [isLoadingClips, setIsLoadingClips] = useState(true);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [previewClipId, setPreviewClipId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ClipFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [captureStatus, setCaptureStatus] = useState<CaptureStatus | null>(null);
  const [isArmed, setIsArmed] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isTogglingReplay, setIsTogglingReplay] = useState(false);
  const [isSavingClip, setIsSavingClip] = useState(false);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [isManualRecording, setIsManualRecording] = useState(false);
  const [isTogglingManualRec, setIsTogglingManualRec] = useState(false);
  const [manualRecSeconds, setManualRecSeconds] = useState(0);
  const [isTakingScreenshot, setIsTakingScreenshot] = useState(false);
  const [usedGb, setUsedGb] = useState(0);
  const [showRightPanel, setShowRightPanel] = useState(true);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const clipsRef = useRef<ClipItem[]>(clips);
  const isSavingClipRef = useRef(false);
  const isTogglingReplayRef = useRef(false);
  const isTogglingManualRecRef = useRef(false);
  const isTakingScreenshotRef = useRef(false);
  const deletingIdsRef = useRef<Set<string>>(new Set());
  const isCleaningRef = useRef(false);
  const isExportingRef = useRef(false);
  const isSavingSettingsRef = useRef(false);
  const captureStatusGenRef = useRef(0);

  useEffect(() => {
    clipsRef.current = clips;
  }, [clips]);

  // Apply selected theme, font, radius, border & density immediately to document root
  useEffect(() => {
    document.documentElement.dataset.theme = settings.ui_theme || "arctic";
    document.documentElement.dataset.font = settings.ui_font || "modern";
    document.documentElement.dataset.radius = settings.ui_radius || "rounded";
    document.documentElement.dataset.border =
      settings.ui_border_style || "crisp";
    document.documentElement.dataset.density =
      settings.ui_density || "comfortable";
  }, [
    settings.ui_theme,
    settings.ui_font,
    settings.ui_radius,
    settings.ui_border_style,
    settings.ui_density,
  ]);

  useEffect(() => {
    const urls = blobUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const pushToast = useCallback(
    (
      text: string,
      tone: ToastMessage["tone"] = "info",
      action?: { label: string; onClick: () => void },
    ) => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({
        id: Date.now(),
        text,
        tone,
        actionLabel: action?.label,
        onAction: action?.onClick,
      });
      toastTimerRef.current = window.setTimeout(
        () => {
          setToast(null);
        },
        action ? 8000 : 3600,
      );
    },
    [],
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onAutoClipSaved((record) => {
      if (disposed) return;
      const item = clipRecordToItem(record);
      setClips((prev) => [item, ...prev.filter((c) => c.id !== item.id)]);
      void fetchStorageStats().then((stats) => {
        if (stats) {
          setStorageStats(stats);
          setUsedGb(Number((stats.used_bytes / 1_073_741_824).toFixed(1)));
        }
      });
      pushToast(`Auto-Clip gespeichert: ${item.game} · ${item.title}`, "success");
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [pushToast]);

  const refreshLibrary = useCallback(async () => {
    try {
      const [records, shotRecords, stats] = await Promise.all([
        fetchClips(),
        fetchScreenshots(),
        fetchStorageStats(),
      ]);
      const items = records.map(clipRecordToItem);
      setScreenshots(shotRecords.map(screenshotRecordToItem));
      const localUrls = clipsRef.current.filter((c) => !c.filePath && c.videoUrl);
      const itemIds = new Set(items.map((c) => c.id));
      const merged = [
        ...items,
        ...localUrls.filter((c) => !itemIds.has(c.id)),
      ];
      clipsRef.current = merged;
      setClips(merged);
      setSelectedClipId((currentId) => {
        if (currentId && merged.some((c) => c.id === currentId)) {
          return currentId;
        }
        return merged[0]?.id ?? null;
      });
      if (stats) {
        setStorageStats(stats);
        setUsedGb(Number((stats.used_bytes / 1_073_741_824).toFixed(1)));
      }
    } finally {
      setIsLoadingClips(false);
    }
  }, []);

  const refreshMonitors = useCallback(async (withPreviews: boolean) => {
    setIsRefreshingMonitors(true);
    try {
      const list = await fetchMonitors(withPreviews);
      setMonitors(list);
      setMonitorPreviewVersion((v) => v + 1);
    } finally {
      setIsRefreshingMonitors(false);
    }
  }, []);

  const refreshAudio = useCallback(async () => {
    const [snapshot, sessions] = await Promise.all([
      fetchAudioDevices(),
      fetchAudioSessions(),
    ]);
    setAudioDevices(snapshot);
    setAudioSessions(sessions);
  }, []);

  const refreshAudioSessions = useCallback(async () => {
    const sessions = await fetchAudioSessions();
    setAudioSessions(sessions);
  }, []);

  const refreshDrives = useCallback(async () => {
    const list = await fetchDrives();
    setDrives(list);
  }, []);

  // Load Tauri backend info, settings, monitors, audio devices, drives, capture status, and clips on mount
  useEffect(() => {
    let cancelled = false;
    const initialCaptureGen = captureStatusGenRef.current;
    void fetchAppInfo().then((info) => {
      if (!cancelled) setAppInfo(info);
    });
    void checkForUpdates().then((info) => {
      if (!cancelled && info?.update_available) setUpdateInfo(info);
    });
    void fetchSettings()
      .then((loaded) => {
        if (!cancelled) setSettings(loaded);
      })
      .catch((err) => {
        if (!cancelled) {
          console.error("[App] fetchSettings failed:", err);
          pushToast(
            `Einstellungen konnten nicht geladen werden: ${formatErrorMessage(err)}`,
            "warning",
          );
        }
      });
    void refreshMonitors(true);
    void refreshAudio();
    void refreshDrives();
    void fetchCaptureStatus()
      .then((status) => {
        if (
          !cancelled &&
          initialCaptureGen === captureStatusGenRef.current &&
          status
        ) {
          setCaptureStatus(status);
          setIsArmed(status.is_armed);
          setIsRecording(status.is_recording);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error("[App] fetchCaptureStatus failed:", err);
        }
      });
    void fetchManualRecordingStatus()
      .then((status) => {
        if (!cancelled && status) {
          setIsManualRecording(status.is_recording);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error("[App] fetchManualRecordingStatus failed:", err);
        }
      });
    void refreshLibrary();
    return () => {
      cancelled = true;
    };
  }, [pushToast, refreshAudio, refreshDrives, refreshLibrary, refreshMonitors]);

  // Poll capture status while armed (for fullscreen detection transitions) and tick clock while recording
  useEffect(() => {
    if (!isArmed) {
      setIsRecording(false);
      setSessionSeconds(0);
      return;
    }

    let cancelled = false;
    let inFlight = false;
    let timerId: number | null = null;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      timerId = window.setTimeout(() => {
        void poll();
      }, delayMs);
    };

    const poll = async () => {
      if (cancelled || document.hidden) return;
      if (inFlight) {
        scheduleNext(1500);
        return;
      }
      inFlight = true;
      const gen = captureStatusGenRef.current;
      try {
        const status = await fetchCaptureStatus();
        if (cancelled || gen !== captureStatusGenRef.current || !status) {
          return;
        }
        setCaptureStatus(status);
        setIsArmed(status.is_armed);
        setIsRecording(status.is_recording);
        if (!status.is_recording) {
          setSessionSeconds(0);
        }
      } catch {
        // Ignore transient poll errors; next tick will retry
      } finally {
        inFlight = false;
        if (!cancelled && !document.hidden) {
          scheduleNext(1500);
        }
      }
    };

    const handleVisibilityChange = () => {
      if (cancelled) return;
      if (document.hidden) {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
      } else {
        scheduleNext(0);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    scheduleNext(1500);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isArmed]);

  useEffect(() => {
    if (!isRecording) {
      setSessionSeconds(0);
      return;
    }
    const clockInterval = window.setInterval(() => {
      setSessionSeconds((s) => s + 1);
    }, 1000);
    return () => {
      window.clearInterval(clockInterval);
    };
  }, [isRecording]);

  useEffect(() => {
    if (!isManualRecording) {
      setManualRecSeconds(0);
      return;
    }
    const clockInterval = window.setInterval(() => {
      setManualRecSeconds((s) => s + 1);
    }, 1000);
    return () => {
      window.clearInterval(clockInterval);
    };
  }, [isManualRecording]);

  const handleSaveReplayClip = useCallback(
    async (customDurationSec?: number) => {
      if (isSavingClipRef.current) return;
      isSavingClipRef.current = true;
      setIsSavingClip(true);
      const durationToSave =
        customDurationSec ?? settings.replay_buffer_seconds;
      try {
        const record = await saveReplayClip(durationToSave);
        const item = clipRecordToItem(record);
        setClips((prev) => [item, ...prev.filter((c) => c.id !== item.id)]);
        setSelectedClipId(item.id);
        const status = await fetchCaptureStatus();
        if (status) setCaptureStatus(status);
        const stats = await fetchStorageStats();
        if (stats) {
          setStorageStats(stats);
          setUsedGb(Number((stats.used_bytes / 1_073_741_824).toFixed(1)));
        }
        pushToast(`Clip gespeichert (${durationToSave}s): "${item.title}"`, "success");
      } catch (err) {
        pushToast(formatErrorMessage(err), "warning");
      } finally {
        isSavingClipRef.current = false;
        setIsSavingClip(false);
      }
    },
    [pushToast, settings.replay_buffer_seconds],
  );

  const handleToggleArmed = useCallback(async () => {
    if (isTogglingReplayRef.current) return;
    isTogglingReplayRef.current = true;
    setIsTogglingReplay(true);
    captureStatusGenRef.current += 1;
    try {
      if (isArmed) {
        const status = await stopReplayBuffer();
        captureStatusGenRef.current += 1;
        setCaptureStatus(status);
        setIsArmed(status.is_armed);
        setIsRecording(status.is_recording);
        if (!status.is_armed) {
          pushToast("Replay-Buffer beendet.", "info");
        } else {
          pushToast("Replay-Buffer läuft weiterhin.", "warning");
        }
        return;
      }

      const status = await startReplayBuffer();
      captureStatusGenRef.current += 1;
      setCaptureStatus(status);
      setIsArmed(status.is_armed);
      setIsRecording(status.is_recording);
      pushToast(
        `Replay-Buffer gestartet (${settings.hotkey || "F8"} zum Clippen)`,
        "success",
      );
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
      try {
        const actualStatus = await fetchCaptureStatus();
        if (actualStatus) {
          captureStatusGenRef.current += 1;
          setCaptureStatus(actualStatus);
          setIsArmed(actualStatus.is_armed);
          setIsRecording(actualStatus.is_recording);
        }
      } catch {
        // Preserve current UI state if backend status re-query also fails
      }
    } finally {
      isTogglingReplayRef.current = false;
      setIsTogglingReplay(false);
    }
  }, [isArmed, pushToast, settings.hotkey]);

  const handleToggleManualRecording = useCallback(async () => {
    if (isTogglingManualRecRef.current) return;
    isTogglingManualRecRef.current = true;
    setIsTogglingManualRec(true);
    try {
      if (isManualRecording) {
        const record = await stopManualRecording();
        setIsManualRecording(false);
        const item = clipRecordToItem(record);
        setClips((prev) => [item, ...prev.filter((c) => c.id !== item.id)]);
        setSelectedClipId(item.id);
        const stats = await fetchStorageStats();
        if (stats) {
          setStorageStats(stats);
          setUsedGb(Number((stats.used_bytes / 1_073_741_824).toFixed(1)));
        }
        pushToast(`Aufnahme gespeichert: "${item.title}"`, "success");
        return;
      }

      const status = await startManualRecording();
      setIsManualRecording(status.is_recording);
      pushToast("Durchgehende Bildschirmaufnahme gestartet!", "success");
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    } finally {
      isTogglingManualRecRef.current = false;
      setIsTogglingManualRec(false);
    }
  }, [isManualRecording, pushToast]);

  const handleTakeScreenshot = useCallback(async () => {
    if (isTakingScreenshotRef.current) return;
    isTakingScreenshotRef.current = true;
    setIsTakingScreenshot(true);
    try {
      const res = await take4kScreenshot();
      void fetchScreenshots()
        .then((rows) => setScreenshots(rows.map(screenshotRecordToItem)))
        .catch(() => {});
      pushToast(
        res.copied_to_clipboard
          ? `4K Screenshot in Zwischenablage kopiert (${res.file_name})`
          : `4K Screenshot gespeichert (${res.file_name})`,
        "success",
      );
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    } finally {
      isTakingScreenshotRef.current = false;
      setIsTakingScreenshot(false);
    }
  }, [pushToast]);

  const handleDeleteScreenshot = useCallback(
    async (shot: ScreenshotItem) => {
      const lockKey = `screenshot:${shot.id}`;
      if (deletingIdsRef.current.has(lockKey)) return;
      deletingIdsRef.current.add(lockKey);
      try {
        await deleteScreenshotFile(shot.filePath);
        setScreenshots((prev) => prev.filter((s) => s.id !== shot.id));
        pushToast(`Screenshot gelöscht: ${shot.fileName}`, "info");
      } catch (err) {
        pushToast(formatErrorMessage(err), "warning");
      } finally {
        deletingIdsRef.current.delete(lockKey);
      }
    },
    [pushToast],
  );

  const handleToggleMicMute = useCallback(async () => {
    try {
      const status = await toggleMicMute();
      setCaptureStatus(status);
      pushToast(
        status.is_mic_muted
          ? "Mikrofon stummgeschaltet (Aufnahme)"
          : "Mikrofon wieder aktiv (Aufnahme)",
        "info",
      );
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    }
  }, [pushToast]);

  const handleAddBookmark = useCallback(async () => {
    const ts = await triggerAddBookmark();
    if (ts !== null) {
      pushToast("Lesezeichen gesetzt · wird im Clip markiert", "success");
    }
  }, [pushToast]);

  const hotkeyHandlersRef = useRef({
    saveClip: handleSaveReplayClip,
    toggleReplayBuffer: handleToggleArmed,
    toggleMicMute: handleToggleMicMute,
    toggleManualRecording: handleToggleManualRecording,
    takeScreenshot: handleTakeScreenshot,
    addBookmark: handleAddBookmark,
  });

  useEffect(() => {
    hotkeyHandlersRef.current = {
      saveClip: handleSaveReplayClip,
      toggleReplayBuffer: handleToggleArmed,
      toggleMicMute: handleToggleMicMute,
      toggleManualRecording: handleToggleManualRecording,
      takeScreenshot: handleTakeScreenshot,
      addBookmark: handleAddBookmark,
    };
  }, [
    handleSaveReplayClip,
    handleToggleArmed,
    handleToggleManualRecording,
    handleToggleMicMute,
    handleTakeScreenshot,
    handleAddBookmark,
  ]);

  // Native Windows global hotkeys (work even while fullscreen games have focus)
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    void onGlobalHotkey((action) => {
      if (!active) return;
      if (action === "save_clip") {
        void hotkeyHandlersRef.current.saveClip();
      } else if (action.startsWith("save_clip:")) {
        const secs = Number(action.slice("save_clip:".length));
        void hotkeyHandlersRef.current.saveClip(
          Number.isFinite(secs) && secs > 0 ? secs : undefined,
        );
      } else if (action === "toggle_desktop_capture") {
        void hotkeyHandlersRef.current.toggleReplayBuffer();
      } else if (action === "toggle_mic_mute") {
        void hotkeyHandlersRef.current.toggleMicMute();
      } else if (action === "toggle_manual_recording") {
        void hotkeyHandlersRef.current.toggleManualRecording();
      } else if (action === "take_screenshot") {
        void hotkeyHandlersRef.current.takeScreenshot();
      } else if (action === "add_bookmark") {
        void hotkeyHandlersRef.current.addBookmark();
      }
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  const selectedClip = useMemo(
    () => clips.find((c) => c.id === selectedClipId) ?? clips[0] ?? null,
    [clips, selectedClipId],
  );
  const previewClip = useMemo(
    () =>
      previewClipId
        ? (clips.find((c) => c.id === previewClipId) ?? null)
        : null,
    [clips, previewClipId],
  );

  const selectedClipIndex = useMemo(
    () => (selectedClip ? clips.findIndex((c) => c.id === selectedClip.id) : -1),
    [clips, selectedClip],
  );

  const activeMonitor = useMemo(() => {
    if (monitors.length === 0) return null;
    return (
      monitors.find(
        (m) =>
          settings.selected_monitor_id && m.id === settings.selected_monitor_id,
      ) ??
      monitors.find((m) => m.is_primary) ??
      monitors[0]
    );
  }, [monitors, settings.selected_monitor_id]);

  const filteredClips = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return clips.filter((clip) => {
      if (filter === "gaming" && clip.category !== "gaming") return false;
      if (filter === "desktop" && clip.category !== "desktop") return false;
      if (filter === "favorites" && !clip.isFavorite) return false;

      if (!query) return true;
      return (
        clip.title.toLowerCase().includes(query) ||
        clip.game.toLowerCase().includes(query)
      );
    });
  }, [clips, filter, searchQuery]);

  const { days: streakDays, currentStreak } = useMemo(
    () => computeWeeklyStreak(clips.map((c) => c.createdAtMs)),
    [clips],
  );

  const lastClipLabel = useMemo(() => {
    if (clips.length === 0) return null;
    const latest = Math.max(...clips.map((c) => c.createdAtMs));
    return formatRelativeTime(latest).toLowerCase();
  }, [clips]);

  const handleOpenFolder = async () => {
    const res = await openClipsFolderInExplorer();
    if (res.ok) {
      pushToast(
        `Ordner geöffnet: ${res.path ?? settings.clips_folder}`,
        "info",
      );
    } else {
      pushToast(
        "Ordner öffnen ist in der installierten Desktop-App verfügbar.",
        "info",
      );
    }
  };

  const handleCleanup = async () => {
    if (isCleaningRef.current) return;
    isCleaningRef.current = true;
    try {
      const result = await cleanupOldClips();
      if (result.deleted_count === 0) {
        pushToast(
          `Keine abgelaufenen Clips (> ${settings.auto_delete_days} Tage) gefunden.`,
          "info",
        );
      } else {
        const freedMb = (result.freed_bytes / (1024 * 1024)).toFixed(1);
        await refreshLibrary();
        pushToast(
          `${result.deleted_count} alte Clips entfernt (${freedMb} MB freigegeben).`,
          "success",
        );
      }
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    } finally {
      isCleaningRef.current = false;
    }
  };

  const handleToggleFavorite = async (clipId: string) => {
    const target = clips.find((c) => c.id === clipId);
    if (!target) return;
    const prevFavorite = target.isFavorite;
    const nextFavorite = !prevFavorite;

    setClips((prev) =>
      prev.map((c) =>
        c.id === clipId ? { ...c, isFavorite: nextFavorite } : c,
      ),
    );

    if (target.filePath) {
      try {
        await updateClipMetadata({
          file_path: target.filePath,
          is_favorite: nextFavorite,
        });
      } catch (err) {
        setClips((prev) =>
          prev.map((c) =>
            c.id === clipId ? { ...c, isFavorite: prevFavorite } : c,
          ),
        );
        pushToast(formatErrorMessage(err), "warning");
      }
    }
  };

  const handleShareClip = async (clip: ClipItem) => {
    if (clip.filePath) {
      const copied = await copyFileToClipboard(clip.filePath);
      if (copied) {
        pushToast(
          `Clip in Zwischenablage kopiert (Strg+V in Discord): "${clip.title}"`,
          "success",
        );
        return;
      }
    }
    const shareText = clip.filePath ?? clip.title;
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(shareText).catch(() => {});
    }
    pushToast(`Pfad kopiert: "${clip.title}"`, "success");
  };

  const handleRevealFilePath = async (filePath: string) => {
    const ok = await revealFileInExplorer(filePath);
    if (!ok) {
      pushToast("Datei konnte nicht im Explorer angezeigt werden.", "warning");
    }
  };

  const handleDeleteClip = async (clipId: string) => {
    const lockKey = `clip:${clipId}`;
    if (deletingIdsRef.current.has(lockKey)) return;
    const target = clipsRef.current.find((c) => c.id === clipId);
    if (!target) return;

    deletingIdsRef.current.add(lockKey);
    try {
      if (target.filePath) {
        await deleteClipFile(target.filePath);
        await refreshLibrary();
        pushToast(`Clip gelöscht: "${target.title}"`, "info");
        return;
      }

      if (target.videoUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(target.videoUrl);
        blobUrlsRef.current.delete(target.videoUrl);
      }

      const nextClips = clipsRef.current.filter((c) => c.id !== clipId);
      clipsRef.current = nextClips;
      setClips(nextClips);
      setSelectedClipId((currentId) =>
        currentId === clipId ? (nextClips[0]?.id ?? null) : currentId,
      );
      pushToast("Clip aus der Ansicht entfernt.", "info");
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    } finally {
      deletingIdsRef.current.delete(lockKey);
    }
  };

  const handleSaveClipDetails = async (
    clipId: string,
    patch: Omit<UpdateClipMetadataRequest, "file_path">,
  ) => {
    const target = clipsRef.current.find((c) => c.id === clipId);
    setClips((prev) =>
      prev.map((c) => {
        if (c.id !== clipId) return c;
        return {
          ...c,
          title: patch.title ?? c.title,
          game: patch.game ?? c.game,
          isFavorite: patch.is_favorite ?? c.isFavorite,
          trimStartSec: patch.trim_start_sec ?? c.trimStartSec,
          trimEndSec: patch.trim_end_sec ?? c.trimEndSec,
          description: patch.description ?? c.description,
          aspectRatio: patch.aspect_ratio ?? c.aspectRatio,
          gameVolumePct: patch.game_volume_pct ?? c.gameVolumePct,
          chatVolumePct: patch.chat_volume_pct ?? c.chatVolumePct,
          micVolumePct: patch.mic_volume_pct ?? c.micVolumePct,
          gameMuted: patch.game_muted ?? c.gameMuted,
          chatMuted: patch.chat_muted ?? c.chatMuted,
          micMuted: patch.mic_muted ?? c.micMuted,
          trackVolumes: patch.track_volumes ?? c.trackVolumes,
          trackMutes: patch.track_mutes ?? c.trackMutes,
        };
      }),
    );

    if (target?.filePath) {
      try {
        await updateClipMetadata({
          file_path: target.filePath,
          ...patch,
        });
        if (patch.title !== undefined || patch.description !== undefined) {
          pushToast("Clip-Änderungen gespeichert.", "success");
        }
      } catch (err) {
        setClips((prev) =>
          prev.map((c) => (c.id === clipId ? target : c)),
        );
        pushToast(formatErrorMessage(err), "warning");
      }
    }
  };

  const handleCaptureSnapshot = async (
    clip: ClipItem,
    timestampSec: number,
  ) => {
    if (!clip.filePath) {
      pushToast(
        "Snapshots benötigen eine lokale Clip-Datei in der Desktop-App.",
        "warning",
      );
      return;
    }
    try {
      const outPath = await captureFrameSnapshot(clip.filePath, timestampSec);
      pushToast(`Snapshot gespeichert: ${outPath}`, "success");
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    }
  };

  const handleExportClip = async (
    clip: ClipItem,
    preset: TrimExportRequest["preset"],
    params: StudioExportParams,
    timelinePayload?: TimelineExportPayload,
    replaceOriginal = false,
  ): Promise<ExportResult | null> => {
    if (isExportingRef.current) return null;
    isExportingRef.current = true;
    try {
      const maybeDeleteOriginal = async (
        outputPath: string,
      ): Promise<boolean> => {
        if (!replaceOriginal || !clip.filePath || outputPath === clip.filePath) {
          return false;
        }
        try {
          await deleteClipFile(clip.filePath);
          return true;
        } catch (err) {
          pushToast(
            `Original-Clip konnte nicht gelöscht werden: ${formatErrorMessage(err)}`,
            "warning",
          );
          return false;
        }
      };

      if (timelinePayload) {
        const result = await exportTimelineProject(timelinePayload);
        const replaced = await maybeDeleteOriginal(result.output_path);
        const copied = await copyFileToClipboard(result.output_path);
        await refreshLibrary();
        const exportMsg = replaced
          ? `Export abgeschlossen (Original ersetzt): ${result.file_name}`
          : copied
            ? `Export fertig & in Zwischenablage (Strg+V in Discord): ${result.file_name}`
            : `Export abgeschlossen: ${result.file_name}`;
        pushToast(exportMsg, "success", {
          label: "Im Ordner anzeigen",
          onClick: () => void handleRevealFilePath(result.output_path),
        });
        return result;
      }

      if (!clip.filePath) {
        pushToast(
          "FFmpeg-Export erfordert eine lokale Clip-Datei in der Desktop-App.",
          "warning",
        );
        return null;
      }

      const result = await trimAndExportClip({
        file_path: clip.filePath,
        start_sec: params.startSec,
        end_sec: Math.max(params.startSec + 0.2, params.endSec),
        preset,
        aspect_ratio: params.aspectRatio,
        game_volume_pct: params.gameVolumePct,
        game_muted: params.gameMuted,
        chat_volume_pct: params.chatVolumePct,
        chat_muted: params.chatMuted,
        mic_volume_pct: params.micVolumePct,
        mic_muted: params.micMuted,
        track_volumes: params.trackVolumes,
        track_mutes: params.trackMutes,
        segments: params.segments,
        text_overlays: params.textOverlays,
        filter_preset: params.filterPreset,
        brightness: params.brightness,
        contrast: params.contrast,
        saturation: params.saturation,
        speed: params.speed,
        fade_in_sec: params.fadeInSec,
        fade_out_sec: params.fadeOutSec,
        zoom_pct: params.zoomPct,
        flip_h: params.flipH,
      });
      const replaced = await maybeDeleteOriginal(result.output_path);
      const copied = await copyFileToClipboard(result.output_path);
      await refreshLibrary();
      const exportMsg = replaced
        ? `Export abgeschlossen (Original ersetzt): ${result.file_name}`
        : copied
          ? `Export fertig & in Zwischenablage (Strg+V in Discord): ${result.file_name}`
          : `Export abgeschlossen: ${result.file_name}`;
      pushToast(exportMsg, "success", {
        label: "Im Ordner anzeigen",
        onClick: () => void handleRevealFilePath(result.output_path),
      });
      return result;
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
      return null;
    } finally {
      isExportingRef.current = false;
    }
  };

  const handleImportDesktopFiles = useCallback(async (): Promise<ClipItem[]> => {
    if (!isTauri()) {
      fileInputRef.current?.click();
      return [];
    }
    try {
      const infos = await pickMediaFiles();
      if (infos.length === 0) return [];

      const created: ClipItem[] = infos.map((info, idx) => {
        const cleanTitle = info.file_name.replace(/\.[^/.]+$/, "");
        const resolution =
          info.width > 0 && info.height > 0
            ? `${info.width}x${info.height}`
            : "-";
        const assetUrl = toAssetUrl(info.file_path);
        const safeDuration =
          Number.isFinite(info.duration_sec) && info.duration_sec > 0
            ? info.duration_sec
            : 0.1;
        return {
          id: `import-${Date.now()}-${idx}`,
          game: "Importierte Medien",
          gameColor: "desktop",
          title: cleanTitle,
          category: "desktop",
          durationSec: Math.max(0.1, safeDuration),
          trimStartSec: 0,
          trimEndSec: Math.max(0.1, safeDuration),
          resolution,
          fps: info.fps > 0 ? info.fps : 60,
          sizeMb: 1,
          createdAtMs: Date.now(),
          isFavorite: false,
          badges: [{ label: "Import", tone: "desktop" }],
          filePath: info.file_path,
          videoUrl: assetUrl,
          audioTracks: info.audio_tracks,
          audioTrackRoles: info.audio_track_roles ?? [],
          description: "",
          aspectRatio: "original",
          gameVolumePct: 100,
          chatVolumePct: 100,
          micVolumePct: 100,
          gameMuted: false,
          chatMuted: false,
          micMuted: false,
          trackVolumes: {},
          trackMutes: {},
        };
      });

      const videoClips = created.filter((c) =>
        /\.(mp4|mkv|webm|mov)$/i.test(c.filePath ?? ""),
      );
      if (videoClips.length > 0) {
        const videoIds = new Set(videoClips.map((c) => c.id));
        setClips((prev) => [
          ...videoClips,
          ...prev.filter((c) => !videoIds.has(c.id)),
        ]);
      }
      pushToast(`${created.length} Mediendatei(en) importiert.`, "success");
      return created;
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
      return [];
    }
  }, [pushToast]);

  const handleTriggerImport = useCallback(() => {
    if (isTauri()) {
      void handleImportDesktopFiles();
      return;
    }
    fileInputRef.current?.click();
  }, [handleImportDesktopFiles]);

  const handleOpenEditor = (clip: ClipItem) => {
    setPreviewClipId(null);
    setSelectedClipId(clip.id);
    setActiveTab("editor");
  };

  const handleImportFile = (e: ChangeEvent<HTMLInputElement>) => {
    if (isTauri()) {
      e.target.value = "";
      void handleImportDesktopFiles();
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;

    const url = URL.createObjectURL(file);
    blobUrlsRef.current.add(url);
    const sizeMb = Math.max(1, Math.round(file.size / (1024 * 1024)));
    const cleanTitle = file.name.replace(/\.[^/.]+$/, "");
    const clipId = `import-${Date.now()}`;

    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.src = url;
    let settled = false;
    probe.onerror = () => {
      if (settled) return;
      settled = true;
      probe.removeAttribute("src");
      URL.revokeObjectURL(url);
      blobUrlsRef.current.delete(url);
      pushToast("Videodatei konnte nicht geladen werden.", "warning");
    };
    probe.onloadedmetadata = () => {
      if (settled) return;
      settled = true;
      const rawDuration =
        Number.isFinite(probe.duration) && probe.duration > 0
          ? probe.duration
          : 0;
      const durationSec = Math.max(1, Math.round(rawDuration * 10) / 10);
      const resolution =
        probe.videoHeight > 0 ? `${probe.videoHeight}p` : "-";
      probe.removeAttribute("src");

      const imported: ClipItem = {
        id: clipId,
        game: "Importiertes Video",
        gameColor: "desktop",
        title: cleanTitle,
        category: "desktop",
        durationSec,
        trimStartSec: 0,
        trimEndSec: durationSec,
        resolution,
        fps: 60,
        sizeMb,
        createdAtMs: file.lastModified || Date.now(),
        isFavorite: false,
        badges: [{ label: "Import", tone: "desktop" }],
        videoUrl: url,
        audioTrackRoles: [],
        description: "",
        aspectRatio: "original",
        gameVolumePct: 100,
        chatVolumePct: 100,
        micVolumePct: 100,
        gameMuted: false,
        chatMuted: false,
        micMuted: false,
        trackVolumes: {},
        trackMutes: {},
      };

      setClips((prev) => [
        imported,
        ...prev.filter((c) => c.id !== imported.id),
      ]);
      setSelectedClipId(imported.id);
      pushToast(`Video importiert: "${cleanTitle}"`, "success");
    };

    e.target.value = "";
  };

  const handleSaveSettings = async (next: ClipmaidSettings) => {
    if (isSavingSettingsRef.current) return;
    isSavingSettingsRef.current = true;
    const prevFolder = settings.clips_folder;
    try {
      const saved = await persistSettings(next);
      setSettings(saved);
      captureStatusGenRef.current += 1;
      const status = await fetchCaptureStatus();
      if (status) {
        captureStatusGenRef.current += 1;
        setCaptureStatus(status);
        setIsArmed(status.is_armed);
        setIsRecording(status.is_recording);
      }
      await refreshLibrary();
      if (
        prevFolder &&
        saved.clips_folder &&
        prevFolder.replace(/\\/g, "/").toLowerCase() !==
          saved.clips_folder.replace(/\\/g, "/").toLowerCase()
      ) {
        pushToast(
          `Speicherort geändert & Dateien nach "${saved.clips_folder}" verschoben.`,
          "success",
        );
      } else {
        pushToast("Einstellungen gespeichert.", "success");
      }
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    } finally {
      isSavingSettingsRef.current = false;
    }
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-paper text-ink">
      {/* Hidden file input for local video import */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,video/x-matroska,video/*"
        onChange={handleImportFile}
        className="hidden"
      />

      {/* Left vertical icon rail */}
      <Sidebar activeTab={activeTab} onSelectTab={setActiveTab} />

      {/* Right side: TopBar + Body */}
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          captureStatus={captureStatus}
          isArmed={isArmed}
          isTogglingReplay={isTogglingReplay}
          onToggleArmed={() => void handleToggleArmed()}
          isManualRecording={isManualRecording}
          isTogglingManualRec={isTogglingManualRec}
          manualRecSeconds={manualRecSeconds}
          onToggleManualRecording={() => void handleToggleManualRecording()}
          isTakingScreenshot={isTakingScreenshot}
          onTakeScreenshot={() => void handleTakeScreenshot()}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          showRightPanel={showRightPanel}
          onToggleRightPanel={() => setShowRightPanel((v) => !v)}
          updateInfo={updateInfo}
          onOpenUpdate={(url) => void openReleaseUrl(url)}
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {activeTab === "dashboard" && (
            <main className="flex-1 overflow-y-auto p-5">
              {/* Top Hero + Storage Bento Row */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.68fr_1fr]">
                <LiveSessionHero
                  isArmed={isArmed}
                  isRecording={isRecording}
                  isTogglingReplay={isTogglingReplay}
                  captureStatus={captureStatus}
                  monitors={monitors}
                  activeMonitor={activeMonitor}
                  sessionSeconds={sessionSeconds}
                  sessionClipsCount={
                    captureStatus?.session_clips_count ?? clips.length
                  }
                  lastClipLabel={lastClipLabel}
                  settings={settings}
                  isSavingClip={isSavingClip}
                  isManualRecording={isManualRecording}
                  isTogglingManualRec={isTogglingManualRec}
                  manualRecSeconds={manualRecSeconds}
                  isTakingScreenshot={isTakingScreenshot}
                  onToggleArmed={() => void handleToggleArmed()}
                  onToggleManualRecording={() =>
                    void handleToggleManualRecording()
                  }
                  onTakeScreenshot={() => void handleTakeScreenshot()}
                  onSelectMonitor={(monitorId) =>
                    void handleSaveSettings({
                      ...settings,
                      selected_monitor_id: monitorId,
                    })
                  }
                  onSaveReplayClip={(durSec) =>
                    void handleSaveReplayClip(durSec)
                  }
                />

                <StorageCard
                  settings={settings}
                  usedGb={usedGb}
                  storageStats={storageStats}
                  onOpenFolder={() => void handleOpenFolder()}
                  onCleanup={() => void handleCleanup()}
                />
              </div>

              {/* Recent Clips Section */}
              <section className="mt-6">
                <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <h2 className="min-w-0 break-words text-[15px] font-medium text-ink">
                      Kürzliche Clips
                    </h2>
                    <span className="rounded-lg border border-rule bg-paper-2 px-2 py-0.5 text-xs font-medium tabular-nums text-ink-2">
                      {clips.length}
                    </span>
                  </div>

                  {/* Filter pills */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "all", label: "Alle" },
                        { id: "gaming", label: "Gaming" },
                        { id: "desktop", label: "Desktop" },
                        { id: "favorites", label: "Favoriten" },
                      ] as const
                    ).map((item) => {
                      const active = filter === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setFilter(item.id)}
                          className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-xs font-medium transition-colors ${
                            active
                              ? "bg-accent text-accent-ink"
                              : "border border-rule-2 bg-paper-2 text-muted hover:bg-paper-3 hover:text-ink"
                          }`}
                        >
                          {item.id === "favorites" && (
                            <Star
                              aria-hidden="true"
                              className={`h-3 w-3 ${
                                active
                                  ? "fill-accent-ink text-accent-ink"
                                  : "fill-warning text-warning"
                              }`}
                            />
                          )}
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Clips Grid + Import Card */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[repeat(3,minmax(0,1fr))]">
                  {isLoadingClips && clips.length === 0
                    ? Array.from({ length: 3 }).map((_, idx) => (
                        <div
                          key={`clip-skeleton-${idx}`}
                          aria-hidden="true"
                          className="flex flex-col overflow-hidden rounded-2xl border border-rule bg-paper-2"
                        >
                          <div className="aspect-video w-full animate-pulse bg-paper-3" />
                          <div className="space-y-2 p-3">
                            <div className="h-3.5 w-3/4 animate-pulse bg-paper-3" />
                            <div className="h-3 w-1/2 animate-pulse bg-paper-3" />
                          </div>
                        </div>
                      ))
                    : filteredClips.map((clip) => (
                        <ClipCard
                          key={clip.id}
                          clip={clip}
                          isSelected={clip.id === selectedClip?.id}
                          onSelect={(c) => {
                            setSelectedClipId(c.id);
                            setPreviewClipId(c.id);
                          }}
                          onOpenEditor={handleOpenEditor}
                          onToggleFavorite={(id) => void handleToggleFavorite(id)}
                          onShare={handleShareClip}
                          onDelete={(id) => void handleDeleteClip(id)}
                          onRevealFile={(c) =>
                            c.filePath ? void handleRevealFilePath(c.filePath) : undefined
                          }
                        />
                      ))}

                  {/* Import Video Card */}
                  <button
                    type="button"
                    onClick={handleTriggerImport}
                    className="nowrap-btn group flex min-h-[248px] flex-col items-center justify-center gap-2.5 whitespace-nowrap rounded-2xl border border-dashed border-rule-2 bg-paper-2 p-6 text-muted transition-colors hover:border-accent hover:bg-paper-3 hover:text-ink"
                  >
                    <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-rule bg-paper-3 text-muted transition-colors group-hover:border-accent group-hover:text-accent">
                      <Upload className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <span className="whitespace-nowrap text-xs font-medium">
                      Video importieren
                    </span>
                    <span className="text-xs text-muted">
                      MP4, MKV, WebM oder MOV
                    </span>
                  </button>
                </div>
              </section>
            </main>
          )}

          {activeTab === "library" && (
            <LibraryView
              clips={clips}
              screenshots={screenshots}
              isLoading={isLoadingClips}
              selectedClipId={selectedClip?.id ?? null}
              onSelectClip={(c) => {
                setSelectedClipId(c.id);
                setPreviewClipId(c.id);
              }}
              onOpenEditor={handleOpenEditor}
              onToggleFavorite={(id) => void handleToggleFavorite(id)}
              onShare={handleShareClip}
              onDelete={(id) => void handleDeleteClip(id)}
              onRevealFile={(c) =>
                c.filePath ? void handleRevealFilePath(c.filePath) : undefined
              }
              onDeleteScreenshot={(s) => void handleDeleteScreenshot(s)}
              onRevealScreenshot={(s) =>
                s.filePath ? void handleRevealFilePath(s.filePath) : undefined
              }
              onTriggerImport={handleTriggerImport}
            />
          )}

          {activeTab === "editor" && (
            <EditorView
              clip={selectedClip}
              libraryClips={clips}
              hasPrev={selectedClipIndex > 0}
              hasNext={
                selectedClipIndex >= 0 && selectedClipIndex < clips.length - 1
              }
              onPrevClip={() => {
                if (selectedClipIndex > 0) {
                  setSelectedClipId(clips[selectedClipIndex - 1].id);
                }
              }}
              onNextClip={() => {
                if (
                  selectedClipIndex >= 0 &&
                  selectedClipIndex < clips.length - 1
                ) {
                  setSelectedClipId(clips[selectedClipIndex + 1].id);
                }
              }}
              onBack={() => setActiveTab("dashboard")}
              onTriggerImport={handleTriggerImport}
              onImportDesktopFiles={handleImportDesktopFiles}
              onSaveClipDetails={(id, patch) =>
                void handleSaveClipDetails(id, patch)
              }
              onCaptureSnapshot={handleCaptureSnapshot}
              onRevealFile={(path) => void handleRevealFilePath(path)}
              onExport={handleExportClip}
            />
          )}

          {activeTab === "settings" && (
            <SettingsView
              settings={settings}
              appInfo={appInfo}
              monitors={monitors}
              monitorPreviewVersion={monitorPreviewVersion}
              audioDevices={audioDevices}
              audioSessions={audioSessions}
              drives={drives}
              storageStats={storageStats}
              isRefreshingMonitors={isRefreshingMonitors}
              onRefreshMonitors={() => void refreshMonitors(true)}
              onRefreshAudio={() => void refreshAudio()}
              onRefreshAudioSessions={() => void refreshAudioSessions()}
              onRefreshDrives={() => void refreshDrives()}
              onPickClipsFolder={pickClipsFolder}
              onPickCustomSound={pickCustomSoundFile}
              onTestOverlay={() => void testNotificationOverlay()}
              onSave={(next) => void handleSaveSettings(next)}
            />
          )}

          {/* Right Sidebar: Streak + Preview + Friends (hidden in Editor to give full Trimmer space) */}
          {showRightPanel && activeTab !== "editor" && (
            <RightPanel
              selectedClip={selectedClip}
              streakDays={streakDays}
              currentStreak={currentStreak}
              onOpenEditor={handleOpenEditor}
            />
          )}
        </div>
      </div>

      {previewClip && (
        <ClipPreviewModal
          clip={previewClip}
          onClose={() => setPreviewClipId(null)}
          onOpenEditor={handleOpenEditor}
          onRevealFile={(c) =>
            c.filePath ? void handleRevealFilePath(c.filePath) : undefined
          }
        />
      )}

      {/* Subtle Toast Banner */}
      {toast && (
        <div
          key={toast.id}
          className="fixed right-5 bottom-5 z-50 flex items-center gap-2.5 rounded-2xl border border-rule-2 bg-paper-3 px-4 py-2.5 text-xs font-medium text-ink shadow-card"
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 rounded-full ${
              toast.tone === "success"
                ? "bg-success"
                : toast.tone === "warning"
                  ? "bg-warning"
                  : "bg-accent"
            }`}
          />
          <span>{toast.text}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              onClick={() => {
                toast.onAction?.();
                setToast(null);
              }}
              className="shrink-0 rounded-lg border border-rule-2 bg-paper-2 px-2.5 py-1 text-[11px] font-semibold text-ink transition-colors hover:bg-paper"
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
