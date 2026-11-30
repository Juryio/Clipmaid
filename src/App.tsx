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
import { EditorView } from "./components/EditorView";
import { LibraryView } from "./components/LibraryView";
import { LiveSessionHero } from "./components/LiveSessionHero";
import { RightPanel } from "./components/RightPanel";
import { SettingsView } from "./components/SettingsView";
import { Sidebar } from "./components/Sidebar";
import { StorageCard } from "./components/StorageCard";
import { TopBar } from "./components/TopBar";
import {
  cleanupOldClips,
  deleteClipFile,
  fetchAppInfo,
  fetchCaptureStatus,
  fetchClips,
  fetchSettings,
  fetchStorageStats,
  openClipsFolderInExplorer,
  persistSettings,
  revealFileInExplorer,
  saveReplayClip,
  startReplayBuffer,
  stopReplayBuffer,
  toAssetUrl,
  trimAndExportClip,
  updateClipMetadata,
} from "./services/tauriBridge";
import type {
  AppInfo,
  CaptureStatus,
  ClipBadge,
  ClipFilter,
  ClipItem,
  ClipmaidSettings,
  ClipRecord,
  ExportResult,
  FriendItem,
  NavTab,
  ToastMessage,
  TrimExportRequest,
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
  if (lower.includes("export") || lower.includes("desktop") || lower.includes("import")) {
    return "desktop";
  }
  return "default";
}

