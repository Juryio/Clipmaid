# Cut & Studio Video Editor Architecture Blueprint (`docs/cut-architecture.md`)

> **Document Purpose:** Authoritative Wave 2 architectural blueprint for upgrading Clipmaid's Cut/Editor module into a non-destructive, multi-track CapCut-Desktop-style studio editor with 100% end-to-end Canvas/WebAudio preview and Rust/FFmpeg export parity.
>
> **Wave & Gate Status:** Wave 2 Deliverable (Pure Architecture — zero source code modifications). Governs **Gate 2** sign-off before Wave 3 & Wave 4 implementation.

---

## 1. System Overview & Integration Boundaries

### 1.1 High-Level Architecture

The upgraded Cut module replaces the single-clip prototype (`EditorView.tsx`, `EditorStudioPanel.tsx`, `EditorTimeline.tsx`, `EditorInspector.tsx`) with a **4-layer non-destructive NLE architecture**:

```text
+-----------------------------------------------------------------------------+
|  App.tsx (Shell: Sidebar, TopBar, Library, Settings, Hotkeys, Toast)        |
+------------------------------------+----------------------------------------+
                                     | EditorViewProps (thin adapter)
                                     v
+-----------------------------------------------------------------------------+
|  src/components/EditorView.tsx (Thin React Adapter)                         |
|  - Bridges ClipItem <-> ProjectState via projectAdapter.ts                  |
|  - Binds Keyboard Shortcuts, Autosave/Metadata Sync & Tauri Export          |
+------+-------------------------------+-------------------------------+------+
       |                               |                               |
       v                               v                               v
+--------------+              +------------------+            +---------------+
| src/editor/  |              | Preview Engine   |            | src/components|
| Pure TS Core |              | - PlaybackCtrl   |            | /editor/*     |
| - types.ts   |              |   (AudioContext  |            | - Workspace   |
| - math.ts    |              |    + rVFC + Pool)|            | - AssetPanel  |
| - commands.ts|              | - CanvasCompositor            | - PlayerMon.  |
| - history.ts |              | - mediaCache.ts  |            | - DetailsInsp.|
| - keyframes  |              +--------+---------+            | - Timeline    |
| - exportBldr |                       |                      +---------------+
+------+-------+                       |
       | TimelineExportPayload         | asset: URLs + LOD APIs
       v                               v
+-----------------------------------------------------------------------------+
|  src/services/tauriBridge.ts  <==IPC==>  src-tauri/src/{commands,lib,ffmpeg}|
|  - studio_export.rs (multi-input FFmpeg graph + progress + LOD + rev proxy) |
|  - asset_protocol_scope: clips_folder + app_cache_dir() + imported media    |
+-----------------------------------------------------------------------------+
```

### 1.2 External Integration Boundaries (Exact Contracts)

