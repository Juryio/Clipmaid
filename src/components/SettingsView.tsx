import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppWindow,
  Bell,
  Check,
  Cpu,
  Film,
  Folder,
  FolderOpen,
  HardDrive,
  Keyboard,
  Mic,
  Monitor,
  MousePointer,
  Music,
  Palette,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  Trash2,
  Type,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import { setHotkeysPaused, toAssetUrl } from "../services/tauriBridge";
import { AutoClipSettingsSection } from "./AutoClipSettingsSection";
import { formatBytesCompact } from "../utils/format";
import type {
  AppInfo,
  AudioAppSession,
  AudioDevicesSnapshot,
  ClipHotkeyPreset,
  ClipmaidSettings,
  DriveInfo,
  MonitorInfo,
  StorageStats,
} from "../types/clipmaid";

const UI_THEMES = [
  {
    id: "sand-light",
    name: "Warmes Papier",
    mode: "light",
    bg: "#f2ece2",
    card: "#fbf8f3",
    accent: "#b5744a",
  },
  {
    id: "daylight",
    name: "Sanftes Weiß",
    mode: "light",
    bg: "#f5f4f0",
    card: "#fdfcfa",
    accent: "#4b7fa1",
  },
  {
    id: "matcha-light",
    name: "Salbei & Creme",
    mode: "light",
    bg: "#eff2e9",
    card: "#f9fbf5",
    accent: "#4c7d63",
  },
  {
    id: "warm-dark",
    name: "Warmes Dunkel",
    mode: "dark",
    bg: "#26211d",
    card: "#312b25",
    accent: "#d1a371",
  },
  {
    id: "arctic",
    name: "Sanftes Schiefer (Standard)",
    mode: "dark",
    bg: "#20262d",
    card: "#2a313a",
    accent: "#88afc4",
  },
  {
    id: "amber",
    name: "Warmes Bernstein",
    mode: "dark",
    bg: "#27231d",
    card: "#322d25",
    accent: "#cfa96a",
  },
  {
    id: "midnight",
    name: "Sanfte Nacht",
    mode: "dark",
    bg: "#1f2431",
    card: "#292f3f",
    accent: "#83a9c9",
  },
  {
    id: "emerald",
    name: "Ruhiges Salbei",
    mode: "dark",
    bg: "#1d2623",
    card: "#27322e",
    accent: "#7cb49f",
  },
  {
    id: "crimson",
    name: "Sanftes Terrakotta",
    mode: "dark",
    bg: "#27201e",
    card: "#322a27",
    accent: "#c98574",
  },
  {
    id: "cyber",
    name: "Sanftes Lavendel",
    mode: "dark",
    bg: "#252028",
    card: "#302a35",
    accent: "#ba94c2",
  },
] as const;

const UI_FONTS = [
  {
    id: "modern",
    name: "Mona Sans (Modern)",
    preview: "Clean UI · 1440p",
    family: '"Mona Sans", ui-sans-serif, system-ui, sans-serif',
  },
  {
    id: "esports",
    name: "Bahnschrift (Esports)",
    preview: "PRO HUD · 120 FPS",
    family: '"Bahnschrift", "DIN Alternate", sans-serif',
  },
  {
    id: "mono",
    name: "Cascadia Mono (Code)",
    preview: "REC 00:45 · BT709",
    family: '"Cascadia Code", "Consolas", monospace',
  },
  {
    id: "geometric",
    name: "Segoe Geometric",
    preview: "Clipmaker Studio",
    family: '"Segoe UI Variable Display", "Century Gothic", sans-serif',
  },
  {
    id: "soft",
    name: "Trebuchet Soft",
    preview: "Smooth & Freundlich",
    family: '"Trebuchet MS", "Segoe UI", sans-serif',
  },
  {
    id: "editorial",
    name: "Georgia Editorial",
    preview: "Klassisch & Edel",
    family: '"Georgia", "Cambria", serif',
  },
] as const;

const UI_RADIUS_OPTIONS = [
  { id: "sharp", label: "Eckig" },
  { id: "soft", label: "Dezent" },
  { id: "rounded", label: "Abgerundet" },
  { id: "pill", label: "Extra Weich" },
] as const;

const UI_BORDER_OPTIONS = [
  { id: "subtle", label: "Dezent" },
  { id: "crisp", label: "Klar" },
  { id: "glow", label: "Akzent-Glow" },
] as const;

const UI_DENSITY_OPTIONS = [
  { id: "compact", label: "Kompakt" },
  { id: "comfortable", label: "Komfortabel" },
] as const;

interface SettingsViewProps {
  settings: ClipmaidSettings;
  appInfo: AppInfo | null;
  monitors: MonitorInfo[];
  monitorPreviewVersion: number;
  audioDevices: AudioDevicesSnapshot;
  audioSessions: AudioAppSession[];
  drives: DriveInfo[];
  storageStats: StorageStats | null;
  isRefreshingMonitors: boolean;
  onRefreshMonitors: () => void;
  onRefreshAudio: () => void;
  onRefreshAudioSessions: () => void;
  onRefreshDrives: () => void;
  onPickClipsFolder: () => Promise<string | null>;
  onPickCustomSound: () => Promise<string | null>;
  onTestOverlay: () => void;
  onSave: (next: ClipmaidSettings) => void | Promise<void>;
}

function parseClampedInt(
  raw: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

let hotkeyPauseRefCount = 0;

function acquireHotkeyPause() {
  hotkeyPauseRefCount += 1;
  if (hotkeyPauseRefCount === 1) {
    void setHotkeysPaused(true);
  }
}

function releaseHotkeyPause() {
  if (hotkeyPauseRefCount <= 0) return;
  hotkeyPauseRefCount -= 1;
  if (hotkeyPauseRefCount === 0) {
    void setHotkeysPaused(false);
  }
}

function formatCapturedHotkey(
  e: ReactKeyboardEvent<HTMLButtonElement>,
): string | null {
  if (["Control", "Alt", "Shift", "Meta", "OS", "AltGraph"].includes(e.key)) {
    return null;
  }

  let keyPart: string | null = null;
  const code = e.code;

  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key)) {
    keyPart = e.key.toUpperCase();
  } else if (/^[a-zA-Z]$/.test(e.key)) {
    // Use layout-aware e.key so QWERTZ Y/Z and other non-US layouts bind accurately
    keyPart = e.key.toUpperCase();
  } else if (/^Key[A-Z]$/.test(code)) {
    keyPart = code.slice(3);
  } else if (/^Digit[0-9]$/.test(code)) {
    keyPart = code.slice(5);
  } else if (/^Numpad[0-9]$/.test(code)) {
    keyPart = code;
  } else {
    const codeMap: Record<string, string> = {
      Space: "Space",
      Insert: "Insert",
      Delete: "Delete",
      Home: "Home",
      End: "End",
      PageUp: "PageUp",
      PageDown: "PageDown",
      Pause: "Pause",
      PrintScreen: "PrintScreen",
      ScrollLock: "ScrollLock",
      ArrowUp: "ArrowUp",
      ArrowDown: "ArrowDown",
      ArrowLeft: "ArrowLeft",
      ArrowRight: "ArrowRight",
      NumpadAdd: "NumpadAdd",
      NumpadSubtract: "NumpadSubtract",
      NumpadMultiply: "NumpadMultiply",
      NumpadDivide: "NumpadDivide",
      Minus: "Minus",
      Equal: "Equal",
      Comma: "Comma",
      Period: "Period",
      Slash: "Slash",
      Semicolon: "Semicolon",
      BracketLeft: "BracketLeft",
      BracketRight: "BracketRight",
      Backslash: "Backslash",
      Backquote: "Backquote",
    };
    keyPart = codeMap[code] ?? null;
  }

  if (!keyPart) return null;

  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");

  const isFunctionOrSpecial =
    /^F([1-9]|1[0-9]|2[0-4])$/.test(keyPart) ||
    keyPart.startsWith("Numpad") ||
    ["Insert", "Pause", "PrintScreen", "ScrollLock"].includes(keyPart);

  if (!isFunctionOrSpecial && mods.length === 0) {
    return null;
  }

  return [...mods, keyPart].join("+");
}