function clipRecordToItem(record: ClipRecord): ClipItem {
  return {
    id: record.id,
    game: record.game,
    gameColor: record.category === "desktop" ? "#94a3b8" : "#a78bfa",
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
  const [settings, setSettings] = useState<ClipmaidSettings>(DEFAULT_SETTINGS);
  const [clips, setClips] = useState<ClipItem[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ClipFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [captureStatus, setCaptureStatus] = useState<CaptureStatus | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [isSavingClip, setIsSavingClip] = useState(false);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [usedGb, setUsedGb] = useState(0);
  const [showRightPanel, setShowRightPanel] = useState(true);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const friends: FriendItem[] = [];
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const pushToast = useCallback(
    (text: string, tone: ToastMessage["tone"] = "info") => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ id: Date.now(), text, tone });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, 3600);
    },
    [],
  );

  const refreshLibrary = useCallback(async () => {
    const [records, stats] = await Promise.all([
      fetchClips(),
      fetchStorageStats(),
    ]);
    const items = records.map(clipRecordToItem);
    setClips((prev) => {
      // Preserve session-only browser-imported clips if running outside Tauri
      const localUrls = prev.filter((c) => !c.filePath && c.videoUrl);
      const merged = [...items, ...localUrls];
      setSelectedClipId((currentId) => {
        if (currentId && merged.some((c) => c.id === currentId)) {
          return currentId;
        }
        return merged[0]?.id ?? null;
      });
      return merged;
    });
    if (stats) {
      setUsedGb(Number((stats.used_bytes / 1_073_741_824).toFixed(1)));
    }
  }, []);

  // Load Tauri backend info, settings, capture status, storage stats, and clips on mount
  useEffect(() => {
    void fetchAppInfo().then(setAppInfo);
    void fetchSettings().then(setSettings);
    void fetchCaptureStatus().then((status) => {
      if (status) {
        setCaptureStatus(status);
        setIsRecording(status.is_recording);
      }
    });
    void refreshLibrary();
  }, [refreshLibrary]);

  // Live ticking session timer & capture status polling while recording is active
  useEffect(() => {
    if (!isRecording) {
      setSessionSeconds(0);
      return;
    }

    const clockInterval = window.setInterval(() => {
      setSessionSeconds((s) => s + 1);
    }, 1000);

    const statusInterval = window.setInterval(() => {
      void fetchCaptureStatus().then((status) => {
        if (!status) return;
        setCaptureStatus(status);
        if (!status.is_recording) {
          setIsRecording(false);
        }
      });
    }, 2000);

    return () => {
      window.clearInterval(clockInterval);
      window.clearInterval(statusInterval);
    };
  }, [isRecording]);

  const handleSaveReplayClip = useCallback(async () => {
    if (!isRecording || isSavingClip) return;
    setIsSavingClip(true);
    try {
      const record = await saveReplayClip(settings.replay_buffer_seconds);
      const item = clipRecordToItem(record);
      setClips((prev) => [item, ...prev]);
      setSelectedClipId(item.id);
      const status = await fetchCaptureStatus();
      if (status) setCaptureStatus(status);
      const stats = await fetchStorageStats();
      if (stats) {
        setUsedGb(Number((stats.used_bytes / 1_073_741_824).toFixed(1)));
      }
      pushToast(`Clip gespeichert: "${item.title}"`, "success");
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    } finally {
      setIsSavingClip(false);
    }
  }, [isRecording, isSavingClip, pushToast, settings.replay_buffer_seconds]);

  // F8 global in-app shortcut while recording is active
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F8" && isRecording) {
        e.preventDefault();
        void handleSaveReplayClip();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSaveReplayClip, isRecording]);

  const selectedClip = useMemo(
    () => clips.find((c) => c.id === selectedClipId) ?? clips[0] ?? null,
    [clips, selectedClipId],
  );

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

  const handleToggleRecording = async () => {
    if (isRecording) {
      const status = await stopReplayBuffer();
      setCaptureStatus(status);
      setIsRecording(false);
      pushToast("Aufnahme gestoppt", "info");
      return;
    }

    try {
      const status = await startReplayBuffer();
      setCaptureStatus(status);
      setIsRecording(status.is_recording);
      pushToast("Replay-Buffer gestartet (F8 zum Clippen)", "success");
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    }
  };

  const handleToggleAutoClip = async () => {
    const next = { ...settings, auto_clip_enabled: !settings.auto_clip_enabled };
    try {
      const saved = await persistSettings(next);
      setSettings(saved);
      pushToast(
        saved.auto_clip_enabled ? "Auto-Clip aktiviert" : "Auto-Clip pausiert",
        "info",
      );
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    }
  };

  const handleOpenFolder = async () => {
    const res = await openClipsFolderInExplorer();
    if (res.ok) {
      pushToast(`Ordner geöffnet: ${res.path ?? settings.clips_folder}`, "info");
    } else {
      pushToast(
        "Ordner öffnen ist in der installierten Desktop-App verfügbar.",
        "info",
      );
    }
  };

  const handleCleanup = async () => {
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
    }
  };

  const handleToggleFavorite = async (clipId: string) => {
    const target = clips.find((c) => c.id === clipId);
    if (!target) return;
    const nextFavorite = !target.isFavorite;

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
        pushToast(formatErrorMessage(err), "warning");
      }
    }
  };

  const handleShareClip = (clip: ClipItem) => {
    const shareText = clip.filePath ?? clip.title;
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(shareText).catch(() => {});
    }
    pushToast(`Pfad kopiert: "${clip.title}"`, "success");
  };

  const handleRevealFile = async (clip: ClipItem) => {
    if (!clip.filePath) return;
    const ok = await revealFileInExplorer(clip.filePath);
    if (!ok) {
      pushToast("Datei konnte nicht im Explorer angezeigt werden.", "warning");
    }
  };

  const handleDeleteClip = async (clipId: string) => {
    const target = clips.find((c) => c.id === clipId);
    if (!target) return;

    if (target.filePath) {
      try {
        await deleteClipFile(target.filePath);
        await refreshLibrary();
        pushToast(`Clip gelöscht: "${target.title}"`, "info");
      } catch (err) {
        pushToast(formatErrorMessage(err), "warning");
      }
      return;
    }

    setClips((prev) => {
      const next = prev.filter((c) => c.id !== clipId);
      if (selectedClipId === clipId) {
        setSelectedClipId(next[0]?.id ?? null);
      }
      return next;
    });
    pushToast("Clip aus der Ansicht entfernt.", "info");
  };

  const handleUpdateTrim = async (
    clipId: string,
    trimStartSec: number,
    trimEndSec: number,
  ) => {
    const target = clips.find((c) => c.id === clipId);
    setClips((prev) =>
      prev.map((c) =>
        c.id === clipId ? { ...c, trimStartSec, trimEndSec } : c,
      ),
    );

    if (target?.filePath) {
      try {
        await updateClipMetadata({
          file_path: target.filePath,
          trim_start_sec: trimStartSec,
          trim_end_sec: trimEndSec,
        });
      } catch {
        // Non-critical if user drags slider rapidly
      }
    }
  };

  const handleExportClip = async (
    clip: ClipItem,
    preset: TrimExportRequest["preset"],
    audio: { gameVolumePct: number; micVolumePct: number; micMuted: boolean },
  ): Promise<ExportResult | null> => {
    if (!clip.filePath) {
      pushToast(
        "FFmpeg-Export erfordert eine lokale Clip-Datei in der Desktop-App.",
        "warning",
      );
      return null;
    }

    try {
      const result = await trimAndExportClip({
        file_path: clip.filePath,
        start_sec: clip.trimStartSec,
        end_sec: Math.max(clip.trimStartSec + 1, clip.trimEndSec),
        preset,
        game_volume_pct: audio.gameVolumePct,
        mic_volume_pct: audio.micVolumePct,
        mic_muted: audio.micMuted,
      });
      await refreshLibrary();
      pushToast(`Export abgeschlossen: ${result.file_name}`, "success");
      return result;
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
      return null;
    }
  };

  const handleOpenEditor = (clip: ClipItem) => {
    setSelectedClipId(clip.id);
    setActiveTab("editor");
  };

  const handleImportFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const url = URL.createObjectURL(file);
    const sizeMb = Math.max(1, Math.round(file.size / (1024 * 1024)));
    const cleanTitle = file.name.replace(/\.[^/.]+$/, "");
    const clipId = `import-${Date.now()}`;

    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.src = url;
    probe.onloadedmetadata = () => {
      const durationSec = Math.max(1, Math.round(probe.duration || 0));
      const resolution =
        probe.videoHeight > 0 ? `${probe.videoHeight}p` : "—";

      const imported: ClipItem = {
        id: clipId,
        game: "Importiertes Video",
        gameColor: "#a78bfa",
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
      };

      setClips((prev) => [imported, ...prev]);
      setSelectedClipId(imported.id);
      pushToast(`Video importiert: "${cleanTitle}"`, "success");
    };

    e.target.value = "";
  };

  const handleSaveSettings = async (next: ClipmaidSettings) => {
    try {
      const saved = await persistSettings(next);
      setSettings(saved);
      await refreshLibrary();
      pushToast("Einstellungen gespeichert.", "success");
    } catch (err) {
      pushToast(formatErrorMessage(err), "warning");
    }
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#0b0c10] text-zinc-100">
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
          isRecording={isRecording}
          onToggleRecording={() => void handleToggleRecording()}
          autoClipEnabled={settings.auto_clip_enabled}
          onToggleAutoClip={() => void handleToggleAutoClip()}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          unreadNotifications={0}
          onNotificationClick={() =>
            pushToast("Keine neuen Benachrichtigungen.", "info")
          }
          onlineFriendsCount={friends.length}
          showRightPanel={showRightPanel}
          onToggleRightPanel={() => setShowRightPanel((v) => !v)}
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {activeTab === "dashboard" && (
            <main className="flex-1 overflow-y-auto p-5">
              {/* Top Hero + Storage Bento Row */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.68fr_1fr]">
                <LiveSessionHero
                  isRecording={isRecording}
                  captureStatus={captureStatus}
                  activeGameTitle={captureStatus?.active_game ?? null}
                  sessionSeconds={sessionSeconds}
                  sessionClipsCount={
                    captureStatus?.session_clips_count ?? clips.length
                  }
                  lastClipLabel={lastClipLabel}
                  settings={settings}
                  isSavingClip={isSavingClip}
                  onToggleRecording={() => void handleToggleRecording()}
                  onSaveReplayClip={() => void handleSaveReplayClip()}
                />

                <StorageCard
                  settings={settings}
                  usedGb={usedGb}
                  onOpenFolder={() => void handleOpenFolder()}
                  onCleanup={() => void handleCleanup()}
                />
              </div>

              {/* Recent Clips Section */}
              <section className="mt-6">
                <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-[15px] font-bold tracking-tight text-white">
                      Kürzliche Clips
                    </h2>
                    <span className="rounded-md bg-violet-500/15 px-2 py-0.5 text-[11px] font-semibold text-violet-300">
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
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                            active
                              ? "bg-violet-600 text-white shadow-[0_0_14px_rgba(124,58,237,0.4)]"
                              : "border border-white/[0.07] bg-[#141720] text-zinc-400 hover:border-white/[0.14] hover:text-zinc-200"
                          }`}
                        >
                          {item.id === "favorites" && (
                            <Star
                              className={`h-3 w-3 ${
                                active
                                  ? "fill-amber-300 text-amber-300"
                                  : "fill-amber-400 text-amber-400"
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
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredClips.map((clip) => (
                    <ClipCard
                      key={clip.id}
                      clip={clip}
                      isSelected={clip.id === selectedClip?.id}
                      onSelect={(c) => setSelectedClipId(c.id)}
                      onOpenEditor={handleOpenEditor}
                      onToggleFavorite={(id) => void handleToggleFavorite(id)}
                      onShare={handleShareClip}
                      onDelete={(id) => void handleDeleteClip(id)}
                      onRevealFile={(c) => void handleRevealFile(c)}
                    />
                  ))}

                  {/* Import Video Card */}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="group flex min-h-[248px] flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-white/[0.1] bg-[#11131b]/75 p-6 text-zinc-400 transition hover:border-violet-500/50 hover:bg-[#151824] hover:text-zinc-100"
                  >
                    <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/[0.08] bg-[#181b26] text-zinc-400 transition group-hover:border-violet-500/40 group-hover:text-violet-300">
                      <Upload className="h-5 w-5" />
                    </span>
                    <span className="text-xs font-semibold">
                      Video importieren
                    </span>
                    <span className="text-[11px] text-zinc-500">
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
              selectedClipId={selectedClip?.id ?? null}
              onSelectClip={(c) => setSelectedClipId(c.id)}
              onOpenEditor={handleOpenEditor}
              onToggleFavorite={(id) => void handleToggleFavorite(id)}
              onShare={handleShareClip}
              onDelete={(id) => void handleDeleteClip(id)}
              onRevealFile={(c) => void handleRevealFile(c)}
              onTriggerImport={() => fileInputRef.current?.click()}
            />
          )}

          {activeTab === "editor" && (
            <EditorView
              clip={selectedClip}
              onBack={() => setActiveTab("dashboard")}
              onTriggerImport={() => fileInputRef.current?.click()}
              onUpdateTrim={(id, start, end) =>
                void handleUpdateTrim(id, start, end)
              }
              onExport={handleExportClip}
              onRevealExport={(path) => void revealFileInExplorer(path)}
            />
          )}

          {activeTab === "settings" && (
            <SettingsView
              settings={settings}
              appInfo={appInfo}
              onSave={(next) => void handleSaveSettings(next)}
            />
          )}

          {/* Right Sidebar: Streak + Preview + Friends */}
          {showRightPanel && (
            <RightPanel
              selectedClip={selectedClip}
              streakDays={streakDays}
              currentStreak={currentStreak}
              friends={friends}
              onOpenEditor={handleOpenEditor}
              onAddFriendClick={() =>
                pushToast("Freundes-System ist noch nicht verbunden.", "info")
              }
            />
          )}
        </div>
      </div>

      {/* Subtle Toast Banner */}
      {toast && (
        <div
          key={toast.id}
          className="fixed right-5 bottom-5 z-50 flex items-center gap-2 rounded-xl border border-white/[0.1] bg-[#181b27]/95 px-4 py-2.5 text-xs font-medium text-zinc-100 shadow-2xl backdrop-blur-md"
        >
          <span
            className={`h-2 w-2 rounded-full ${
              toast.tone === "success"
                ? "bg-emerald-400"
                : toast.tone === "warning"
                  ? "bg-amber-400"
                  : "bg-violet-400"
            }`}
          />
          {toast.text}
        </div>
      )}
    </div>
  );
}