1. **`src/App.tsx` ↔ `src/components/EditorView.tsx`:**
   - **Mount condition (`src/App.tsx`):** `activeTab === "editor"` mounts `<EditorView />`; `RightPanel` is hidden (`showRightPanel && activeTab !== "editor"`).
   - **Preserved `EditorViewProps`:**
     - `clip: ClipItem | null`
     - `libraryClips?: ClipItem[]` (newly passed optional array from `App.tsx` `clips` state so the Editor's Media Panel can drag-and-drop or append other recorded clips from the Clipmaid library onto `V1`/`V2`!)
     - `hasPrev: boolean`, `hasNext: boolean`, `onPrevClip: () => void`, `onNextClip: () => void`
     - `onBack: () => void`
     - `onTriggerImport: () => void`
     - `onImportDesktopFiles?: () => Promise<ClipItem[]>` (new native multi-file picker handler in `App.tsx` for Tauri desktop mode; falls back to `onTriggerImport()` in browser preview)
     - `onSaveClipDetails: (clipId: string, patch: Omit<UpdateClipMetadataRequest, "file_path">) => void`
     - `onCaptureSnapshot: (clip: ClipItem, timestampSec: number) => Promise<void>`
     - `onRevealFile: (filePath: string) => void`
     - `onExport: (clip: ClipItem, preset: TrimExportRequest["preset"], params: StudioExportParams, timelinePayload?: TimelineExportPayload) => Promise<ExportResult | null>`
   - **Library Refresh Contract:** When export finishes, `App.tsx:handleExportClip` calls `await refreshLibrary()` so `list_clips` picks up the new `.mp4` in `<clips_folder>/exports/` with `"Export"` badge.

2. **`LibraryView.tsx`, `ClipCard.tsx`, and `RightPanel.tsx`:**
   - **Read-only consumers of `ClipItem`:** `LibraryView` and `ClipCard` only invoke `onSelectClip` and `onOpenEditor(clip)` (`setSelectedClipId` + `setActiveTab("editor")`).
   - **`RightPanel.tsx` Compatibility Invariant:** `RightPanel` reads `clip.trimStartSec`, `clip.trimEndSec`, `clip.audioTracks`, `clip.audioTrackRoles`, and `clip.{game,chat,mic}VolumePct`/`*Muted` (and `fetchClipWaveform` / `fetchClipAudioPreviewTracks`). When the user edits primary clip bounds, aspect ratio, title, description, or per-track volumes/mutes on the main clip in the Editor, `projectToMetadataPatch()` syncs those fields back via `onSaveClipDetails` -> `update_clip_metadata` (updating both `track_volumes`/`track_mutes` and legacy `game_*`/`chat_*`/`mic_*` fields) so `RightPanel` and `ClipCard` remain accurate.

3. **`SettingsView.tsx` & `src-tauri/src/settings.rs`:**
   - **Encoder Coupling:** Export uses `settings.encoder` resolved via `ffmpeg::map_encoder_label_to_codec` (`av1_nvenc`, `hevc_nvenc`, `h264_nvenc`, `*_amf`, `*_qsv`, automatic fallback to `libx264`).
   - **Global Hotkey Conflict Guard:** `hotkeys.rs` registers global Win32 hotkeys (`F8`, `Alt+M`, `Alt+P`, `Alt+R`, `F9`). In the Editor, **never** bind `Alt+M` directly to global OS capture mute conflict without handling focus, OR pause global hotkeys only while recording a keybind in Settings (`setHotkeysPaused`); for Editor-local marker dialog, bind **`Alt + M` inside the focused WebView** with a fallback **`Shift + K`** or call `setHotkeysPaused(true)` while an inline modal/input is open if needed. Additionally, `Ctrl+B`, `Space`, `J`/`K`/`L`, `Delete`, `P`, `N`, `~`, `S`, `Q`, `W` do not collide with any default global hotkeys.

4. **`app_cache_dir()` & Tauri Asset Protocol Scope (`src-tauri/src/lib.rs`, `commands.rs`):**
   - Currently `allow_clips_folder_scope` only authorizes `clips_folder` (`app_handle.asset_protocol_scope().allow_directory(Path::new(clips_folder), true)`).
   - **Required Upgrade:**
     1. On startup (`lib.rs::setup`), resolve `let cache_dir = app.path().app_cache_dir()?` (creating `<app_cache_dir>/clipmaid_editor/`), store it in `AppState`, and authorize `app_handle.asset_protocol_scope().allow_directory(&cache_dir, true)`.
     2. LOD filmstrip sprite sheets, LOD waveform binary `.bin` files, reversed segment proxies (`_rev_*.mp4`), and text overlay temp PNGs live under `app_cache_dir()/clipmaid_editor/` (preventing `<clips_folder>` storage quota pollution in `get_storage_stats`).
     3. Existing `.clipmaid_thumbs/*.jpg` and `_a{idx}_v2.m4a` stay valid in `<clips_folder>/.clipmaid_thumbs/` for `list_clips` and `RightPanel.tsx`.

5. **Desktop File Import Path Resolution:**
   - **Current Gap:** `App.tsx:handleImportFile` uses `<input type="file">`, yielding a browser `blob:` URL with `filePath: undefined`, disabling FFmpeg export, waveforms, and filmstrips on imported files.
   - **New Desktop Import Contract:**
     - Add Rust command `pick_media_files(app_handle, state) -> Result<Vec<ImportedMediaInfo>, String>` (Windows `OpenFileDialog` with `Multiselect = true` accepting `.mp4;.mkv;.webm;.mov;.mp3;.wav;.ogg;.flac;.m4a;.aac;.png;.jpg;.jpeg;.webp`), plus `probe_media_asset(file_path, app_handle, state) -> Result<ImportedMediaInfo, String>` for drag-and-drop OS file paths.
     - Both commands canonicalize each path, register it in `AppState::allowed_media_paths: Arc<Mutex<HashSet<PathBuf>>>`, call `app_handle.asset_protocol_scope().allow_file(&canon_path)`, probe media via `ffprobe` (or image dimensions for images), and return `{ file_path, file_name, kind, duration_sec, width, height, fps, audio_tracks }`.
     - `validate_media_path(file_path, &clips_folder, &allowed_media_paths)` authorizes paths inside `clips_folder` **or** explicitly registered in `allowed_media_paths`, preserving security against arbitrary path traversal while allowing desktop imports from anywhere on disk.
     - Browser preview (`!isTauri()`) preserves `<input type="file">` + `URL.createObjectURL` fallback.

6. **Multi-Track Audio Integration (`audio_track_roles`, `track_volumes`, `track_mutes`, `.m4a` preview tracks):**
   - Preserve `get_clip_audio_preview_tracks` (`extract_audio_preview_tracks` in `src-tauri/src/ffmpeg/mod.rs`), which returns `vec![None, Some(path_1), Some(path_2), ...]` for audio streams `0..min(count, 8)`.
   - **Playback Routing:**
     - Stream `0` is played by the video clip's pooled `<video>` element routed through Web Audio `MediaElementAudioSourceNode -> GainNode -> StereoPanner/MasterGain`.
     - Streams `1..N` are played by synchronized hidden `<audio>` elements (from `.m4a` preview tracks) each routed through its own `GainNode`, mapped 1:1 to `clip.audioTrackRoles[idx]` (`"game"`, `"chat"`, `"mic"`, or app name like `"Discord"`, `"Spotify"`).
     - When the user invokes **Extract Audio (`Shift + S`)**, the embedded audio tracks are detached onto dedicated `AudioClip` lanes (`A1`, `A2`, ...) referencing the same `MediaAsset` + `audioStreamIndex`, and the parent `VideoClip` sets `audioDetached: true` (muting its `<video>` gain node in preview and omitting its audio streams in export so audio is not doubled).

---

## 2. Scope Boundary ("No Dummy UI" Policy)

Every visible tab, button, slider, badge, and shortcut in the Editor UI **must** execute end-to-end in **both** real-time Canvas2D/WebAudio preview **and** Rust/FFmpeg export.

### 2.1 In-Scope Matrix (100% End-to-End Preview + FFmpeg Export)

| Category | Feature / Control | Real-Time Preview (Canvas2D + WebAudio) | Rust / FFmpeg Export (`studio_export.rs`) |
| :--- | :--- | :--- | :--- |
| **Workspace** | 4-Quadrant Docked Layout, Split-Pane Drag Dividers, Reset Layout | CSS Grid + pointer resize deltas stored in ephemeral layout state | N/A (UI chrome) |
| **Asset Panel (P1)** | `Media` (Local Import, Library Clips, Images), `Audio` (Local Audio, Extracted), `Text` (Default + Style Presets), `Transitions`, `Filters`, `Adjustment` | Drag onto timeline or click `+` inserts `Clip`/`Transition` into `ProjectState` | Exported as multi-input FFmpeg graph (`-i` per unique `MediaAsset` file) |
| **Player (P2)** | Magnification (`Fit`, `50%`, `100%`, `200%`), Aspect (`Original`, `16:9`, `9:16`, `1:1`, `4:5`, `4:3`), SMPTE `HH:MM:SS:FF`, Transport (`Home/End/←/→/Space/J/K/L`), Snapshot, Fullscreen | Canvas2D compositor at `CanvasSettings` dims; interactive 8-handle + rotation box + snap guides | Output resolution & aspect ratio matching `CanvasSettings` (auto-720p cap only on Discord presets if bitrate `< 2500 kbps`) |
| **Transitions** | `Cross Dissolve` (`dissolve`), `Dip to Black` (`fadeblack`), `Slide Left/Right/Up/Down` (`slideleft`/`slideright`/`slideup`/`slidedown`), `Zoom` (`zoomin`) | Dual-clip overlap evaluation at `p ∈ [0,1]`: alpha blend (`dissolve`), black midpoint (`fadeblack`), translated slide rects (`slide*`), center-scale zoom (`zoomin`) + equal-power WebAudio crossfade | `xfade=transition=<type>:duration=<d>:offset=<off>` + `acrossfade=d=<d>` (overlap clamped `<= 0.45 * min(leftDur, rightDur)`) |
| **Adjustments & Filters** | Adjustments: `Brightness` (`-100..+100`), `Contrast` (`-100..+100`), `Saturation` (`-100..+100`), `Temperature` (`-50..+50`), `Vignette` (`0..100`); Filters: `none`, `cinematic`, `vivid`, `warm`, `cool`, `bw`, `vintage`, `crisp` + `Intensity` (`0..100%`); **Adjustment Layer** clip | Per-layer / adjustment-layer Canvas2D color filter (`ctx.filter` for brightness/contrast/saturate + temperature RGBA tint/channel matrix + radial vignette gradient) blended by `Intensity` | `eq=brightness:contrast:saturation`, `colorbalance` (preset + temp shift), `vignette=angle=PI/5*strength`; blended via `split[a][b];[b]<fx>[f];[a][f]blend=all_expr='A*(1-i)+B*i'` when `intensity < 100%`; Adjustment Layer applies to composited stack `[under]` |
| **Transform & Crop** | `Position X/Y`, `Scale X/Y` (Uniform lock), `Rotation` (`°`), `Opacity` (`0..100%`), `Flip H/V`, `Crop` (`x,y,w,h` normalized `0..1`) | Canvas2D `ctx.translate` + `ctx.rotate` + `ctx.scale(flipH?-sx:sx, flipV?-sy:sy)` + `ctx.globalAlpha` + source `drawImage` crop rect | `crop=iw*cw:ih*ch:iw*cx:ih*cy`, `hflip`/`vflip`, `scale=w:h:eval=frame`, `rotate=rad:ow=rotw(rad):oh=roth(rad):fillcolor=none`, `format=yuva420p,geq=a='alpha(X,Y)*op'` (when opacity < 1), `overlay=x:y` |
| **Speed** | `Normal` (`0.25x–4.0x` + presets `0.25x`, `0.5x`, `1x`, `1.5x`, `2x`, `4x`), `Keep Pitch` toggle, strict duration coupling `dur = (sourceOut - sourceIn) / speed` | `media.playbackRate = speed`, `media.preservesPitch = keepPitch`; timeline duration updates immediately (rippling `V1` if Magnet ON) | Video `setpts=PTS/<speed>`; Audio `atempo` chain when `keepPitch == true`, or `asetrate=48000*<speed>,aresample=48000` when `keepPitch == false` |
| **Audio** | `Volume` (`-∞ dB` to `+20 dB`; `0 dB = 100%`), `Fade In/Out` (`s`), `Mute` (`Ctrl+M`), per-stream track role gain/mute | WebAudio `GainNode` (`gain = dB <= -60 ? 0 : 10^(dB/20)`) with `linearRampToValueAtTime` fades; handles `> 1.0` boost cleanly | `volume=<expr>:eval=frame` (supporting static dB, keyframes, and `afade=t=in`/`out`) + `adelay` placement + `amix` |
| **Text** | `Content`, `Font` (Windows fonts: `Segoe UI`, `Bahnschrift`, `Cascadia Code`, `Georgia`, `Impact`), `Size`, `Bold`/`Italic`, `Color`, `Outline/Stroke`, `Background Box` (color, opacity, padding, radius), `Shadow`, `Alignment` (`left/center/right`), `In/Out Animations` (`none`, `fade`, `slide-up`, `slide-down`, `scale-up`) | Drawn directly via shared pure `renderTextLayerToContext(ctx, clip, localTime)` in Canvas2D compositor | **100% WYSIWYG Parity:** `exportBuilder.ts` rasterizes each text clip (using the exact same `renderTextLayerToContext` at export resolution) to a transparent PNG in `app_cache_dir()/clipmaid_editor/tmp_txt_*.png` and FFmpeg composites it via `overlay` + animated `x/y/scale/fade` expressions! (`drawtext` kept for legacy `TrimExportRequest` fallback) |
| **Timeline Ops** | `Main Track Magnet (P)`, `Auto Snapping (N)`, `Track Linkage (~)`, `Preview Axis (S)`, `Split (Ctrl+B / Ctrl+Shift+B / Blade B)`, `Edge-Trim`, `Ripple Delete (Del/Q/W)`, `Slip`, `Slide`, `Copy/Paste/Duplicate`, `Multi-Select (Marquee/Ctrl/Shift/[/]/Ctrl+A)`, `Group/Ungroup (Ctrl+G/Ctrl+Shift+G)`, `Freeze Frame`, `Extract Audio (Shift+S)`, `Markers (M/Alt+M/Shift+M)` | Pure immutable `commands.ts` state transitions updating `ProjectState` in `<1ms` + `HistoryManager` single-transaction `pointerup` commits | Reflected 1:1 in `TimelineExportPayload` tracks, clips, transitions, and `adelay`/`concat`/`overlay` timestamps |
| **Basic Keyframes** | Keyframe `◇` toggles on `positionX`, `positionY`, `scaleX`, `scaleY`, `rotation`, `opacity`, `volume` (dB); Easing: `linear`, `ease-in`, `ease-out`, `ease-in-out`, `step` | `evaluateKeyframeChannel(channel, localTime)` interpolates every frame in `CanvasCompositor` & WebAudio `GainNode` | `compileKeyframeFfmpegExpr()` emits piecewise FFmpeg `if(between(t,t0,t1), ...)` expressions evaluated per-frame on `overlay`, `scale`, `rotate`, `geq`, `volume` |
| **Reverse (Scoped)** | Reverse button on Toolbar / Inspector for `VideoClip` / `AudioClip` (`<= 120s` segment duration) | Rust `generate_reversed_proxy` pre-renders cached reversed `.mp4` (`-vf reverse -af areverse`) in `app_cache_dir()`; Player plays cached reversed proxy forward smoothly! | Native FFmpeg `reverse` + `areverse` filter on the trimmed segment (`[sv]` / `[sa]`) |

### 2.2 Honest Evaluation of `Reverse` vs. `Compound Clips` & Explicit Exclusions

- **`Reverse` — INCLUDED (Scoped):** Chromium `<video>` cannot play `playbackRate < 0`. Rather than shipping a broken preview or omitting a core game-clip gag feature, `Reverse` is supported for clips/segments `<= 120s` by generating an asynchronous FFmpeg `reverse,areverse` proxy in `app_cache_dir()` (showing a clean loading spinner badge on the clip until ready, typically `< 1.5s` for 15–30s clips) and applying `reverse,areverse` natively in export. Segments `> 120s` show a clear tooltip (`"Clips über 120s erst teilen, um Rückwärts zu aktivieren"`).
- **`Compound Clips` — EXPLICITLY EXCLUDED:** Nested sub-timelines (`Alt+G` / drill-down editors) introduce recursive clocks, recursive filter graphs, and recursive asset lifetime hazards for minimal value in a game-clip editor. **Group / Ungroup (`Ctrl+G` / `Ctrl+Shift+G` via `groupId`)** is implemented instead to synchronize multi-track clip moves, copies, and deletes cleanly. No `Compound Clip` button or shortcut will appear in the UI.
- **Explicitly Excluded CapCut Features (Zero Dummy Tabs/Buttons):**
  - Cloud Stock Media Library, Cloud Project Sync, CapCut Templates
  - AI Body Cutout, Chroma Key, Smart Matting, Face Retouch / Beauty
  - Cloud Speech-to-Text Auto Captions, Text-to-Speech, Voice Changer, Vocal Isolation, Beat Detection, Noise Reduction
  - Sticker / Emoji Packs, Video VFX / Body Effects Store, Blend Modes (`Multiply`, `Screen`, etc.), Optical Flow (`minterpolate`)
  - `.cube` LUT Store, HSL Sliders, Color Wheels, Tone Curves (`Highlights`/`Shadows`/`Fade`/`Sharpness`/`Hue` excluded — only the 5 Adjustments `Brightness`, `Contrast`, `Saturation`, `Temperature`, `Vignette` + 7 Filter Presets are rendered)
  - Speed Curves / Velocity Ramping (`Montage`, `Hero`, `Bullet`) & Keyframe Bezier Curve Modal (`Alt+K` freehand spline editor)
  - In-Editor Voiceover Microphone Recording & Waveform Auto-Sync

---

## 3. Visual Design System & Token Reconciliation

### 3.1 Reconciling `src/tokens.css`, `design.md`, and the Purple/Blue/Magenta Mandate

As audited in `wave2_repo_stack.md`, three tensions exist today:
1. `DEFAULT_SETTINGS.ui_theme` is `"arctic"` (muted slate), while `tokens.css` also includes `warm-dark` / `amber` (orange/amber) and `--color-track-mic` (`hue 80` amber).
2. `design.md` mandates `rounded-none` geometry, zero raw hex/Tailwind palette classes, no `font-mono`, and no `–`/`—`/`·` punctuation, whereas existing components use `rounded-xl`/`rounded-2xl` and `EditorStudioPanel.tsx` uses raw hexes + `bg-gradient-br`.
3. The Cut/Editor overhaul requires a **high-contrast dark-mode studio UI using purple, blue, and magenta accents — explicitly NO orange as primary accent**.

### 3.2 Studio Design Rules (Mandatory for Wave 4)

1. **Preserve Existing App Themes, Add Studio Accent Tokens in `src/tokens.css`:**
   - Do **not** break user-selectable `SettingsView` themes (`sand-light`, `daylight`, `matcha-light`, `arctic`, `midnight`, `cyber`, etc.).
   - Default dark theme for new installs or Editor studio override: Add `:root[data-theme="studio"]` (or enhance `cyber`/`midnight` and set `.editor-studio` semantic variables in `src/tokens.css`) using deep obsidian surfaces and **purple/blue/magenta accents** (zero orange primary or track accent inside the editor!):
     - `--color-editor-bg: oklch(11.5% 0.016 268)` (Deep surround `#111218` equivalent in OKLCH)
     - `--color-editor-panel: oklch(16% 0.02 268)` (Panel surface)
     - `--color-editor-panel-2: oklch(20% 0.022 268)` (Elevated toolbar / track header)
     - `--color-editor-panel-3: oklch(24.5% 0.025 268)` (Interactive control / hover)
     - `--color-editor-accent: oklch(72% 0.145 292)` (Primary Purple `#A855F7`-class OKLCH, high contrast against dark text/surfaces)
     - `--color-editor-accent-blue: oklch(70% 0.13 248)` (Electric Blue for video/playhead/snap)
     - `--color-editor-accent-magenta: oklch(72% 0.155 328)` (Magenta for keyframes, text/adjustment highlights, hover accents)
     - `--color-editor-clip-video: oklch(27% 0.065 252)` / border `oklch(62% 0.13 250)` (Blue)
     - `--color-editor-clip-audio: oklch(26% 0.06 196)` / border `oklch(68% 0.11 196)` (Cyan-Teal)
     - `--color-editor-clip-text: oklch(27% 0.075 302)` / border `oklch(68% 0.14 302)` (Purple)
     - `--color-editor-clip-adjust: oklch(27% 0.075 330)` / border `oklch(70% 0.145 330)` (Magenta — replacing orange/amber!)
     - `--color-editor-clip-freeze: oklch(26% 0.06 270)` / border `oklch(66% 0.12 270)` (Indigo)
     - `--color-editor-playhead: oklch(88% 0.04 290)` (Crisp high-contrast hairline)
   - Inside `.editor-studio` (root class on `EditorWorkspace`), override `--color-accent`, `--color-accent-2`, `--color-accent-soft`, `--color-focus`, `--color-track-mic` (remapped from amber hue `80` to magenta hue `328` so **zero orange** appears in Editor tracks/badges!) while leaving Dashboard/Settings themes intact.
2. **`design.md` Compliance Inside All Editor Components:**
   - **Zero raw hex/rgba literals** in TSX/CSS (only `src/tokens.css` defines OKLCH values; Canvas2D draws by reading resolved `getComputedStyle(el).getPropertyValue(...)` once per theme change; user-selected *text overlay colors* in `TEXT_SWATCHES` are data values exported to video, not UI chrome).
   - **Zero default Tailwind color classes** (`zinc-*`, `violet-*`, `amber-*`, `sky-*`, `rose-*`, `black/*`, `white/*`).
   - **Square-cut Studio Geometry (`rounded-none` / `1px` crisp borders):** Scope `.editor-studio { --radius-card: 0px; --radius-control: 2px; --radius-badge: 2px; }` in `src/index.css` so the Editor cleanly honors `design.md`'s square-cut studio NLE aesthetic without breaking `section`/`article` styling on Dashboard/Settings.
   - **Typography & Accessibility:** `tabular-nums` on all timecodes (`00:00:00:00`) and sliders; no `font-mono`; no `uppercase tracking-*` on labels `<= 15px`; never `outline-none` (rely on `:focus-visible`); never `–`/`—`/`·` separators in UI labels (use `gap-*` or `border-l border-rule pl-2`).

---

## 4. Central `ProjectState` Data Model & IPC Contract

All canonical editor state lives in `src/editor/types.ts` (and mirrored IPC export structs in `src/types/clipmaid.ts` & `src-tauri/src/ffmpeg/studio_export.rs`).

### 4.1 Canonical `ProjectState` & Sub-Types

```ts
export type Seconds = number; // Quantized via snapToFrame(sec, project.canvas.fps) on discrete edits

export type StudioAspectRatio = "original" | "16:9" | "9:16" | "1:1" | "4:5" | "4:3";

export type StudioTransitionType =
  | "dissolve"
  | "fadeblack"
  | "slideleft"
  | "slideright"
  | "slideup"
  | "slidedown"
  | "zoomin";

export type StudioFilterPresetId =
  | "none"
  | "cinematic"
  | "vivid"
  | "warm"
  | "cool"
  | "bw"
  | "vintage"
  | "crisp";

export type EasingMode = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "step";

export type AnimatableProperty =
  | "positionX"
  | "positionY"
  | "scaleX"
  | "scaleY"
  | "rotation"
  | "opacity"
  | "volumeDb";

export interface Keyframe {
  id: string;
  localTime: Seconds; // 0 <= localTime <= clip.duration
  value: number;
  easing: EasingMode;
}

export type KeyframeMap = Partial<Record<AnimatableProperty, Keyframe[]>>; // Each array sorted ascending by localTime

export interface AudioStreamInfo {
  index: number;
  role: string;       // "game" | "chat" | "mic" | app display name
  channels: number;
  sampleRate: number;
}

export interface MediaAsset {
  id: string;
  kind: "video" | "audio" | "image";
  name: string;
  filePath?: string;           // Undefined only in non-Tauri browser preview
  assetUrl: string;            // convertFileSrc(filePath) or blob: URL
  reversedProxyUrl?: string;   // Cached in app_cache_dir() when Reverse is requested
  reversedProxyPath?: string;
  durationSec: Seconds;        // For images, default 5.0 (infinitely trimmable)
  fps: number;
  width: number;
  height: number;
  hasVideo: boolean;
  audioStreams: AudioStreamInfo[];
}

export interface ClipTransform {
  positionX: number;           // Pixels from canvas center (0 = centered)
  positionY: number;
  scaleX: number;              // Percentage (100 = 100%)
  scaleY: number;
  uniformScale: boolean;
  rotation: number;            // Degrees (-360..360+)
  opacity: number;             // 0..100
  flipH: boolean;
  flipV: boolean;
  crop: { x: number; y: number; width: number; height: number }; // Normalized 0..1
}

export interface ClipAdjustments {
  filterPreset: StudioFilterPresetId;
  filterIntensity: number;     // 0..100
  brightness: number;          // -100..100 (0 = neutral)
  contrast: number;            // -100..100 (0 = neutral)
  saturation: number;          // -100..100 (0 = neutral)
  temperature: number;         // -50..50 (0 = neutral)
  vignette: number;            // 0..100 (0 = off)
}

export interface ClipAudioSettings {
  volumeDb: number;            // -60 (treated as -Inf silence) .. +20 dB (0 = unity 100%)
  muted: boolean;
  fadeInSec: Seconds;
  fadeOutSec: Seconds;
  /** Per-stream volume/mute for multi-track captured clips, keyed by role ("game", "chat", "mic", or app name) */
  trackVolumesPct: Record<string, number>; // 0..200
  trackMutes: Record<string, boolean>;
}

export type TextAnimationPreset = "none" | "fade" | "slide-up" | "slide-down" | "scale-up";

export interface TextStyle {
  content: string;
  fontFamily: "Segoe UI" | "Bahnschrift" | "Cascadia Code" | "Georgia" | "Impact";
  fontSize: number;            // Canvas-relative px at 1080p height baseline
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
  color: string;               // #RRGGBB
  outlineColor: string;
  outlineWidth: number;        // 0..12
  bgColor: string;
  bgOpacity: number;           // 0..1
  bgPadding: number;           // 0..32
  bgRadius: number;            // 0..24
  shadowColor: string;
  shadowBlur: number;          // 0..24
  shadowOffsetX: number;
  shadowOffsetY: number;
  inAnimation: TextAnimationPreset;
  inDurationSec: Seconds;
  outAnimation: TextAnimationPreset;
  outDurationSec: Seconds;
}

export interface BaseClip {
  id: string;
  trackId: string;
  startTime: Seconds;          // Canonical timeline start >= 0
  duration: Seconds;           // Canonical timeline duration >= 1 / fps
  groupId?: string;
  linkedClipId?: string;
  keyframes: KeyframeMap;
}

export interface VideoClip extends BaseClip {
  kind: "video";
  assetId: string;
  sourceIn: Seconds;
  sourceOut: Seconds;          // duration === (sourceOut - sourceIn) / speed
  speed: number;               // 0.25..4.0
  keepPitch: boolean;
  reversed: boolean;
  audioDetached: boolean;
  transform: ClipTransform;
  adjustments: ClipAdjustments;
  audio: ClipAudioSettings;
}

export interface AudioClip extends BaseClip {
  kind: "audio";
  assetId: string;
  audioStreamIndex: number;
  audioRole: string;
  sourceIn: Seconds;
  sourceOut: Seconds;
  speed: number;
  keepPitch: boolean;
  reversed: boolean;
  audio: ClipAudioSettings;
}

export interface ImageClip extends BaseClip {
  kind: "image";
  assetId: string;
  transform: ClipTransform;
  adjustments: ClipAdjustments;
}

export interface FreezeClip extends BaseClip {
  kind: "freeze";
  assetId: string;
  freezeSourceTime: Seconds;   // Exact source frame timestamp
  transform: ClipTransform;
  adjustments: ClipAdjustments;
}

export interface TextClip extends BaseClip {
  kind: "text";
  style: TextStyle;
  transform: ClipTransform;    // Position X/Y, Scale, Rotation, Opacity
}

export interface AdjustmentClip extends BaseClip {
  kind: "adjustment";
  label: string;
  adjustments: ClipAdjustments;
}

export type Clip =
  | VideoClip
  | AudioClip
  | ImageClip
  | FreezeClip
  | TextClip
  | AdjustmentClip;

export type TrackKind = "video" | "audio" | "text" | "adjustment";

export interface Track {
  id: string;
  kind: TrackKind;
  role: "main" | "overlay" | "audio" | "text" | "adjustment";
  name: string;
  zIndex: number;              // Render order: V1=0, V2=1..., Text/Adjustment higher
  visible: boolean;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  clipIds: string[];           // Maintained sorted by startTime
}

export interface Transition {
  id: string;
  trackId: string;
  leftClipId: string;
  rightClipId: string;
  type: StudioTransitionType;
  durationSec: Seconds;        // Default 0.5, clamped <= 0.45 * min(left.duration, right.duration)
}

export interface Marker {
  id: string;
  timeSec: Seconds;
  label: string;
  color: "purple" | "blue" | "magenta" | "cyan" | "white";
  clipId?: string;
}

export interface CanvasSettings {
  aspectRatio: StudioAspectRatio;
  width: number;               // e.g. 1920, 1080, 1440
  height: number;              // e.g. 1080, 1920, 1440
  fps: number;                 // Default from source clip or settings.fps (e.g. 60)
  backgroundMode: "black" | "color" | "blur";
  backgroundColor: string;     // #RRGGBB when backgroundMode === "color"
}

export interface ProjectState {
  id: string;
  version: 1;
  name: string;
  sourceClipId?: string;       // Original ClipItem.id for metadata sync
  sourceFilePath?: string;     // Original ClipItem.filePath
  canvas: CanvasSettings;
  assets: Record<string, MediaAsset>;
  tracks: Record<string, Track>;
  trackOrder: string[];        // Top-to-bottom visual order (overlays/text above V1, audio below V1)
  clips: Record<string, Clip>;
  transitions: Record<string, Transition>;
  markers: Marker[];
}
```

### 4.2 Ephemeral Viewport & History State (Strictly Excluded from Undo Stack)

```ts
export type CursorMode = "select" | "blade" | "select-left" | "select-right";
export type PreviewMagnification = "fit" | 0.5 | 1 | 2;

export interface SnapGuide {
  axis: "timeline" | "canvas-x" | "canvas-y";
  position: number;            // Seconds on timeline or normalized canvas coord
}

export interface TimelineViewportState {
  playheadSec: Seconds;
  isPlaying: boolean;
  shuttleRate: number;         // 0 when paused/normal, -4|-2|-1|1|2|4 during J/K/L
  pixelsPerSecond: number;     // Dynamic zoom (computed min/max from project duration)
  scrollLeftPx: number;
  scrollTopPx: number;
  viewportWidthPx: number;
  viewportHeightPx: number;
  cursorMode: CursorMode;
  previewAxisEnabled: boolean;
  previewAxisSec: Seconds | null;
  magnetEnabled: boolean;      // Default true (Main Track V1 ripple)
  snappingEnabled: boolean;    // Default true (Auto Snapping)
  linkageEnabled: boolean;     // Default true (Linked overlays/audio follow V1)
  previewMagnification: PreviewMagnification;
  inPointSec: Seconds | null;
  outPointSec: Seconds | null;
  selectedClipIds: string[];
  selectedTransitionId: string | null;
  selectedMarkerId: string | null;
  snapGuides: SnapGuide[];
  activeDragDraft: ProjectState | null; // High-frequency 60fps pointermove preview before pointerup commit
}

export interface HistoryEntry {
  label: string;               // e.g., "Split Clip", "Trim Edge", "Move Clip"
  before: ProjectState;
  after: ProjectState;
  coalesceKey?: string;        // e.g., "nudge:clip-1" or "slider:clip-1:brightness"
  timestampMs: number;
}

export interface HistoryState {
  past: HistoryEntry[];        // Capped at 100 entries
  future: HistoryEntry[];
  transactionBaseline: { label: string; state: ProjectState } | null;
}
```

> **Undo/Redo Transaction Rule:** Every drag operation (timeline clip move, edge trim, slip, transition resize, canvas transform drag, Inspector slider scrub) calls `beginTransaction(label, project)` on `pointerdown`, updates `activeDragDraft` at 60fps during `pointermove` (zero history allocation), and calls `commitTransaction(finalProject)` on `pointerup` (no-op if reference/deep-equal unchanged) or `cancelTransaction()` on `pointercancel` / `Escape`.

### 4.3 Rust / IPC `TimelineExportPayload` Contract

To preserve backward compatibility with `trim_and_export_clip` while supporting full multi-asset / multi-track / keyframed studio exports, add a new command **`export_timeline_project`** accepting `TimelineExportPayload` (and keep `trim_and_export_clip` intact for callers/tests).

```ts
export interface ExportMediaInput {
  id: string;
  file_path: string;
  kind: "video" | "audio" | "image";
  audio_streams: number;
  audio_track_roles: string[];
}

export interface ExportKeyframePoint {
  time_sec: number;            // Clip-local seconds (0..duration)
  value: number;
  easing: EasingMode;
}

export interface ExportKeyframeChannels {
  position_x?: ExportKeyframePoint[];
  position_y?: ExportKeyframePoint[];
  scale_x?: ExportKeyframePoint[];
  scale_y?: ExportKeyframePoint[];
  rotation?: ExportKeyframePoint[];
  opacity?: ExportKeyframePoint[];
  volume_db?: ExportKeyframePoint[];
}

export interface ExportTimelineClip {
  id: string;
  kind: "video" | "audio" | "image" | "freeze" | "text" | "adjustment";
  track_id: string;
  z_index: number;
  input_id?: string;           // References ExportMediaInput.id (for video/audio/image/freeze)
  raster_png_path?: string;    // Pre-rendered Canvas2D PNG in app_cache_dir() for kind === "text"
  start_sec: number;           // Output timeline placement
  duration_sec: number;
  source_in_sec: number;       // For video/audio/freeze
  source_out_sec: number;
  speed: number;
  keep_pitch: boolean;
  reversed: boolean;
  audio_detached: boolean;
  audio_stream_index?: number; // When kind === "audio"
  transform?: {
    position_x: number;
    position_y: number;
    scale_x: number;
    scale_y: number;
    rotation: number;
    opacity: number;
    flip_h: boolean;
    flip_v: boolean;
    crop: { x: number; y: number; width: number; height: number };
  };
  adjustments?: {
    filter_preset: StudioFilterPresetId;
    filter_intensity: number;
    brightness: number;
    contrast: number;
    saturation: number;
    temperature: number;
    vignette: number;
  };
  audio?: {
    volume_db: number;
    muted: boolean;
    fade_in_sec: number;
    fade_out_sec: number;
    track_volumes_pct: Record<string, number>;
    track_mutes: Record<string, boolean>;
  };
  text_anim?: {
    in_animation: TextAnimationPreset;
    in_duration_sec: number;
    out_animation: TextAnimationPreset;
    out_duration_sec: number;
  };
  keyframes: ExportKeyframeChannels;
}

export interface ExportTimelineTransition {
  track_id: string;
  left_clip_id: string;
  right_clip_id: string;
  transition_type: StudioTransitionType;
  duration_sec: number;
}

export interface TimelineExportPayload {
  project_name: string;
  output_dir_hint?: string;
  preset: "lossless" | "high_quality" | "discord_10mb" | "discord_25mb";
  in_point_sec?: number;
  out_point_sec?: number;
  canvas: {
    width: number;
    height: number;
    fps: number;
    aspect_ratio: StudioAspectRatio;
    background_mode: "black" | "color" | "blur";
    background_color: string;
  };
  inputs: ExportMediaInput[];
  clips: ExportTimelineClip[];
  transitions: ExportTimelineTransition[];
  temp_files_to_cleanup: string[]; // e.g. rasterized text PNGs in app_cache_dir()
}
```

> **FFmpeg Lossless Fast-Path Rule:** `export_timeline_project` checks `can_lossless_stream_copy(&payload)`: true **only** when `preset == "lossless"`, there is 1 video+audio clip on `V1` (`inputs.len() == 1`, `clips.len() == 1`), no transitions, no text/image/freeze/adjustment clips, `speed == 1.0`, `!reversed`, neutral transform/adjustments, `aspect_ratio == "original"`, and no keyframes. Otherwise it executes the full `-filter_complex` pipeline with `-progress pipe:1` emitting `"clipmaid://export-progress"` `{ progressPct, outTimeSec }` events!

---

## 5. Clean Layer Separation & Exact File List

### 5.1 Core Engine (`src/editor/`) — Pure TypeScript (Zero React Coupling)

| File | Responsibility |
| :--- | :--- |
| `src/editor/types.ts` | Canonical `ProjectState`, `MediaAsset`, `Track`, `Clip` union, `Transition`, `Marker`, `CanvasSettings`, `KeyframeMap`, `TimelineViewportState`, `HistoryState`. |
| `src/editor/math.ts` | `snapToFrame`, `timeToPx`, `pxToTime`, `computeZoomScrollLeft`, `formatSmpteTimecode`, `parseSmpteTimecode`, `dbToLinearGain`, `linearGainToDb`, `computeEdgeTrim`, `computeSplitClip`, `computeSlipEdit`, `computeSnappingCandidates`, `clampTransitionDuration`, `computeProjectDuration`. |
| `src/editor/keyframes.ts` | `evaluateEasing`, `evaluateKeyframeChannel`, `evaluateClipTransform`, `evaluateClipVolumeDb`, `upsertKeyframe`, `removeKeyframe`, `compileKeyframeFfmpegExpr`. |
| `src/editor/commands.ts` | Pure state reducers for all timeline & inspector operations (`splitClip`, `splitAllAtTime`, `trimClipEdge`, `rippleDelete`, `rippleTrimLeft`, `rippleTrimRight`, `moveClips`, `slipClip`, `insertFreezeFrame`, `extractAudio`, `toggleReverse`, `setTransition`, `applyTransitionToAll`, `pasteClips`, `duplicateClips`, `groupClips`, `ungroupClips`, `addMarker`, `updateMarker`, `deleteMarker`, `addClipFromAsset`, `applyMainTrackMagnet`, `enforceLinkage`). |
| `src/editor/history.ts` | `createHistoryState`, `beginTransaction`, `commitTransaction`, `cancelTransaction`, `pushHistory`, `undoHistory`, `redoHistory` (`400ms` coalesce + 100-entry cap). |
| `src/editor/shortcuts.ts` | Declarative Windows NLE shortcut table + `resolveShortcutAction(keyboardEvent, viewport)` (ignores editable inputs/textareas unless `Escape`/`Ctrl+Enter`). |
| `src/editor/mediaCache.ts` | L1 `ImageBitmap` LRU cache (`maxTiles = 384`, calls `bitmap.close()` on eviction), LOD interval selector (`5.0 / 2.0 / 0.5 / 0.1s`), multi-res `Int16Array` waveform peak selector (`O(viewportWidthPx)`). |
| `src/editor/playbackEngine.ts` | Master Clock (`AudioContext.currentTime` + `outputLatency`), `requestVideoFrameCallback`, drift correction (`<=30ms` deadband, `30..400ms` `playbackRate` micro-nudge, `>400ms` guarded seek), anti-seek-storm (`isSeeking` + `pendingSeekTime` + `fastSeek` while dragging), decoder pool (`max 6` active `<video>` elements), WebAudio `GainNode` multi-track routing. |
| `src/editor/exportBuilder.ts` | Pure `buildTimelineExportPayload(project, preset, viewport)` + Canvas2D text PNG rasterizer (`renderTextClipToPngBytes` via Tauri temp cache command) + output-timeline time normalization. |
| `src/editor/projectAdapter.ts` | `clipItemToInitialProject(clip, settings)` and `projectToMetadataPatch(project, originalClip)` + `resolveCanvasDimensions(aspect, srcW, srcH)`. |

### 5.2 Preview Compositor & UI Components (`src/components/editor/` + Thin `EditorView.tsx`)

| File | Responsibility |
| :--- | :--- |
| `src/components/editor/CanvasCompositor.ts` | Pure Canvas2D frame compositor + `renderTextLayerToContext()` (shared with `exportBuilder.ts`), background fill (black/color/blur), `zIndex` track stacking, transition shaders/blending, adjustment layers, transforms, crop. |
| `src/components/editor/EditorWorkspace.tsx` | 4-quadrant resizable split-pane layout (`col-resize`/`row-resize`, persisted ratios in `localStorage` + Reset Layout), Top Studio Header Bar (Project Name, Save status, Undo/Redo, Shortcuts Modal button, Export CTA), Export Modal, Shortcuts Modal. |
| `src/components/editor/AssetToolPanel.tsx` | Panel 1 (Top-Left): Category tabs (`Media`, `Audio`, `Text`, `Transitions`, `Filters`, `Adjustment`), sub-nav tree, search input, card grid with `+` add button and HTML5/pointer drag-and-drop onto timeline. |
| `src/components/editor/PlayerMonitor.tsx` | Panel 2 (Top-Center): Monitor strip (`Player`, magnification `Fit/50%/100%/200%`), Canvas2D viewport mount, bottom transport bar (editable `HH:MM:SS:FF`, `Home/←/Space/→/End`, Aspect Ratio selector, Snapshot button, Fullscreen toggle). |
| `src/components/editor/TransformOverlay.tsx` | Interactive 8-handle scale + top rotation lollipop bounding box over active visual/text clip, center/edge alignment snap guides, double-click inline text editing, interactive Crop mode (`Ctrl+Shift+C`). |
| `src/components/editor/DetailsInspector.tsx` | Panel 3 (Top-Right): Context-dependent tab header (`Details`) routing to modular inspector sub-panels based on selection. |
| `src/components/editor/inspector/*` | `KeyframeButton.tsx`, `VideoTab.tsx`, `AudioTab.tsx`, `SpeedTab.tsx`, `AdjustTab.tsx`, `TextTab.tsx`, `TransitionTab.tsx`, `ProjectTab.tsx`. |
| `src/components/editor/TimelineToolbar.tsx` | Exact CapCut Left/Right toolbar (`Cursor Mode`, `Undo/Redo`, `Split`, `Delete Left/Right`, `Delete`, `Marker`, `Freeze`, `Reverse`, `Mirror`, `Rotate 90°`, `Crop`, `Extract Audio`; Right: `Preview Axis`, `Magnet`, `Snap`, `Linkage`, `Zoom to Fit`, Zoom slider). |
| `src/components/editor/TimelineCanvas.tsx` | `devicePixelRatio`-scaled HTML5 `<canvas>` rendering adaptive Time Ruler ticks, markers, `O(width)` waveform peak bars, and L1 `ImageBitmap` filmstrip tiles inside `±0.5x` overscan window. |
| `src/components/editor/TimelinePanel.tsx` | Panel 4 (Bottom): Fixed Track Headers (`V2+`, `V1 Main`, `T`, `Adj`, `A1+` with Eye/Mute/Solo/Lock), virtualized DOM clip/transition/marker overlay (`translate3d`), marquee box selection, edge-trim/move/slip/blade/scrub pointer handlers with `pointerup` transaction commits. |
| `src/components/EditorView.tsx` | Thin adapter preserving `EditorViewProps` for `App.tsx`, connecting `ProjectState`, `HistoryManager`, `PlaybackController`, `tauriBridge`, and `EditorWorkspace`. |

### 5.3 Rust/FFmpeg Backend (`src-tauri/src/`)

| File | Responsibility |
| :--- | :--- |
| `src-tauri/src/ffmpeg/studio_export.rs` | New module: `TimelineExportPayload` & serde structs, `build_timeline_filter_complex` (multi-input, `xfade`/`acrossfade`, `adelay`/`amix`, `setpts`/`atempo`/`asetrate`, `reverse`/`areverse`, `loop` freeze frame, `crop`/`hflip`/`vflip`/`scale`/`rotate`/`geq` opacity/`overlay`, `eq`/`colorbalance`/`vignette`/`blend`, compiled keyframe expressions), `export_timeline_with_progress` (`-progress pipe:1`), `generate_reversed_proxy`, `generate_filmstrip_lod_tile`, `extract_waveform_lod_peaks` (binary `Int16` cache in `app_cache_dir()`). |
| `src-tauri/src/ffmpeg/mod.rs` | Re-export `pub mod studio_export;`; keep all existing 11 unit-tested functions intact. |
| `src-tauri/src/commands.rs` | Add `AppState::allowed_media_paths` + `AppState::cache_dir`, `validate_media_path`, `pick_media_files`, `probe_media_asset`, `get_clip_filmstrip_lod`, `get_clip_waveform_lod`, `generate_reversed_proxy`, `write_temp_overlay_png`, `export_timeline_project`, `save_editor_project`, `load_editor_project`. Preserve all 34 existing commands. |
| `src-tauri/src/lib.rs` | Allow `app_cache_dir()/clipmaid_editor` in `asset_protocol_scope()`, register new commands in `generate_handler![]`. |
| `src-tauri/src/settings.rs` | Add `projects_dir()` and atomic `save_editor_project_json` / `load_editor_project_json` under `%APPDATA%/Clipmaid/projects/`. |

### 5.4 Test Setup

- **Frontend (`vitest`):** Add `vitest` to `devDependencies` in `package.json`, add `"test": "vitest run"` script, and create `vitest.config.ts` (`environment: "node"`, `include: ["src/editor/**/*.test.ts"]`). Pure TypeScript tests in `src/editor/__tests__/` verify frame snapping, split/trim/ripple/slip/magnet/linkage math, keyframe interpolation & FFmpeg expression compilation, history `pointerup` transaction coalescing, shortcut dispatch, and `exportBuilder` output-timeline mapping.
- **Rust (`cargo test`):** Unit tests in `src-tauri/src/ffmpeg/studio_export.rs` and `src-tauri/src/commands.rs` verify multi-input filter graph generation, keyframe expression compilation, `can_lossless_stream_copy` guards, `reverse`/`freeze`/`adjustment` filter chains, and `validate_media_path` security boundaries.

---

## 6. Disjoint Wave 3 & Wave 4 File Ownership Matrix

> **Concurrency Invariant:** No two subagents in the same wave ever write to the same file. Wave 3 runs to completion (verified by `pnpm typecheck`, `pnpm test`, and `cargo test`) before Wave 4 begins.

### Wave 3 — Core Engine, Preview Pipeline & Rust/FFmpeg Backend

| Sub-Agent | Role | Exclusive File Ownership (Write Set) | Verification Gate |
| :--- | :--- | :--- | :--- |
| **Sub-Agent 7** | Core Timeline Engine & Vitest Setup | `package.json`, `pnpm-lock.yaml`, `vitest.config.ts`, `src/editor/types.ts`, `src/editor/math.ts`, `src/editor/keyframes.ts`, `src/editor/commands.ts`, `src/editor/history.ts`, `src/editor/shortcuts.ts`, `src/editor/projectAdapter.ts`, `src/editor/__tests__/coreEngine.test.ts` | `pnpm test`, `pnpm typecheck` |
| **Sub-Agent 8** | Preview Playback, Compositor & Export Builder | `src/editor/mediaCache.ts`, `src/editor/playbackEngine.ts`, `src/components/editor/CanvasCompositor.ts`, `src/editor/exportBuilder.ts`, `src/editor/__tests__/exportBuilder.test.ts` | `pnpm test`, `pnpm typecheck` |
| **Sub-Agent 9** | Rust/FFmpeg Studio Backend & IPC Bridge | `src-tauri/src/ffmpeg/studio_export.rs`, `src-tauri/src/ffmpeg/mod.rs`, `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/settings.rs`, `src/types/clipmaid.ts`, `src/services/tauriBridge.ts` | `cargo test --manifest-path src-tauri/Cargo.toml`, `cargo clippy --manifest-path src-tauri/Cargo.toml`, `pnpm typecheck` |

*Contract Sync Note for Wave 3:* Sub-Agents 7, 8, and 9 code strictly against the TypeScript interfaces in Section 4.1–4.3 above so they compile cleanly together at Wave 3 end without file overlap.

### Wave 4 — Studio UI Panels, Design Tokens & App Integration

| Sub-Agent | Role | Exclusive File Ownership (Write Set) | Verification Gate |
| :--- | :--- | :--- | :--- |
| **Sub-Agent 10** | Studio Design Tokens, Workspace Shell & Panel 1 | `src/tokens.css`, `src/index.css`, `src/components/editor/EditorWorkspace.tsx`, `src/components/editor/AssetToolPanel.tsx` | `pnpm typecheck`, `pnpm lint` |
| **Sub-Agent 11** | Panel 2 (Player Monitor & Interactive Bounding Box) | `src/components/editor/PlayerMonitor.tsx`, `src/components/editor/TransformOverlay.tsx` | `pnpm typecheck`, `pnpm lint` |
| **Sub-Agent 12** | Panel 3 (Context-Dependent Details Inspector) | `src/components/editor/DetailsInspector.tsx`, `src/components/editor/inspector/KeyframeButton.tsx`, `src/components/editor/inspector/VideoTab.tsx`, `src/components/editor/inspector/AudioTab.tsx`, `src/components/editor/inspector/SpeedTab.tsx`, `src/components/editor/inspector/AdjustTab.tsx`, `src/components/editor/inspector/TextTab.tsx`, `src/components/editor/inspector/TransitionTab.tsx`, `src/components/editor/inspector/ProjectTab.tsx` | `pnpm typecheck`, `pnpm lint` |
| **Sub-Agent 13** | Panel 4 (Virtualized Timeline) & App Integration | `src/utils/format.ts`, `src/components/editor/TimelineToolbar.tsx`, `src/components/editor/TimelineCanvas.tsx`, `src/components/editor/TimelinePanel.tsx`, `src/components/EditorView.tsx`, `src/App.tsx`; deletes obsolete `src/components/EditorStudioPanel.tsx`, `src/components/EditorTimeline.tsx`, `src/components/EditorInspector.tsx` | `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm test`, `cargo test` |

---

## 7. Gate 2 Verification Checklist

Before authorizing Wave 3, confirm all Gate 2 criteria:

- [ ] **No Source Code Modified in Wave 2:** Only `docs/cut-architecture.md` created.
- [ ] **Integration Contracts Grounded:** Exact props/IPC boundaries verified against `src/App.tsx`, `src/components/RightPanel.tsx`, `src/components/LibraryView.tsx`, `src/components/ClipCard.tsx`, `src/services/tauriBridge.ts`, `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, and `src-tauri/src/ffmpeg/mod.rs`.
- [ ] **Multi-Track Audio & Scoped Caching Preserved:** `audio_track_roles`, `track_volumes`, `track_mutes`, `_a{idx}_v2.m4a` preview tracks, `app_cache_dir()` asset protocol authorization, and native desktop file import path resolution are fully specified.
- [ ] **Zero Dummy UI Verified:** Every visible tab, slider, transition, adjustment, transform, speed, audio, text, timeline op, and keyframe control has an explicit Canvas2D/WebAudio preview path AND Rust/FFmpeg export path; unsupported CapCut cloud/AI/curve/compound features are explicitly excluded.
- [ ] **Design System Reconciled:** Purple/blue/magenta studio palette (zero orange primary or track accent inside the editor) reconciled cleanly with `src/tokens.css` and `design.md` rules without breaking existing Settings themes.
- [ ] **Data Model & History Complete:** `ProjectState`, discriminated `Clip` union (`video` | `audio` | `image` | `text` | `freeze` | `adjustment`), `Transition`, `Marker`, `CanvasSettings`, `KeyframeMap`, `TimelineViewportState`, `HistoryState` (`pointerup` transaction commit), and `TimelineExportPayload` fully typed.
- [ ] **Disjoint File Ownership Verified:** Zero overlapping file paths within Wave 3 (Sub-Agents 7–9) and within Wave 4 (Sub-Agents 10–13).