interface HotkeyRecorderProps {
  label: string;
  description: string;
  value: string;
  compact?: boolean;
  isRecording: boolean;
  duplicateWarning?: string | null;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onCheckDuplicate?: (combo: string) => string | null;
  onCapture: (combo: string) => void;
  onClear: () => void;
}

function HotkeyRecorder({
  label,
  description,
  value,
  compact = false,
  isRecording,
  duplicateWarning = null,
  onStartRecording,
  onStopRecording,
  onCheckDuplicate,
  onCapture,
  onClear,
}: HotkeyRecorderProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    if (isRecording) {
      buttonRef.current?.focus();
    } else {
      setHint(null);
    }
  }, [isRecording]);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!isRecording) return;
    e.preventDefault();
    e.stopPropagation();

    if (e.key === "Escape") {
      onStopRecording();
      return;
    }

    if (e.key === "Backspace" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      onClear();
      onStopRecording();
      return;
    }

    if (["Control", "Alt", "Shift", "Meta", "OS", "AltGraph"].includes(e.key)) {
      return;
    }

    const combo = formatCapturedHotkey(e);
    if (!combo) {
      setHint("Nutze F1–F24, Numpad oder Strg/Alt/Shift + Taste");
      return;
    }

    const conflictLabel = onCheckDuplicate?.(combo) ?? null;
    if (conflictLabel) {
      setHint(`${combo} ist bereits belegt von: ${conflictLabel}`);
      return;
    }

    setHint(null);
    onCapture(combo);
    onStopRecording();
  };

  const activeWarning = hint ?? duplicateWarning;

  return (
    <div
      className={
        compact
          ? "flex flex-col gap-1"
          : "flex flex-col gap-2 rounded-xl border border-rule/80 bg-paper-3/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      }
    >
      {!compact && (
        <div className="min-w-0">
          <div className="text-xs font-medium text-ink">{label}</div>
          <div className="mt-0.5 text-[11px] text-muted">{description}</div>
          {activeWarning && (
            <p className="mt-1 text-[11px] text-warning">{activeWarning}</p>
          )}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-2">
        <button
          ref={buttonRef}
          type="button"
          onClick={() => (isRecording ? onStopRecording() : onStartRecording())}
          onBlur={() => {
            if (isRecording) onStopRecording();
          }}
          onKeyDown={handleKeyDown}
          className={`flex min-w-[200px] items-center justify-between gap-3 rounded-xl border px-3.5 py-2 text-xs tabular-nums transition-all outline-none ${
            isRecording
              ? "border-accent bg-accent-soft text-ink shadow-[0_0_16px_color-mix(in_oklab,var(--color-accent)_28%,transparent)]"
              : duplicateWarning
                ? "border-warning bg-paper text-ink hover:border-warning"
                : "border-rule-2 bg-paper text-ink hover:border-accent"
          }`}
        >
          <span className="font-mono font-semibold tracking-tight whitespace-nowrap">
            {isRecording ? "Taste drücken…" : value || "Nicht belegt"}
          </span>
          <span
            className={`shrink-0 rounded-lg px-2 py-0.5 text-[10px] font-medium ${
              isRecording
                ? "bg-accent text-accent-ink"
                : "bg-paper-3 text-muted"
            }`}
          >
            {isRecording ? "ESC" : "Belegen"}
          </span>
        </button>

        {value && !isRecording && (
          <button
            type="button"
            onClick={onClear}
            title="Tastaturkürzel entfernen"
            aria-label={`${label || "Shortcut"} entfernen`}
            className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-xl border border-rule-2 bg-paper text-muted transition-colors hover:border-error hover:text-error"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      {compact && activeWarning && (
        <p className="text-[11px] text-warning">{activeWarning}</p>
      )}
    </div>
  );
}

export function SettingsView({
  settings,
  appInfo,
  monitors,
  monitorPreviewVersion,
  audioDevices,
  audioSessions,
  drives,
  storageStats,
  isRefreshingMonitors,
  onRefreshMonitors,
  onRefreshAudio,
  onRefreshAudioSessions,
  onRefreshDrives,
  onPickClipsFolder,
  onPickCustomSound,
  onTestOverlay,
  onSave,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<ClipmaidSettings>(settings);
  const [recordingField, setRecordingField] = useState<string | null>(null);
  const [isPickingFolder, setIsPickingFolder] = useState(false);
  const [isPickingSound, setIsPickingSound] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [dirtyFields, setDirtyFields] = useState<Set<keyof ClipmaidSettings>>(
    () => new Set(),
  );
  const [failedMonitorIds, setFailedMonitorIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [maxStorageDraft, setMaxStorageDraft] = useState(() =>
    String(settings.max_storage_gb),
  );
  const [autoDeleteDraft, setAutoDeleteDraft] = useState(() =>
    String(settings.auto_delete_days),
  );
  const [presetDurationDrafts, setPresetDurationDrafts] = useState<
    Record<string, string>
  >(() =>
    Object.fromEntries(
      (settings.clip_hotkeys ?? []).map((p) => [p.id, String(p.duration_sec)]),
    ),
  );

  const settingsRef = useRef(settings);
  const dirtyFieldsRef = useRef<Set<keyof ClipmaidSettings>>(new Set());
  const draftRef = useRef(draft);
  const onSaveRef = useRef(onSave);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  const markDirty = (field: keyof ClipmaidSettings) => {
    if (!dirtyFieldsRef.current.has(field)) {
      const next = new Set(dirtyFieldsRef.current);
      next.add(field);
      dirtyFieldsRef.current = next;
      setDirtyFields(next);
    }
  };

  const clearDirtyFields = (fields?: Array<keyof ClipmaidSettings>) => {
    if (!fields) {
      if (dirtyFieldsRef.current.size === 0) return;
      const empty = new Set<keyof ClipmaidSettings>();
      dirtyFieldsRef.current = empty;
      setDirtyFields(empty);
      return;
    }
    const next = new Set(dirtyFieldsRef.current);
    let changed = false;
    for (const f of fields) {
      if (next.delete(f)) changed = true;
    }
    if (changed) {
      dirtyFieldsRef.current = next;
      setDirtyFields(next);
    }
  };

  // Merge incoming settings without clobbering locally dirty fields
  useEffect(() => {
    setDraft((prev) => {
      const dirty = dirtyFieldsRef.current;
      if (dirty.size === 0) return settings;
      const merged: ClipmaidSettings = { ...settings };
      for (const key of dirty) {
        Object.assign(merged, { [key]: prev[key] });
      }
      return merged;
    });
    if (!dirtyFieldsRef.current.has("max_storage_gb")) {
      setMaxStorageDraft(String(settings.max_storage_gb));
    }
    if (!dirtyFieldsRef.current.has("auto_delete_days")) {
      setAutoDeleteDraft(String(settings.auto_delete_days));
    }
    if (!dirtyFieldsRef.current.has("clip_hotkeys")) {
      setPresetDurationDrafts(
        Object.fromEntries(
          (settings.clip_hotkeys ?? []).map((p) => [
            p.id,
            String(p.duration_sec),
          ]),
        ),
      );
    }
  }, [settings]);

  useEffect(() => {
    setFailedMonitorIds(new Set());
  }, [monitorPreviewVersion, monitors]);

  // Refresh running Windows audio apps automatically whenever Settings is opened
  useEffect(() => {
    onRefreshAudioSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reference-counted pause of global Windows hotkeys while recording
  useEffect(() => {
    if (!recordingField) return;
    acquireHotkeyPause();
    return () => {
      releaseHotkeyPause();
    };
  }, [recordingField]);

  const persistPatch = async (patch: Partial<ClipmaidSettings>) => {
    const keys = Object.keys(patch) as Array<keyof ClipmaidSettings>;
    setDraft((prev) => ({ ...prev, ...patch }));
    clearDirtyFields(keys);
    // Merge only the changed fields onto latest persisted settings so dirty fields (e.g. half-typed clips_folder) are never committed accidentally
    const payload: ClipmaidSettings = { ...settingsRef.current, ...patch };
    setIsSaving(true);
    try {
      await Promise.resolve(onSaveRef.current(payload));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAll = async () => {
    const maxStorage = parseClampedInt(
      maxStorageDraft,
      draftRef.current.max_storage_gb,
      20,
      4000,
    );
    const autoDelete = parseClampedInt(
      autoDeleteDraft,
      draftRef.current.auto_delete_days,
      1,
      365,
    );
    setMaxStorageDraft(String(maxStorage));
    setAutoDeleteDraft(String(autoDelete));

    const payload: ClipmaidSettings = {
      ...draftRef.current,
      max_storage_gb: maxStorage,
      auto_delete_days: autoDelete,
    };
    setDraft(payload);
    clearDirtyFields();
    setIsSaving(true);
    try {
      await Promise.resolve(onSaveRef.current(payload));
    } finally {
      setIsSaving(false);
    }
  };

  const handleApplyClipsFolder = async () => {
    const trimmed = draftRef.current.clips_folder.trim();
    if (!trimmed) return;
    await persistPatch({ clips_folder: trimmed });
  };

  const commitMaxStorage = () => {
    const next = parseClampedInt(
      maxStorageDraft,
      draftRef.current.max_storage_gb,
      20,
      4000,
    );
    setMaxStorageDraft(String(next));
    if (next !== draftRef.current.max_storage_gb) {
      markDirty("max_storage_gb");
      setDraft((prev) => ({ ...prev, max_storage_gb: next }));
    }
  };

  const commitAutoDelete = () => {
    const next = parseClampedInt(
      autoDeleteDraft,
      draftRef.current.auto_delete_days,
      1,
      365,
    );
    setAutoDeleteDraft(String(next));
    if (next !== draftRef.current.auto_delete_days) {
      markDirty("auto_delete_days");
      setDraft((prev) => ({ ...prev, auto_delete_days: next }));
    }
  };

  const handleHotkeyUpdate = (
    field:
      | "hotkey"
      | "mic_mute_hotkey"
      | "desktop_capture_hotkey"
      | "recording_hotkey"
      | "screenshot_hotkey"
      | "bookmark_hotkey",
    combo: string,
  ) => {
    // Keep hotkeys paused until save_settings finishes to prevent stale hotkey re-registration
    acquireHotkeyPause();
    void persistPatch({ [field]: combo }).finally(() => {
      releaseHotkeyPause();
    });
  };

  const clipPresets = useMemo(
    () => draft.clip_hotkeys ?? [],
    [draft.clip_hotkeys],
  );

  const hotkeyBindings = useMemo(() => {
    const entries: Array<{ key: string; label: string; combo: string }> = [
      ...clipPresets.map((p) => ({
        key: `preset:${p.id}`,
        label: p.label || `${p.duration_sec}s Clip`,
        combo: p.hotkey.trim(),
      })),
      {
        key: "recording_hotkey",
        label: "Durchgehende Aufnahme",
        combo: draft.recording_hotkey.trim(),
      },
      {
        key: "screenshot_hotkey",
        label: "4K Screenshot",
        combo: draft.screenshot_hotkey.trim(),
      },
      {
        key: "bookmark_hotkey",
        label: "Highlight-Lesezeichen",
        combo: draft.bookmark_hotkey.trim(),
      },
      {
        key: "desktop_capture_hotkey",
        label: "Replay-Buffer",
        combo: draft.desktop_capture_hotkey.trim(),
      },
      {
        key: "mic_mute_hotkey",
        label: "Mikrofon stumm / aktiv",
        combo: draft.mic_mute_hotkey.trim(),
      },
    ];
    return entries;
  }, [
    clipPresets,
    draft.recording_hotkey,
    draft.screenshot_hotkey,
    draft.bookmark_hotkey,
    draft.desktop_capture_hotkey,
    draft.mic_mute_hotkey,
  ]);

  const checkDuplicateHotkey = (
    selfKey: string,
    combo: string,
  ): string | null => {
    const normalized = combo.trim().toUpperCase();
    if (!normalized) return null;
    for (const entry of hotkeyBindings) {
      if (entry.key !== selfKey && entry.combo.toUpperCase() === normalized) {
        return entry.label;
      }
    }
    return null;
  };

  const getDuplicateWarning = (selfKey: string, combo: string): string | null => {
    const conflict = checkDuplicateHotkey(selfKey, combo);
    return conflict ? `Konflikt: bereits belegt von ${conflict}` : null;
  };

  const updateClipPreset = (
    id: string,
    patch: Partial<ClipHotkeyPreset>,
    persist = true,
  ) => {
    const basePresets = persist
      ? (settingsRef.current.clip_hotkeys ?? [])
      : (draftRef.current.clip_hotkeys ?? []);
    const nextPresets = basePresets.map((p) =>
      p.id === id ? { ...p, ...patch } : p,
    );
    if (persist) {
      acquireHotkeyPause();
      void persistPatch({ clip_hotkeys: nextPresets }).finally(() => {
        releaseHotkeyPause();
      });
    } else {
      markDirty("clip_hotkeys");
      setDraft((prev) => ({
        ...prev,
        clip_hotkeys: (prev.clip_hotkeys ?? []).map((p) =>
          p.id === id ? { ...p, ...patch } : p,
        ),
      }));
    }
  };

  const commitPresetDuration = (preset: ClipHotkeyPreset) => {
    const raw = presetDurationDrafts[preset.id] ?? String(preset.duration_sec);
    const val = parseClampedInt(raw, preset.duration_sec, 5, 600);
    setPresetDurationDrafts((prev) => ({ ...prev, [preset.id]: String(val) }));
    if (val !== preset.duration_sec) {
      updateClipPreset(preset.id, { duration_sec: val, label: `${val}s Clip` });
    }
  };

  const removeClipPreset = (id: string) => {
    const nextPresets = (settingsRef.current.clip_hotkeys ?? []).filter(
      (p) => p.id !== id,
    );
    void persistPatch({ clip_hotkeys: nextPresets });
  };

  const addClipPreset = () => {
    const newPreset: ClipHotkeyPreset = {
      id: `clip-${Date.now()}`,
      label: "Neuer Clip",
      hotkey: "",
      duration_sec: 45,
    };
    const nextPresets = [
      ...(settingsRef.current.clip_hotkeys ?? []),
      newPreset,
    ];
    setPresetDurationDrafts((prev) => ({
      ...prev,
      [newPreset.id]: String(newPreset.duration_sec),
    }));
    void persistPatch({ clip_hotkeys: nextPresets });
  };

  const handlePickFolderClick = async () => {
    setIsPickingFolder(true);
    try {
      const picked = await onPickClipsFolder();
      if (picked) {
        await persistPatch({ clips_folder: picked });
      }
    } finally {
      setIsPickingFolder(false);
    }
  };

  const handlePickSoundClick = async () => {
    setIsPickingSound(true);
    try {
      const picked = await onPickCustomSound();
      if (picked) {
        await persistPatch({ custom_clip_sound_path: picked });
      }
    } finally {
      setIsPickingSound(false);
    }
  };

  const customSoundName = useMemo(() => {
    const raw = (draft.custom_clip_sound_path ?? "").trim();
    if (!raw) return null;
    const parts = raw.split(/[\\/]/);
    return parts[parts.length - 1] || raw;
  }, [draft.custom_clip_sound_path]);

  const handleSelectDrive = (drive: DriveInfo) => {
    const basePath = drive.path.replace(/[\\/]+$/, "");
    const nextFolder = `${basePath}\\Clipmaid`;
    void persistPatch({ clips_folder: nextFolder });
  };

  const trackedApps = useMemo(
    () => draft.tracked_audio_apps ?? [],
    [draft.tracked_audio_apps],
  );

  const toggleTrackedApp = (processName: string) => {
    const lower = processName.toLowerCase();
    const baseApps = settingsRef.current.tracked_audio_apps ?? [];
    const exists = baseApps.some((a) => a.toLowerCase() === lower);
    const nextApps = exists
      ? baseApps.filter((a) => a.toLowerCase() !== lower)
      : [...baseApps, processName];
    void persistPatch({ tracked_audio_apps: nextApps });
  };

  const offlineTrackedApps = useMemo(() => {
    const runningSet = new Set(
      audioSessions.map((s) => s.process_name.toLowerCase()),
    );
    return trackedApps.filter((app) => !runningSet.has(app.toLowerCase()));
  }, [audioSessions, trackedApps]);

  const diskTotal = storageStats?.disk_total_bytes ?? 0;
  const diskFree = storageStats?.disk_free_bytes ?? 0;
  const clipsUsed = storageStats?.used_bytes ?? 0;
  const otherUsed = Math.max(0, diskTotal - diskFree - clipsUsed);
  const diskUsedPct =
    diskTotal > 0
      ? Math.min(100, Math.round(((diskTotal - diskFree) / diskTotal) * 100))
      : 0;
  const clipsPct =
    diskTotal > 0
      ? Math.min(
          100,
          Math.max(clipsUsed > 0 ? 1 : 0, (clipsUsed / diskTotal) * 100),
        )
      : 0;
  const otherPct =
    diskTotal > 0
      ? Math.min(Math.max(0, 100 - clipsPct), (otherUsed / diskTotal) * 100)
      : 0;
  const possibleClipsCount = Math.floor(diskFree / (200 * 1_048_576));
  const isDirty = dirtyFields.size > 0;
  const isFolderDirty =
    draft.clips_folder.trim() !== settings.clips_folder.trim();

  const currentDriveLetter = useMemo(() => {
    const match = draft.clips_folder.trim().match(/^([A-Za-z]:)/);
    return match ? match[1].toUpperCase() : "";
  }, [draft.clips_folder]);

  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5 lg:p-6">
      {/* Header */}
      <div className="flex w-full flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-rule bg-paper-2 text-accent">
            <Settings className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="display-head text-xl text-ink">Einstellungen</h1>
            <p className="text-xs text-muted">
              Bildschirmerfassung, Windows-Autostart, Programm-Tonspuren,
              Speicherort &amp; Tastaturkürzel
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {isDirty && !isSaving && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-warning"
              />
              Ungespeicherte Änderungen
            </span>
          )}
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSaveAll()}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-accent px-5 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-2 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            {isSaving ? "Speichere…" : "Änderungen speichern"}
          </button>
        </div>
      </div>

      {/* Full-width responsive bento grid */}
      <div className="grid w-full grid-cols-1 gap-5 xl:grid-cols-2">
        {/* Screen Capture & Monitor Selection */}
        <section className="space-y-4 rounded-2xl border border-rule bg-paper-2 p-5 xl:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-semibold text-ink">
                <Monitor className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  Bildschirmerfassung &amp; Monitor-Auswahl
                </span>
              </h2>
              <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">
                Solange der <strong className="text-ink">Replay-Buffer</strong> läuft,
                nimmt Clipmaid den ausgewählten Monitor dauerhaft im Hintergrund auf
                (Desktop, Spiele im Vollbild und Randlos-Modus).
              </p>
            </div>
          </div>

          {/* Monitor visual picker */}
          <div>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-2">
                Aufzunehmender Monitor
              </span>
              <button
                type="button"
                disabled={isRefreshingMonitors}
                onClick={onRefreshMonitors}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs text-ink transition-colors hover:bg-paper-3 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isRefreshingMonitors ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                Monitore aktualisieren
              </button>
            </div>

            {monitors.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                {monitors.map((monitor) => {
                  const isSelected =
                    draft.selected_monitor_id === monitor.id ||
                    (!draft.selected_monitor_id && monitor.is_primary);
                  const rawPreview = toAssetUrl(monitor.preview_path);
                  const previewUrl = rawPreview
                    ? `${rawPreview}?v=${monitorPreviewVersion}`
                    : undefined;

                  return (
                    <button
                      key={monitor.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        void persistPatch({ selected_monitor_id: monitor.id });
                      }}
                      className={`group flex flex-col overflow-hidden rounded-2xl border text-left transition-colors ${
                        isSelected
                          ? "border-accent bg-accent-soft"
                          : "border-rule bg-paper-3 hover:border-rule-2"
                      }`}
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-frame">
                        {previewUrl && !failedMonitorIds.has(monitor.id) ? (
                          <img
                            src={previewUrl}
                            alt={monitor.name}
                            onError={() =>
                              setFailedMonitorIds((prev) => {
                                const next = new Set(prev);
                                next.add(monitor.id);
                                return next;
                              })
                            }
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-muted">
                            <Monitor className="h-8 w-8" aria-hidden="true" />
                          </div>
                        )}
                        <span className="absolute right-2 bottom-2 rounded-lg bg-scrim px-2 py-0.5 text-[11px] tabular-nums text-overlay-ink">
                          {monitor.width}×{monitor.height}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                        <span className="min-w-0 truncate font-medium text-ink">
                          {monitor.name}
                        </span>
                        <span className="shrink-0 text-[11px] tabular-nums text-muted">
                          ({monitor.x}, {monitor.y})
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl bg-paper-3 p-4 text-center text-xs text-muted">
                Monitor-Erkennung wird in der Windows Desktop-App geladen.
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-6 border-t border-rule pt-3.5">
            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-ink">
              <input
                type="checkbox"
                checked={draft.capture_cursor}
                onChange={(e) => {
                  const checked = e.target.checked;
                  markDirty("capture_cursor");
                  setDraft((prev) => ({ ...prev, capture_cursor: checked }));
                }}
                className="h-4 w-4 rounded border border-muted bg-paper accent-accent"
              />
              <MousePointer className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              Mauscursor in der Aufnahme erfassen
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-ink">
              <input
                type="checkbox"
                checked={draft.record_microphone}
                onChange={(e) => {
                  const checked = e.target.checked;
                  markDirty("record_microphone");
                  setDraft((prev) => ({
                    ...prev,
                    record_microphone: checked,
                  }));
                }}
                className="h-4 w-4 rounded border border-muted bg-paper accent-accent"
              />
              <Mic className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
              Stimme über das Mikrofon auf separater Tonspur aufnehmen
            </label>
          </div>
        </section>

        {/* Windows Autostart Section */}
        <section className="flex flex-col justify-between space-y-4 rounded-2xl border border-rule bg-paper-2 p-5 xl:col-span-2">
          <div className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <Power className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                  Autostart mit Windows
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Clipmaid automatisch beim Hochfahren starten &amp; sofort clipbereit
                  sein
                </p>
              </div>

              <button
                type="button"
                aria-pressed={draft.autostart_with_windows}
                onClick={() => {
                  void persistPatch({
                    autostart_with_windows:
                      !settingsRef.current.autostart_with_windows,
                  });
                }}
                className={`inline-flex h-9 items-center gap-2 rounded-xl border px-4 text-xs font-medium transition-colors ${
                  draft.autostart_with_windows
                    ? "border-success bg-success-soft text-success"
                    : "border-rule-2 bg-paper text-muted hover:bg-paper-3 hover:text-ink"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full ${
                    draft.autostart_with_windows ? "bg-success" : "bg-muted"
                  }`}
                />
                {draft.autostart_with_windows
                  ? "Autostart AN"
                  : "Autostart AUS"}
              </button>
            </div>

            <div className="rounded-xl border border-rule/70 bg-paper-3/80 p-3.5 text-xs leading-relaxed text-ink-2">
              <p className="font-medium text-ink">
                Immer automatisch aufnahmebereit
              </p>
              <p className="mt-1 text-muted">
                Wenn <strong className="text-ink">Autostart mit Windows</strong>{" "}
                aktiviert ist, startet Clipmaid automatisch nach dem Windows-Login
                und schaltet den Replay-Buffer direkt dauerhaft ein. Du musst
                nichts manuell starten — ein Druck auf deinen Clip-Shortcut (z. B.{" "}
                <strong className="font-mono text-ink">
                  {clipPresets[0]?.hotkey || "F8"}
                </strong>
                ) speichert jederzeit sofort deinen Clip in voller BT.709-Qualität.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-rule pt-3 text-[11px] text-muted">
            <span>
              Windows-Autostart:{" "}
              {draft.autostart_with_windows ? "Aktiviert" : "Deaktiviert"}
            </span>
            <span className="text-success">
              Farbraum: BT.709 (Original-Monitorfarben)
            </span>
          </div>
        </section>

        {/* Per-Application Audio Tracks (Isolated WASAPI Process Loopback) */}
        <section className="space-y-4 rounded-2xl border border-rule bg-paper-2 p-5 xl:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
                <AppWindow className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                Einzelne Programme als eigene Tonspur (Spotify, Discord, Spiel…)
              </h2>
              <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">
                Wähle aktive Windows-Programme aus, die beim Clippen jeweils eine{" "}
                <strong className="text-ink">eigene isolierte Tonspur</strong> erhalten.
                Im Schnittprogramm kannst du dann für jedes Programm einzeln regeln, ob
                es stumm oder wie laut (0–200 %) es abgespielt und exportiert wird.
              </p>
            </div>

            <button
              type="button"
              onClick={onRefreshAudioSessions}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs text-ink transition-colors hover:bg-paper-3"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Programme scannen
            </button>
          </div>

          {audioSessions.length > 0 ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {audioSessions.map((session) => {
                const isTracked = trackedApps.some(
                  (a) => a.toLowerCase() === session.process_name.toLowerCase(),
                );
                return (
                  <button
                    key={`${session.process_name}-${session.pid}`}
                    type="button"
                    aria-pressed={isTracked}
                    onClick={() => toggleTrackedApp(session.process_name)}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all ${
                      isTracked
                        ? "border-success bg-success-soft/60 text-ink"
                        : "border-rule bg-paper-3/70 text-ink hover:border-rule-2 hover:bg-paper-3"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            session.is_active ? "bg-success" : "bg-muted"
                          }`}
                        />
                        <span className="truncate text-xs font-medium text-ink">
                          {session.display_name}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate pl-4 text-[11px] text-muted">
                        {session.process_name}.exe ·{" "}
                        {session.is_active ? "Spielt Audio" : "Bereit"}
                      </div>
                    </div>

                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border text-xs ${
                        isTracked
                          ? "border-success bg-success text-paper"
                          : "border-rule-2 bg-paper text-muted"
                      }`}
                    >
                      {isTracked ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        "+"
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-rule/70 bg-paper-3/60 p-4 text-xs text-muted">
              Derzeit keine laufenden Windows-Audioprogramme erkannt. Starte z. B.
              Spotify, Discord oder ein Spiel und klicke auf{" "}
              <strong className="text-ink">Programme scannen</strong>.
            </div>
          )}

          {offlineTrackedApps.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-t border-rule pt-3 text-xs">
              <span className="text-muted">
                Gespeichert (aktuell nicht geöffnet):
              </span>
              {offlineTrackedApps.map((app) => (
                <span
                  key={app}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-2.5 py-1 text-xs text-ink"
                >
                  {app}
                  <button
                    type="button"
                    onClick={() => toggleTrackedApp(app)}
                    aria-label={`${app} entfernen`}
                    className="text-muted hover:text-error"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Audio Devices */}
        <section className="space-y-3.5 rounded-2xl border border-rule bg-paper-2 p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-semibold text-ink">
              <Volume2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              <span className="min-w-0 break-words">Audio-Geräte (Standard-Spuren)</span>
            </h2>
            <button
              type="button"
              onClick={onRefreshAudio}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs text-ink transition-colors hover:bg-paper-3"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Neu laden
            </button>
          </div>

          <label className="block text-xs text-muted">
            Audiogerät (Game / System)
            <select
              value={draft.game_audio_device}
              onChange={(e) => {
                const value = e.target.value;
                markDirty("game_audio_device");
                setDraft((prev) => ({ ...prev, game_audio_device: value }));
              }}
              className="mt-1.5 w-full rounded-xl border border-rule-2 bg-paper px-3 py-2 text-xs text-ink"
            >
              <option value="default">Standardabspielgerät von Windows</option>
              <option value="none">Kein Spiel-Audio (Aus)</option>
              {audioDevices.playback_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                  {dev.is_default ? " (Standard)" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs text-muted">
            Chatgerät (Discord / Voice)
            <select
              value={draft.chat_audio_device}
              onChange={(e) => {
                const value = e.target.value;
                markDirty("chat_audio_device");
                setDraft((prev) => ({ ...prev, chat_audio_device: value }));
              }}
              className="mt-1.5 w-full rounded-xl border border-rule-2 bg-paper px-3 py-2 text-xs text-ink"
            >
              <option value="default">
                Standardkommunikationsgerät von Windows
              </option>
              <option value="none">Kein Chatgerät (Aus)</option>
              {audioDevices.playback_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                  {dev.is_default ? " (Standard)" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs text-muted">
            Mikrofonanschluss
            <select
              value={draft.mic_audio_device}
              onChange={(e) => {
                const value = e.target.value;
                markDirty("mic_audio_device");
                setDraft((prev) => ({ ...prev, mic_audio_device: value }));
              }}
              className="mt-1.5 w-full rounded-xl border border-rule-2 bg-paper px-3 py-2 text-xs text-ink"
            >
              <option value="default">Standardmikrofon von Windows</option>
              {audioDevices.capture_devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                  {dev.is_default ? " (Standard)" : ""}
                </option>
              ))}
            </select>
          </label>
        </section>

        {/* Storage, Drive Selector & Folder Picker */}
        <section className="space-y-4 rounded-2xl border border-rule bg-paper-2 p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-semibold text-ink">
              <HardDrive className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span className="min-w-0 break-words">
                Speicherplatz, Datenträger &amp; Speicherort
              </span>
            </h2>
            <button
              type="button"
              onClick={onRefreshDrives}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs text-ink transition-colors hover:bg-paper-3"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Laufwerke
            </button>
          </div>

          {/* Drive Selector */}
          {drives.length > 0 && (
            <div className="space-y-1.5">
              <span className="block text-xs text-muted">
                Datenträger schnell wählen
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {drives.map((drive) => {
                  const isActive =
                    currentDriveLetter === drive.letter.toUpperCase();
                  const usedPct =
                    drive.total_bytes > 0
                      ? Math.round(
                          ((drive.total_bytes - drive.free_bytes) /
                            drive.total_bytes) *
                            100,
                        )
                      : 0;
                  return (
                    <button
                      key={drive.letter}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => handleSelectDrive(drive)}
                      className={`flex flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-left transition-all ${
                        isActive
                          ? "border-accent bg-accent-soft"
                          : "border-rule bg-paper-3/70 hover:border-rule-2 hover:bg-paper-3"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-ink">
                          Laufwerk {drive.letter}
                        </span>
                        <span className="tabular-nums text-[11px] text-muted">
                          {formatBytesCompact(drive.free_bytes)} frei
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper">
                        <div
                          className={`h-full rounded-full ${
                            isActive ? "bg-accent" : "bg-muted"
                          }`}
                          style={{ width: `${Math.min(100, usedPct)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] tabular-nums text-muted">
                        <span>Gesamt: {formatBytesCompact(drive.total_bytes)}</span>
                        <span>{usedPct}% belegt</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {diskTotal > 0 && (
            <div className="rounded-xl border border-rule/70 bg-paper-3 p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                <span className="font-medium tabular-nums text-ink">
                  {formatBytesCompact(diskFree)} frei von{" "}
                  {formatBytesCompact(diskTotal)}
                </span>
                <span className="text-xs tabular-nums text-muted">
                  {diskUsedPct}% verwendet
                </span>
              </div>

              <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-rule-2">
                <div
                  className="h-full origin-left bg-success transition-transform"
                  style={{ width: `${Math.min(100, clipsPct)}%` }}
                />
                <div
                  className="h-full origin-left bg-accent transition-transform"
                  style={{ width: `${Math.min(100, otherPct)}%` }}
                />
              </div>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-success" />
                  Clipmaid: {formatBytesCompact(clipsUsed)}
                </span>
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent" />
                  Rest des PCs: {formatBytesCompact(otherUsed)}
                </span>
                <span className="tabular-nums">
                  Mögliche Clips: ~{possibleClipsCount}
                </span>
              </div>
            </div>
          )}

          <div className="block text-xs text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Folder className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              Speicherort (Clipping-Ordner)
            </span>
            <div className="mt-1.5 flex items-center gap-2">
              <input
                type="text"
                value={draft.clips_folder}
                onChange={(e) => {
                  const value = e.target.value;
                  markDirty("clips_folder");
                  setDraft((prev) => ({ ...prev, clips_folder: value }));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && isFolderDirty) {
                    void handleApplyClipsFolder();
                  }
                }}
                className="min-w-0 flex-1 rounded-xl border border-rule-2 bg-paper px-3 py-2 text-xs tabular-nums text-ink"
              />
              {isFolderDirty && (
                <button
                  type="button"
                  disabled={isSaving || !draft.clips_folder.trim()}
                  onClick={() => void handleApplyClipsFolder()}
                  className="inline-flex h-[36px] shrink-0 items-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  Anwenden
                </button>
              )}
              <button
                type="button"
                disabled={isPickingFolder}
                onClick={() => void handlePickFolderClick()}
                className="inline-flex h-[36px] shrink-0 items-center gap-1.5 rounded-xl border border-accent/60 bg-accent-soft px-3.5 text-xs font-medium text-ink transition-colors hover:bg-accent hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                {isPickingFolder ? "Öffne…" : "Durchsuchen…"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Speicherlimit (GB)
              <input
                type="number"
                min={20}
                max={4000}
                step={1}
                value={maxStorageDraft}
                onChange={(e) => {
                  markDirty("max_storage_gb");
                  setMaxStorageDraft(e.target.value);
                }}
                onBlur={commitMaxStorage}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                className="mt-1.5 w-full rounded-xl border border-rule-2 bg-paper px-3 py-2 text-xs tabular-nums text-ink"
              />
            </label>

            <label className="block text-xs text-muted">
              Auto-Löschen (Tage)
              <input
                type="number"
                min={1}
                max={365}
                step={1}
                value={autoDeleteDraft}
                onChange={(e) => {
                  markDirty("auto_delete_days");
                  setAutoDeleteDraft(e.target.value);
                }}
                onBlur={commitAutoDelete}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                className="mt-1.5 w-full rounded-xl border border-rule-2 bg-paper px-3 py-2 text-xs tabular-nums text-ink"
              />
            </label>
          </div>
        </section>

        {/* Keyboard Shortcuts & Multi-Duration Clip Hotkeys */}
        <section className="space-y-4 rounded-2xl border border-rule bg-paper-2 p-5 xl:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 break-words text-sm font-semibold text-ink">
              <Keyboard
                className="h-4 w-4 shrink-0 text-accent"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">
                Tastaturkürzel &amp; eigene Clip-Längen
              </span>
            </h2>
            <button
              type="button"
              onClick={addClipPreset}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-accent/60 bg-accent-soft px-3 text-xs font-medium text-ink transition-colors hover:bg-accent hover:text-accent-ink"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Neuen Clip-Shortcut hinzufügen
            </button>
          </div>

          {/* Multi-Duration Clip Hotkeys List */}
          <div className="space-y-2.5">
            {clipPresets.map((preset) => {
              const recKey = `preset:${preset.id}`;
              const isRec = recordingField === recKey;
              return (
                <div
                  key={preset.id}
                  className="flex flex-col gap-3 rounded-xl border border-rule/80 bg-paper-3/70 px-4 py-3 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-ink">
                        Dauer:
                      </span>
                      <input
                        type="number"
                        min={5}
                        max={600}
                        step={1}
                        value={
                          presetDurationDrafts[preset.id] ??
                          String(preset.duration_sec)
                        }
                        onChange={(e) => {
                          const raw = e.target.value;
                          setPresetDurationDrafts((prev) => ({
                            ...prev,
                            [preset.id]: raw,
                          }));
                        }}
                        onBlur={() => commitPresetDuration(preset)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.currentTarget.blur();
                          }
                        }}
                        className="w-20 rounded-xl border border-rule-2 bg-paper px-2.5 py-1.5 text-xs font-semibold tabular-nums text-ink"
                      />
                      <span className="text-xs text-muted">Sek.</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      {[15, 30, 60, 120, 180].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => {
                            setPresetDurationDrafts((prev) => ({
                              ...prev,
                              [preset.id]: String(sec),
                            }));
                            updateClipPreset(preset.id, {
                              duration_sec: sec,
                              label: `${sec}s Clip`,
                            });
                          }}
                          className={`rounded-lg border px-2 py-1 text-[11px] tabular-nums transition-colors ${
                            preset.duration_sec === sec
                              ? "border-accent bg-accent-soft font-semibold text-accent"
                              : "border-rule bg-paper text-muted hover:border-rule-2 hover:text-ink"
                          }`}
                        >
                          {sec >= 60 ? `${sec / 60}m` : `${sec}s`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <HotkeyRecorder
                      label=""
                      description=""
                      compact
                      value={preset.hotkey}
                      isRecording={isRec}
                      duplicateWarning={getDuplicateWarning(
                        recKey,
                        preset.hotkey,
                      )}
                      onStartRecording={() => setRecordingField(recKey)}
                      onStopRecording={() => setRecordingField(null)}
                      onCheckDuplicate={(combo) =>
                        checkDuplicateHotkey(recKey, combo)
                      }
                      onCapture={(combo) =>
                        updateClipPreset(preset.id, { hotkey: combo })
                      }
                      onClear={() =>
                        updateClipPreset(preset.id, { hotkey: "" })
                      }
                    />
                    {clipPresets.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeClipPreset(preset.id)}
                        title="Diesen Clip-Shortcut entfernen"
                        aria-label="Clip-Shortcut entfernen"
                        className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-xl border border-rule-2 bg-paper text-muted transition-colors hover:border-error hover:text-error"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Standard System Hotkeys */}
          <div className="space-y-2.5 border-t border-rule pt-3">
            <HotkeyRecorder
              label="Durchgehende Aufnahme starten / stoppen"
              description="Startet oder stoppt eine fortlaufende Bildschirm-Aufnahme als MP4"
              value={draft.recording_hotkey}
              isRecording={recordingField === "recording_hotkey"}
              duplicateWarning={getDuplicateWarning(
                "recording_hotkey",
                draft.recording_hotkey,
              )}
              onStartRecording={() => setRecordingField("recording_hotkey")}
              onStopRecording={() => setRecordingField(null)}
              onCheckDuplicate={(combo) =>
                checkDuplicateHotkey("recording_hotkey", combo)
              }
              onCapture={(combo) =>
                handleHotkeyUpdate("recording_hotkey", combo)
              }
              onClear={() => handleHotkeyUpdate("recording_hotkey", "")}
            />

            <HotkeyRecorder
              label="4K Screenshot erstellen & kopieren"
              description="Macht ein 4K-PNG des Monitors und kopiert es direkt in deine Zwischenablage"
              value={draft.screenshot_hotkey}
              isRecording={recordingField === "screenshot_hotkey"}
              duplicateWarning={getDuplicateWarning(
                "screenshot_hotkey",
                draft.screenshot_hotkey,
              )}
              onStartRecording={() => setRecordingField("screenshot_hotkey")}
              onStopRecording={() => setRecordingField(null)}
              onCheckDuplicate={(combo) =>
                checkDuplicateHotkey("screenshot_hotkey", combo)
              }
              onCapture={(combo) =>
                handleHotkeyUpdate("screenshot_hotkey", combo)
              }
              onClear={() => handleHotkeyUpdate("screenshot_hotkey", "")}
            />

            <HotkeyRecorder
              label="Highlight-Lesezeichen"
              description="Setzt während Aufnahme oder Replay eine Highlight-Marke für den Editor"
              value={draft.bookmark_hotkey}
              isRecording={recordingField === "bookmark_hotkey"}
              duplicateWarning={getDuplicateWarning(
                "bookmark_hotkey",
                draft.bookmark_hotkey,
              )}
              onStartRecording={() => setRecordingField("bookmark_hotkey")}
              onStopRecording={() => setRecordingField(null)}
              onCheckDuplicate={(combo) =>
                checkDuplicateHotkey("bookmark_hotkey", combo)
              }
              onCapture={(combo) =>
                handleHotkeyUpdate("bookmark_hotkey", combo)
              }
              onClear={() => handleHotkeyUpdate("bookmark_hotkey", "")}
            />

            <HotkeyRecorder
              label="Replay-Buffer starten / beenden"
              description="Schaltet den dauerhaften Replay-Buffer im Hintergrund ein oder aus"
              value={draft.desktop_capture_hotkey}
              isRecording={recordingField === "desktop_capture_hotkey"}
              duplicateWarning={getDuplicateWarning(
                "desktop_capture_hotkey",
                draft.desktop_capture_hotkey,
              )}
              onStartRecording={() =>
                setRecordingField("desktop_capture_hotkey")
              }
              onStopRecording={() => setRecordingField(null)}
              onCheckDuplicate={(combo) =>
                checkDuplicateHotkey("desktop_capture_hotkey", combo)
              }
              onCapture={(combo) =>
                handleHotkeyUpdate("desktop_capture_hotkey", combo)
              }
              onClear={() => handleHotkeyUpdate("desktop_capture_hotkey", "")}
            />

            <HotkeyRecorder
              label="Mikrofon stumm / aktiv"
              description="Schaltet dein Mikrofon während laufender Aufnahmen stumm oder wieder ein"
              value={draft.mic_mute_hotkey}
              isRecording={recordingField === "mic_mute_hotkey"}
              duplicateWarning={getDuplicateWarning(
                "mic_mute_hotkey",
                draft.mic_mute_hotkey,
              )}
              onStartRecording={() => setRecordingField("mic_mute_hotkey")}
              onStopRecording={() => setRecordingField(null)}
              onCheckDuplicate={(combo) =>
                checkDuplicateHotkey("mic_mute_hotkey", combo)
              }
              onCapture={(combo) => handleHotkeyUpdate("mic_mute_hotkey", combo)}
              onClear={() => handleHotkeyUpdate("mic_mute_hotkey", "")}
            />
          </div>
        </section>

        {/* Design, Fonts, Sound & Overlay Notification */}
        <section className="space-y-5 rounded-2xl border border-rule bg-paper-2 p-5 xl:col-span-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Palette
                className="h-4 w-4 shrink-0 text-accent"
                aria-hidden="true"
              />
              Design, Schriftarten &amp; Benachrichtigung
            </h2>
            <p className="mt-1 text-xs text-muted">
              Passe Farbdesign, Kanten, Rahmen, Dichte, Schriftart, eigenen
              Clip-Sound und das schwebende Benachrichtigungs-Banner an.
            </p>
          </div>

          {/* Themes Grid */}
          <div className="space-y-2">
            <span className="text-xs font-medium text-ink-2">Farb-Design</span>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
              {UI_THEMES.map((theme) => {
                const isSelected = (draft.ui_theme || "arctic") === theme.id;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      void persistPatch({ ui_theme: theme.id });
                    }}
                    className={`flex flex-col gap-2 rounded-xl border p-3 text-left transition-all ${
                      isSelected
                        ? "border-accent bg-accent-soft"
                        : "border-rule bg-paper-3/70 hover:border-rule-2 hover:bg-paper-3"
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-5 w-5 rounded-md border border-ink/15"
                        style={{ backgroundColor: theme.bg }}
                      />
                      <span
                        className="h-5 w-5 rounded-md border border-ink/15"
                        style={{ backgroundColor: theme.card }}
                      />
                      <span
                        className="h-5 flex-1 rounded-md border border-ink/15"
                        style={{ backgroundColor: theme.accent }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-medium text-ink">
                        {theme.name}
                      </span>
                      <span className="shrink-0 text-[10px] text-muted">
                        {theme.mode === "light" ? "Hell" : "Dunkel"}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Radius, Border Style & Density 3-column Row */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Kanten & Ecken */}
            <div className="space-y-2 rounded-xl border border-rule/80 bg-paper-3/60 p-3.5">
              <span className="block text-xs font-medium text-ink-2">
                Kanten &amp; Ecken
              </span>
              <div className="flex flex-wrap gap-1.5">
                {UI_RADIUS_OPTIONS.map((opt) => {
                  const active = (draft.ui_radius || "rounded") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        void persistPatch({ ui_radius: opt.id });
                      }}
                      className={`rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-rule bg-paper text-muted hover:border-rule-2 hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Rahmen & Optik */}
            <div className="space-y-2 rounded-xl border border-rule/80 bg-paper-3/60 p-3.5">
              <span className="block text-xs font-medium text-ink-2">
                Rahmen &amp; Optik
              </span>
              <div className="flex flex-wrap gap-1.5">
                {UI_BORDER_OPTIONS.map((opt) => {
                  const active =
                    (draft.ui_border_style || "crisp") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        void persistPatch({ ui_border_style: opt.id });
                      }}
                      className={`rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-rule bg-paper text-muted hover:border-rule-2 hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Layout-Dichte */}
            <div className="space-y-2 rounded-xl border border-rule/80 bg-paper-3/60 p-3.5">
              <span className="block text-xs font-medium text-ink-2">
                Layout-Dichte
              </span>
              <div className="flex flex-wrap gap-1.5">
                {UI_DENSITY_OPTIONS.map((opt) => {
                  const active =
                    (draft.ui_density || "comfortable") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        void persistPatch({ ui_density: opt.id });
                      }}
                      className={`rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-rule bg-paper text-muted hover:border-rule-2 hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Fonts Grid */}
          <div className="space-y-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
              <Type className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              Schriftart (Font)
            </span>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
              {UI_FONTS.map((font) => {
                const isSelected = (draft.ui_font || "modern") === font.id;
                return (
                  <button
                    key={font.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      void persistPatch({ ui_font: font.id });
                    }}
                    className={`flex flex-col gap-1 rounded-xl border p-3 text-left transition-all ${
                      isSelected
                        ? "border-accent bg-accent-soft"
                        : "border-rule bg-paper-3/70 hover:border-rule-2 hover:bg-paper-3"
                    }`}
                  >
                    <span
                      style={{ fontFamily: font.family }}
                      className="truncate text-sm font-semibold text-ink"
                    >
                      {font.preview}
                    </span>
                    <span className="truncate text-[11px] text-muted">
                      {font.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Clip-Sound, Custom Sound & Overlay Position */}
          <div className="space-y-3.5 rounded-xl border border-rule/80 bg-paper-3/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-medium text-ink">
                  <Music
                    className="h-3.5 w-3.5 shrink-0 text-accent"
                    aria-hidden="true"
                  />
                  <span>Clip-Sound &amp; Eigener Sound</span>
                </div>
                <p
                  className="mt-1 truncate text-xs text-muted"
                  title={draft.custom_clip_sound_path || undefined}
                >
                  Aktiver Sound:{" "}
                  <strong className="text-ink">
                    {customSoundName
                      ? customSoundName
                      : "Standard: Sanfter tiefer Klang"}
                  </strong>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isPickingSound}
                  onClick={() => void handlePickSoundClick()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-accent/60 bg-accent-soft px-3 text-xs font-medium text-ink transition-colors hover:bg-accent hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  {isPickingSound ? "Öffne…" : "Eigenen Sound hochladen…"}
                </button>

                {customSoundName && (
                  <button
                    type="button"
                    onClick={() => {
                      void persistPatch({ custom_clip_sound_path: "" });
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs font-medium text-muted transition-colors hover:border-accent hover:text-ink"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    Standard
                  </button>
                )}

                <button
                  type="button"
                  aria-pressed={draft.sound_enabled}
                  onClick={() => {
                    void persistPatch({
                      sound_enabled: !settingsRef.current.sound_enabled,
                    });
                  }}
                  className={`inline-flex h-8 items-center gap-2 rounded-xl border px-3.5 text-xs font-medium transition-colors ${
                    draft.sound_enabled
                      ? "border-success bg-success-soft text-success"
                      : "border-rule-2 bg-paper text-muted hover:text-ink"
                  }`}
                >
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {draft.sound_enabled ? "Clip-Sound AN" : "Clip-Sound AUS"}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted">Overlay-Position:</span>
                {[
                  { id: "top-left", label: "Oben links" },
                  { id: "top-right", label: "Oben rechts" },
                ].map((pos) => {
                  const active =
                    (draft.overlay_position || "top-right") === pos.id;
                  return (
                    <button
                      key={pos.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        void persistPatch({ overlay_position: pos.id });
                      }}
                      className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-rule bg-paper text-muted hover:text-ink"
                      }`}
                    >
                      {pos.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={onTestOverlay}
                className="inline-flex h-8 items-center gap-2 rounded-xl border border-accent/60 bg-accent-soft px-3.5 text-xs font-medium text-ink transition-colors hover:bg-accent hover:text-accent-ink"
              >
                <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                Overlay &amp; Sound testen
              </button>
            </div>
          </div>
        </section>

        {/* Auto-Clip (Live-APIs, Vision OCR BETA, Voice-Hype BETA) */}
        <AutoClipSettingsSection
          config={draft.auto_clip_config}
          onChange={(next) => {
            void persistPatch({ auto_clip_config: next });
          }}
        />

        {/* System Diagnostics */}
        <section className="rounded-2xl border border-rule bg-paper-2 p-5 xl:col-span-2">
          <h2 className="mb-3 min-w-0 break-words text-sm font-semibold text-ink">
            System &amp; Backend-Status
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-rule/70 bg-paper-3 p-3.5">
              <div className="flex items-center gap-2 text-xs text-muted">
                <Cpu className="h-4 w-4 text-accent" aria-hidden="true" />
                Capture Pipeline
              </div>
              <p className="mt-1 text-xs font-medium text-ink">
                {appInfo?.capture_backend ?? "Lädt…"}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs tabular-nums text-muted">
                <span>v{appInfo?.version ?? "0.2.0"}</span>
                <span className="border-l border-rule pl-3">
                  {appInfo?.platform ?? "windows"}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-rule/70 bg-paper-3 p-3.5">
              <div className="flex items-center gap-2 text-xs text-muted">
                <Film className="h-4 w-4 text-accent" aria-hidden="true" />
                FFmpeg &amp; FFprobe
              </div>
              {appInfo ? (
                <div className="mt-1 flex flex-wrap items-center gap-3 text-xs font-medium text-ink">
                  <span>
                    FFmpeg: {appInfo.ffmpeg_available ? "Bereit" : "Fehlt"}
                  </span>
                  <span className="border-l border-rule pl-3">
                    FFprobe: {appInfo.ffprobe_available ? "Bereit" : "Fehlt"}
                  </span>
                </div>
              ) : (
                <p className="mt-1 text-xs font-medium text-ink">Lädt…</p>
              )}
              <p className="mt-1 text-xs tabular-nums text-muted">
                Encoder: {appInfo?.available_encoders.join(", ") ?? "Lädt…"}
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
