# CapCut Desktop Research & Technical Specification (`docs/capcut-research.md`)

> **Document Purpose:** Authoritative Wave 1 research specification consolidating CapCut Desktop (Windows) UI/UX, timeline editing mechanics, and high-performance NLE architecture patterns as the behavioral and technical baseline for Clipmaid's studio video editor overhaul.
>
> **Wave & Gate Status:** Wave 1 Deliverable (Pure Research — zero source code modifications). Governs **Gate 1** sign-off prior to Wave 2 (`docs/cut-architecture.md`).

---

## Table of Contents

1. [Executive Overview & References](#1-executive-overview--references)
2. [CapCut Desktop UI/UX & 4-Panel Layout](#2-capcut-desktop-uiux--4-panel-layout)
   - [2.1 Overall Window Architecture & Top Application Bar](#21-overall-window-architecture--top-application-bar)
   - [2.2 Panel 1 (Top-Left): Asset & Tool Panel](#22-panel-1-top-left-asset--tool-panel)
   - [2.3 Panel 2 (Top-Center): Preview / Player Monitor](#23-panel-2-top-center-preview--player-monitor)
   - [2.4 Panel 3 (Top-Right): Context-Dependent Inspector ("Details")](#24-panel-3-top-right-context-dependent-inspector-details)
   - [2.5 Panel 4 (Bottom): Multi-Track Timeline & Exact Toolbar Layout](#25-panel-4-bottom-multi-track-timeline--exact-toolbar-layout)
   - [2.6 Split-Pane Resizing, Dark-Mode Contrast & Clipmaid Theme Adaptations](#26-split-pane-resizing-dark-mode-contrast--clipmaid-theme-adaptations)
   - [2.7 Complete Standard Windows Keyboard Shortcut Reference](#27-complete-standard-windows-keyboard-shortcut-reference)
3. [Editing Features & Timeline Behavior](#3-editing-features--timeline-behavior)
   - [3.1 Timeline Mechanics: Magnet, Auto Snapping & Track Linkage](#31-timeline-mechanics-magnet-auto-snapping--track-linkage)
   - [3.2 Clip Operations & State Rules](#32-clip-operations--state-rules)
   - [3.3 Inspector & Creative Modules](#33-inspector--creative-modules)
4. [Non-Destructive Timeline Architecture & Performance](#4-non-destructive-timeline-architecture--performance)
   - [4.1 Temporal Coordinate System vs. UI Pixel Coordinates](#41-temporal-coordinate-system-vs-ui-pixel-coordinates)
   - [4.2 Source Media Timing vs. Timeline Placement](#42-source-media-timing-vs-timeline-placement)
   - [4.3 Track, Clip, Transition, Marker & Keyframe Data Model](#43-track-clip-transition-marker--keyframe-data-model)
   - [4.4 Performant Filmstrip Thumbnails & Audio Waveforms](#44-performant-filmstrip-thumbnails--audio-waveforms)
   - [4.5 Viewport Virtualization & Canvas Rendering Pipeline](#45-viewport-virtualization--canvas-rendering-pipeline)
   - [4.6 Frame-Accurate Seeking & Multi-Track Preview Sync](#46-frame-accurate-seeking--multi-track-preview-sync)
   - [4.7 Undo/Redo History Pattern & Drag Transaction Grouping](#47-undoredo-history-pattern--drag-transaction-grouping)
5. [Gate 1 Completeness Checklist Against R1](#5-gate-1-completeness-checklist-against-r1)

---

## 1. Executive Overview & References

### 1.1 Research Scope & Architectural Goals
Clipmaid's existing cut/trimmer view is being upgraded into a full-featured, non-destructive multi-track video editor modeled on **CapCut Desktop (Windows)** while preserving Clipmaid's lightweight Tauri v2 + React 19 + Rust/FFmpeg architecture.

This specification captures three complementary research pillars:
1. **UI/UX & Ergonomics:** Fixed 4-quadrant docked studio layout, exact timeline toolbar ordering, track header controls, clip anatomy (filmstrips, waveforms, badges, selection outlines, trim handles, transition bow-ties), dark-mode surface hierarchy, and standard Windows NLE shortcuts.
2. **Editing Semantics:** Exact rules for Main Track Magnet, Auto Snapping, Track Linkage, splitting/trimming/ripple-editing, slip/slide behavior, freeze frames, reverse, audio extraction, grouping/compound clips, markers, transforms, normal/curve speed, audio dB/fades/normalization, text/captions, transitions, filters/adjustments, and keyframes with easing graphs.
3. **NLE Engine & Performance:** Strict separation of canonical timeline time from ephemeral viewport pixels, normalized state schemas, multi-tier thumbnail/waveform LOD caching in Tauri `app_cache_dir()`, canvas/DOM virtualization, `AudioContext.currentTime` master clock sync with `requestVideoFrameCallback`, anti-seek-storm scrubbing gates, hardware decoder pooling, and single-commit `pointerup` undo/redo transactions.

> **Wave 2 Handoff Rule (No Dummy UI):** Wave 2 (`docs/cut-architecture.md`) maps these CapCut Desktop capabilities onto Clipmaid's React + Rust/FFmpeg export pipeline. Any control surfaced in Clipmaid's UI must function end-to-end in both real-time preview and FFmpeg export; unsupported CapCut cloud/AI controls (e.g., cloud stock libraries, AI body cutout) will be explicitly scoped out rather than rendered as non-functional stubs.

### 1.2 Consolidated References
- **CapCut Desktop Official Documentation & Guides:**
  - CapCut Desktop Video Editor Workspace & Layout Guide — [capcut.com/resource/capcut-desktop-video-editor-guide](https://www.capcut.com/resource/capcut-desktop-video-editor-guide)
  - CapCut Keyboard Shortcuts (PC/Windows) — [capcut.com/resource/capcut-keyboard-shortcuts](https://www.capcut.com/resource/capcut-keyboard-shortcuts) & [capcut.com/resource/capcut-shortcuts-pc](https://www.capcut.com/resource/capcut-shortcuts-pc)
  - CapCut Official Help Center Topics: Main Track Magnet, Auto Snapping, Linkage (`P`, `N`, `~`), Audio Sync (`Sync video and audio`), Audio Volume (`+20 dB` max) & Loudness Normalization, Color Adjustments & Slider Ranges, Text Styling & Auto Captions, Keyframes & Graphs (`Alt + K`), Speed Curve Presets (*Montage*, *Hero*, *Bullet*, *Jump Cut*), Transitions Duration & Placement, Timeline Markers (`M`, `Alt + M`).
- **Community Shortcut & UI References:**
  - FastShortcuts, UltraShortcuts, MeowTool, ShortcutAtlas, and GitHub CapCut Windows shortcut tables; DJMakeArt, TechPP, Hollyland, AutoAE, and QuestStudio desktop UI walkthroughs.
- **NLE Data Model & Architecture Standards:**
  - **OpenTimelineIO (OTIO):** `RationalTime`, `TimeRange`, `Stack`/`Track`/`Clip`/`Gap`, inline `Transition` handles, `LinearTimeWarp` / `TimeEffect`.
  - **MLT Framework / Shotcut:** `Producer` / `Playlist` / `Tractor` and cross-track `<transition>` compositing.
  - **Remotion & Diffusion Studio Core:** Frame-anchored composition schemas, clip-relative `Keyframe` ranges, track z-order culling, `pixelsPerSecond` projection.
  - **React Timeline Virtualization:** `react-timeline-editor`, `Twick`, `DesignCombo` horizontal/vertical windowing and `translate3d` overlays.
- **Media Caching, Playback Sync & State Management:**
  - **BBC `audiowaveform` / `waveform-data.js`:** Multi-resolution `(min, max)` peak binning (`Int8`/`Int16`) for `O(viewportWidthPx)` waveform rendering.
  - **Tauri v2 + FFmpeg:** Background `tokio::process::Command` extraction, `app_cache_dir()` sprite sheets, `convertFileSrc` streaming, `-ss` input seeking.
  - **Web Platform Media APIs:** `HTMLVideoElement.requestVideoFrameCallback` (`metadata.mediaTime`), `fastSeek`, `AudioContext.currentTime` + `outputLatency`, `MediaElementAudioSourceNode` vs. `AudioBufferSourceNode`.
  - **State & Undo/Redo:** Command Pattern, Immer `produceWithPatches`, Zustand + `zundo` `temporal` middleware (`partialize`, `pause()`/`resume()`).

---

## 2. CapCut Desktop UI/UX & 4-Panel Layout

### 2.1 Overall Window Architecture & Top Application Bar

CapCut Desktop uses a fixed, non-floating **four-quadrant docked workspace** beneath a slim **Top Application Bar**. Standard mode does not undock panels into free-floating OS windows, but every adjacent pane boundary is resizable via drag dividers, and **Menu > Layout > Reset Current Layout** restores default proportions.

```text
+-----------------------------------------------------------------------------------+
| [Menu v]   Project Title (Auto-saved)              [Shortcut] [Share] [Export]    |
+------------------------+-------------------------------+--------------------------+
| Media | Audio | Text | |            Player             |         Details          |
| Stickers | Effects |   |  [Zoom v]                     | [Video][Audio][Speed]... |
| Transitions | Filters  | +---------------------------+ |                          |
| Adjustment             | |                           | |  - Basic / Transform     |
| +------+-------------+ | |    Interactive Canvas     | |    Scale, X/Y, Rotate    |
| |Tree  | Card / Tile | | |    [Bounding Box +        | |    Blend, Opacity        |
| |Nav   | Grid (+btn) | | |     Corner/Edge/Rotate    | |  - Cutout / Mask         |
| |      |             | | |     Handles]              | |  - Enhance               |
| +------+-------------+ | +---------------------------+ |                          |
|                        | 00:00:00:00 / 00:01:23:14     |                          |
|                        | [|<] [>] [>|]  [Ratio] [FS]   |                          |
+------------------------+-------------------------------+--------------------------+
| [Select v] [Undo][Redo] | [Split][Del-L][Del-R][Del][M]| [Axis][Mag][Snap][Link]  |
|                         | [Freeze][Rev][Mirror][Crop]  | [Fit] [-]===o===[+]      |
+-------------------------+------------------------------+--------------------------+
| [Track Header] | 00:00      00:05      00:10      00:15      00:20 (Time Ruler)   |
|  V2 [Eye][Lock]|        [Overlay / B-Roll Clip]                                   |
|  V1 [Main]     | [==== Filmstrip Clip ====][X][==== Filmstrip Clip ====]          |
|  A1 [Mute][Lk] | [~~~~~~~~~~ Audio Waveform Clip ~~~~~~~~~~]                      |
+----------------+------------------------------------------------------------------+
```

#### Top Application Bar (Global Chrome)
- **Left Group:**
  - **Menu Dropdown:** File operations (`New`, `Open`, `Save`, `Save As`), `Import`, `Settings / Preferences`, `Layout > Reset Current Layout`, `Help / Shortcuts`.
  - **Project Title & Status:** Inline-editable project name paired with an auto-save timestamp/status indicator.
- **Right Group:**
  - **Shortcuts Modal Button:** Opens keymap reference (`Ctrl + /`).
  - **Layout / Window Controls:** Layout presets / window chrome actions.
  - **Export CTA (`Ctrl + E`):** High-emphasis primary action button (highlighted in cyan/teal in CapCut; adapted to Clipmaid's accent token).

---

### 2.2 Panel 1 (Top-Left): Asset & Tool Panel

Combines horizontal primary category tabs along its top bar with a two-column split below: a **narrow/collapsible sub-navigation tree** on the left and a **searchable card/tile grid** on the right.

#### Primary Top Category Tabs
1. **Media:** *Import* (primary accent CTA + drag-and-drop dropzone for local video/audio/images), *Project Space / Cloud*, *Library* (stock footage, green screens, backgrounds).
2. **Audio:** *Music*, *Sound effects*, *Extracted audio*, *Voiceover / Record*.
3. **Text:** *Default text*, *Text templates*, *Auto captions*, *Local captions*, *Text-to-speech*.
4. **Stickers:** Graphic overlays, emojis, callouts, animated badges.
5. **Effects:** *Video effects* (VFX, glitch, blur, light), *Body effects*.
6. **Transitions:** Motion/blend bridges dropped between adjacent clips (Dissolve, Camera, Slide, Glitch, Light).
7. **Filters:** Color grading presets & LUT-style aesthetic looks.
8. **Adjustment:** Custom color adjustment layers/presets draggable onto an upper timeline track above clips.

#### Card / Tile Grid Behavior
- **Grid Cards:** `16:9` or `1:1` thumbnail preview cards displaying asset filename and duration badge.
- **Hover State:** Reveals a crisp highlight border and a **`+` (Add to Track)** button in the bottom-right corner of the card (or a download icon first if uncached).
- **Interactions:**
  - **Click `+`:** Appends the asset to the end of the active/main track (or inserts at the playhead for overlays/text/audio).
  - **Drag-and-Drop:** Drag directly onto any timeline lane, above existing lanes to auto-create an overlay track, or onto the seam between two clips (for transitions).
  - **Double-Click:** Previews raw source media inside the Player or triggers quick add.

---

### 2.3 Panel 2 (Top-Center): Preview / Player Monitor

Displays the real-time composited output at the current playhead timestamp.

#### Top Monitor Strip
- **Panel Label:** `Player` (left).
- **Preview Magnification Dropdown:** `Fit` (default), `50%`, `100%`, `200%` — scales the viewport canvas visually for precise masking, crop, or transform positioning without mutating export dimensions.
- **Display & Quality Controls:** Proxy/playback quality toggle, safe-zone/grid guides toggle.

#### Interactive Canvas Viewport
- Centered letterboxed/pillarboxed canvas framed against a deep dark neutral surround (`#121214`–`#161618` in CapCut; `--color-frame` in Clipmaid).
- **Interactive Transform Bounding Box** (visible when a visual/text/sticker clip is active at playhead and selected):
  - Rectangular outline around the active layer with **8 resize handles** (4 corners for proportional scaling, 4 edge midpoints where supported) plus a **top rotation handle** (protruding lollipop/rotate node).
  - **Drag inside bounding box:** Repositions `X`/`Y` coordinates; displays smart alignment/center snap guide lines when aligned to canvas center (`(0, 0)`) or canvas edges.
  - **Drag corner handles:** Scales clip proportionally (or unconstrained if Uniform Scale is unlocked); updates Inspector `Scale` in real time.
  - **Drag rotation handle:** Rotates clip around anchor point; updates Inspector `Rotate` degree readout in real time.
  - **Double-click canvas:** Enters inline text editing on text layers, or toggles fullscreen on empty/video views depending on mode.

#### Bottom Transport & Canvas Controls Bar
- **Left:** **Timecode Display** in `HH:MM:SS:FF` (`00:00:00:00`) tabular format showing `current / total` project duration. Clicking the current timecode turns it into an editable input to jump directly to a timestamp or frame.
- **Center:** Transport buttons:
  - Jump to Start (`Home`) / Step Back 1 Frame (`←`)
  - **Play / Pause** (`Space`)
  - Step Forward 1 Frame (`→`) / Jump to End (`End`)
- **Right:**
  - **Aspect Ratio Selector:** `Original`, `16:9`, `9:16`, `1:1`, `4:3`, `3:4`, `2.35:1`, `Custom` (Clipmaid should ensure common social/clipping presets including `16:9`, `9:16`, `1:1`, `4:5`, `Original`).
  - **Fullscreen Toggle:** Enters/exits fullscreen player (`Esc` to exit).

---

### 2.4 Panel 3 (Top-Right): Context-Dependent Inspector ("Details")

Header titled **Details**. Dynamically switches its available tabs and control sections based on the active timeline selection (or shows Project/Canvas defaults when nothing is selected).

| Selection Context | Inspector Tabs | Key Controls & Sub-Sections |
| :--- | :--- | :--- |
| **Nothing Selected** | **Details / Project Settings** | Project Name, **Aspect Ratio**, **Resolution** (1080p, 4K, etc.), **Frame Rate** (24/30/60fps), Color Space, **Canvas** background fill (Color / Blur / Style) when media aspect ratio differs from project ratio. |
| **Video / Image Clip** | **Video** \| **Audio** \| **Speed** \| **Animation** \| **Adjustment** | **Video > Basic:** Transform (Scale slider + numeric %, Uniform Scale lock, Position X/Y, Rotate degrees, Flip/Mirror), Blend Mode & Opacity (`0–100%`), Stabilize, Canvas.<br>**Video > Cutout / Mask / Enhance:** Auto cutout, Chroma key, Masks (Split, Filmstrip, Circle, Rectangle, Star, Custom), Retouch/Sharpen.<br>**Audio:** Volume (`-∞` to `+20 dB`), Fade In/Out (`s`), Normalize loudness, Noise reduction, Voice effects.<br>**Speed:** *Normal* (`0.1x–100x`, Keep Pitch, Optical Flow) & *Curve* (Montage, Hero, Bullet, Jump Cut + editable graph).<br>**Animation:** *In*, *Out*, *Loop/Combo* presets + Duration slider.<br>**Adjustment:** Basic (Temp, Hue, Saturation, Brightness, Contrast, Highlights, Shadows, Exposure, Fade, Sharpness, Vignette), HSL, Curves, Color Wheels, LUTs. |
| **Audio-Only Clip** | **Audio** \| **Speed** | **Audio:** Volume (`dB`), Fade In/Out (`s`), Normalize loudness, Noise reduction, Vocal isolation, Voice changer, Beat detection.<br>**Speed:** Playback speed & pitch correction. |
| **Text / Caption Clip** | **Text** \| **Animation** \| *(Tracking)* | **Text > Basic:** Multi-line content, Font family & weight, Font size, Bold/Italic/Underline, Alignment (`Left`/`Center`/`Right`), Text color, Opacity, Letter/Line spacing, **Stroke** (color, thickness), **Background** (color, opacity, corner radius, width/height padding, X/Y offset), **Shadow** (color, opacity, blur, distance, angle), Glow, Curve.<br>**Text > Templates / Effects:** WordArt presets, Bubble styles.<br>**Animation:** *In*, *Out*, *Loop* text motion presets + Duration. |
| **Transition (Bow-tie)** | **Transition** | Transition preset swap, **Duration** slider (`0.1s–5.0s`, default `~0.5s`), **Apply to all** button. |
| **Effect / Filter / Adj Layer** | **Effects** / **Adjustment** | Effect/LUT intensity (`0–100`), speed, color adjustment sliders, blend strength. |

> **Keyframe Toggle (`◇`) Integration:** Numeric and slider properties in the Inspector (Position X/Y, Scale, Rotation, Opacity, Volume, Color adjustments) feature a small **diamond keyframe toggle (`◇`)** beside the control. Clicking it inserts or removes a keyframe at the current playhead offset; the diamond illuminates in the active accent color when the playhead rests directly on a keyframe.

---

### 2.5 Panel 4 (Bottom): Multi-Track Timeline & Exact Toolbar Layout

#### Exact Timeline Toolbar (Full Width Directly Above Time Ruler)
Split into **Left (Selection, History & Clip Actions)** and **Right (Behavior Toggles & Zoom)**:

**Left Side:**
1. **Cursor Mode Dropdown:** `Select` (`A`) / `Split` (Razor Blade, `B`) / `Select Leftward` (`[`) / `Select Rightward` (`]`)
2. **Undo** (`Ctrl + Z`)
3. **Redo** (`Ctrl + Shift + Z` / `Ctrl + Y`)
4. *Vertical Divider*
5. **Split** (`Ctrl + B`) — slices selected clip(s) at playhead (commonly grouped alongside **Delete Left** [`Q`] and **Delete Right** [`W`])
6. **Delete** (`Delete` / `Backspace`)
7. **Add Marker** (`M`)
8. *Vertical Divider*
9. **Clip Modifiers** (contextual to active selection):
   - **Freeze Frame** — inserts a still-frame segment (default `~3.0s`) at playhead
   - **Reverse** — reverses video/audio playback direction
   - **Mirror** — horizontal flip
   - **Rotate** — 90° step rotation
   - **Crop** (`Ctrl + Shift + C`) — opens frame crop modal
   - **Extract Audio** (`Shift + S` / `Ctrl + Shift + S`) / **Voiceover Record** (Mic icon)

**Right Side:**
1. **Preview Axis** (`S`) — toggles live mouse-hover scrubbing vertical guide line across tracks
2. **Main Track Magnet** (`P`) — toggles automatic left-rippling on the Main Track (`V1`)
3. **Auto Snapping** (`N`) — toggles magnetic edge snapping to clip edges, playhead, and markers
4. **Linkage** (`~`) — toggles relative synchronization between main-track clips and linked overlays/audio
5. *Vertical Divider*
6. **Zoom to Fit** (`Shift + Z`) — fits total project duration inside the visible timeline viewport width
7. **Zoom Out (`-`) / Horizontal Zoom Slider / Zoom In (`+`)** (`Ctrl + -` / `Ctrl + =` or `Ctrl + Mouse Wheel`)

#### Time Ruler, Playhead & Markers
- **Time Ruler:** Top horizontal strip with adaptive tick subdivisions (frame ticks at high zoom, seconds/minutes when zoomed out). Clicking or dragging anywhere on the ruler scrubs the playhead.
- **Playhead:** High-contrast vertical hairline spanning the full height of all track lanes, capped with an inverted pentagon/handle grip on the Time Ruler.
- **Preview Axis (Hover Guide):** Subtle vertical accent line tracking mouse X across lanes when Preview Axis (`S`) is active.
- **Markers:** Small flag/diamond badges pinned on the Time Ruler or directly on clips (`M`, `Alt + M`).

#### Track Headers (Left Fixed Rail, `~70–100px` wide)
Pinned to the left of the scrollable track lanes:
- **Main Track (`V1`):** Anchored at the base of the video stack (slightly taller default row height or labeled with a **Main Track / Cover** badge at `00:00`). Controls:
  - **Hide / Visibility (Eye icon):** Excludes track from Player and Export.
  - **Mute Track (Speaker icon):** Silences all clips on track.
  - **Lock Track (Padlock icon):** Disables move, split, trim, and delete operations on track (rendered with dimmed/diagonal-hatch overlay).
- **Overlay Video Tracks (`V2`, `V3`… stacked above `V1`):** Eye (Hide) + Speaker (Mute) + Padlock (Lock). Auto-created when dragging visual clips above existing tracks.
- **Text / Effect / Adjustment Tracks (stacked above video):** Eye (Hide) + Padlock (Lock).
- **Audio Tracks (`A1`, `A2`… stacked below `V1`):** Speaker (Mute) + Padlock (Lock).

#### Clip Rendering Anatomy
- **Video Clips:**
  - Continuous horizontal **filmstrip thumbnail strip** across the clip width (frame density dynamically adapts to zoom level) with clip title label in the top-left corner.
  - Optional embedded **audio waveform strip** along the bottom `~25–30%` of the clip if audio remains attached (disappears when audio is extracted).
- **Audio Clips:**
  - Dedicated **teal/cyan-green tinted surface** (or semantic track color in Clipmaid) with centered or bottom-anchored **amplitude waveform** rendering and corner **fade-in / fade-out** drag dots.
- **Text / Sticker / Effect / Adjustment Clips:**
  - Color-coded pill/block bars displaying text snippet or effect/LUT name.
- **Trim Handles:** Hovering within `6–8px` of a clip's left or right edge displays a bracketed resize cursor (`|<-` / `->|`) and thickens the edge grab bar.
- **Selection State:** Selected clips receive a crisp **1.5–2px high-contrast white or primary accent outer border** with highlighted end trim handles.
- **Inline Clip Badges:**
  - **Mute Badge:** Crossed-speaker icon when clip volume is `-∞ dB` or muted.
  - **Speed Badge:** Speed multiplier/curve indicator (e.g., `2.0x`) when speed $\ne 1.0\times$.
  - **Keyframe Diamonds:** Small **diamond (`◆`) markers** rendered along the clip bar at keyframe timestamps.
  - **Linked Indicator:** Subtle link/chain badge or synchronized highlight when `Linkage` is active.
- **Transition Bow-Tie (`▷◁`):** Placed directly astride the cut seam between two touching clips on the same track. Hovering highlights the pill; clicking selects it in the Inspector; dragging its edges adjusts transition duration.

---

### 2.6 Split-Pane Resizing, Dark-Mode Contrast & Clipmaid Theme Adaptations

#### Split-Pane Resizing Behavior
- **Dividers:** `3–4px` hit-target borders over a `1px` visible hairline that highlights on hover with `col-resize` / `row-resize` cursor.
- **Horizontal Splits (Top Row):** Dragging between *Asset Panel ↔ Player* or *Player ↔ Details Inspector* smoothly redistributes widths while enforcing minimum widths (e.g., Asset Panel `>= 260px`, Player `>= 320px`, Inspector `>= 260px`).
- **Vertical Split (Top Workspace ↔ Bottom Timeline):** Dragging the divider above the Timeline Toolbar resizes multi-track timeline height relative to the Player/Inspector row while preserving minimum Player height.
- **Layout Reset:** **Menu > Layout > Reset Current Layout** restores default ratios.

#### CapCut Reference Surface Hierarchy vs. Clipmaid Theme Override
CapCut Desktop uses a neutral charcoal multi-tier hierarchy (avoiding pure `#000000` for UI chrome so video black levels remain distinguishable in the Player):

| Surface / Semantic Role | CapCut Desktop Reference | Clipmaid Adaptation (`src/tokens.css` & `design.md`) |
| :--- | :--- | :--- |
| **Tier 0 — Deep Canvas / Surround** | `#121214` – `#161618` | `bg-frame` (`--color-frame`, e.g., `oklch(13% 0.018 260)` in Midnight) |
| **Tier 1 — Primary Panel Surface** | `#1B1C20` – `#1E1F24` | `bg-paper` (`--color-paper`) |
| **Tier 2 — Elevated Surface / Chrome** | `#23252B` – `#262830` | `bg-paper-2` (`--color-paper-2`) |
| **Tier 3 — Interactive Cards & Clips** | `#2C2F36` – `#32363F` | `bg-paper-3` (`--color-paper-3`) |
| **Hairline Dividers / Borders** | `#383B44` / `#444854` | `border-rule` / `border-rule-2` (`--color-rule` / `--color-rule-2`) |
| **Primary Brand Accent** | `#00E5FF` / `#00F0FF` (Cyan/Teal) | **Purple / Blue / Magenta Override** (per Clipmaid design mandate: **no orange as primary accent**). Uses `bg-accent` / `text-accent` / `border-accent` (`Midnight` blue-cyan `hue ~232` or `Cyber` purple-magenta `hue ~316` in `tokens.css`). |
| **Audio / Multi-Track Coding** | `#1A4B52` / `#208A8F` (Teal) | Uses Clipmaid's semantic track tokens: `bg-track-game-bg` / `text-track-game`, `bg-track-chat-bg` / `text-track-chat`, `bg-track-mic-bg` / `text-track-mic` (adjusting or avoiding orange dominance where purple/blue/magenta is mandated). |
| **Text / Effect / Adjustment Clips** | Warm amber-brown (`#6B4423`) / Purple (`#4A3366`) | Map Text/Effect/Adjustment clips to blue, indigo/purple, and magenta semantic clip tokens — **do not use orange as a primary UI accent**. |
| **Selection Border** | `#FFFFFF` / `#00F0FF` | `border-accent` / `border-ink` (`--color-focus` / `--color-ink`) |
| **Text Primary / Secondary** | `#F1F2F4` / `#8E929C` | `text-ink` / `text-ink-2` / `text-muted` |
| **Danger / Destructive** | `#EF4444` / `#F05252` | `bg-error` / `text-error` / `border-error` |

> **Clipmaid Design System Constraints (`design.md`):**
> - Never emit raw hex/rgba literals or default Tailwind palette classes (`zinc-*`, `violet-*`, `amber-*`, etc.) in TSX/CSS; always consume `src/tokens.css` utilities.
> - Use **square-cut geometry (`rounded-none`)** across cards, panels, timeline clips, and controls (no rounded pills/cards, no backdrop blurs, no neon glow shadows).
> - Use `tabular-nums` for timecodes (`00:00:00:00`), duration readouts, and numeric scrubbers (avoid `font-mono` and `uppercase tracking-*` on labels `<= 15px`).
> - Rely on global `:focus-visible` in `src/index.css` (never `outline-none`).

---

### 2.7 Complete Standard Windows Keyboard Shortcut Reference

All shortcuts reflect CapCut Desktop's standard Windows keymap (customizable via **Menu > Shortcuts** or `Ctrl + /`).

#### 2.7.1 Playback, Transport & Shuttle
| Shortcut | Action | Behavior / Notes |
| :--- | :--- | :--- |
| `Space` | Play / Pause | Toggles playback from playhead |
| `J` | Shuttle Reverse / Slower | Repeated presses step reverse playback speed (`1x`, `2x`, `4x`…) |
| `K` | Shuttle Stop / Pause | Halts `J`/`L` shuttle playback |
| `L` | Shuttle Forward / Faster | Repeated presses step forward playback speed (`1x`, `2x`, `4x`…) |
| `Left Arrow` (`←`) | Step Backward 1 Frame | Frame-accurate backward scrub (`-1 / projectFps`) |
| `Right Arrow` (`→`) | Step Forward 1 Frame | Frame-accurate forward scrub (`+1 / projectFps`) |
| `Shift + Left Arrow` | Step Backward Multi-Frame | Jumps backward by 5 frames (multi-frame step) |
| `Shift + Right Arrow` | Step Forward Multi-Frame | Jumps forward by 5 frames (multi-frame step) |
| `Up Arrow` (`↑`) | Jump to Previous Edit Point | Snaps playhead to previous clip start/end boundary |
| `Down Arrow` (`↓`) | Jump to Next Edit Point | Snaps playhead to next clip start/end boundary |
| `Home` | Go to Start of Timeline | Moves playhead to `00:00:00:00` |
| `End` | Go to End of Timeline | Moves playhead to end of last clip |
| `I` | Set In Point | Marks start of preview/export range |
| `O` | Set Out Point | Marks end of preview/export range |

#### 2.7.2 Tools & Editing Modes
| Shortcut | Action | Behavior / Notes |
| :--- | :--- | :--- |
| `A` | Select Mode (Arrow Cursor) | Standard select, move, and edge-trim cursor |
| `B` | Split Mode (Razor Blade) | Clicking any clip slices it at the cursor timestamp |
| `[` | Select Leftward | Selects clip(s) to the left of playhead/cursor |
| `]` | Select Rightward | Selects clip(s) to the right of playhead/cursor |

#### 2.7.3 Clip Splitting, Trimming, Deletion & Clipboard
| Shortcut | Action | Behavior / Notes |
| :--- | :--- | :--- |
| `Ctrl + B` | Split Selected Clip at Playhead | Slices selected clip(s) at playhead |
| `Ctrl + Shift + B` | Split All Tracks at Playhead | Slices across every unlocked track simultaneously |
| `Q` | Trim / Ripple Delete Left | Deletes clip portion left of playhead and closes gap |
| `W` | Trim / Ripple Delete Right | Deletes clip portion right of playhead and closes gap |
| `Delete` / `Backspace` | Delete Selected | Removes selected clip(s); ripples main track if Magnet is ON |
| `Ctrl + Z` | Undo | Reverts last committed transaction |
| `Ctrl + Shift + Z` *(or `Ctrl + Y`)* | Redo | Reapplies undone transaction |
| `Ctrl + C` | Copy | Copies selected clip(s) with properties/keyframes |
| `Ctrl + V` | Paste | Pastes copied clip(s) at playhead on target track |
| `Ctrl + X` | Cut | Cuts selected clip(s) to clipboard |
| `Ctrl + D` *(or `Alt + Drag`)* | Duplicate Selected | Clones selected clip(s) (`Alt + Drag` clones directly to drop point) |
| `Ctrl + A` | Select All | Selects all clips across unlocked tracks |
| `Alt + X` | Deselect All | Clears current selection |
| `Alt + Left` / `Alt + Right` | Nudge Selected Clip | Shifts selected clip 1 frame left/right |
| `Ctrl + G` | Group Clips | Groups selected clips into a synchronized selection unit |
| `Ctrl + Shift + G` | Ungroup Clips | Dissolves clip group |
| `Alt + G` / `Alt + Shift + G` | Create / Break Compound Clip | Nests/flattens stacked clips into a compound clip (or un-nests) |
| `Shift + S` *(or `Ctrl + Shift + S`)* | Extract / Restore Audio | Detaches embedded video audio onto an audio track *(note: `Ctrl + Shift + S` also maps to Save As in file context; keep disambiguated in Clipmaid)* |
| `Ctrl + Shift + C` | Crop Clip | Opens Crop modal for selected clip |
| `Ctrl + R` | Speed / Duration Panel | Focuses Speed tab for selected clip |
| `Ctrl + M` | Mute / Unmute Clip | Toggles clip-level mute |
| `Alt + K` | Keyframe Graph | Opens easing/curve graph for selected clip keyframes |

#### 2.7.4 Timeline Toggles, Markers & Zoom
| Shortcut | Action | Behavior / Notes |
| :--- | :--- | :--- |
| `M` | Add Marker | Drops marker at current playhead |
| `Alt + M` | Add Color-Coded Marker | Drops marker with color/label dialog |
| `Shift + M` / `Alt + Shift + M` | Next / Previous Marker | Navigates playhead between markers |
| `N` | Toggle Auto Snapping | Enables/disables magnetic edge snapping |
| `P` | Toggle Main Track Magnet | Enables/disables automatic main-track ripple |
| `~` (Tilde) | Toggle Linkage | Enables/disables linked audio/overlay movement |
| `S` | Toggle Preview Axis | Enables/disables mouse-hover preview line |
| `Shift + Z` | Zoom to Fit Timeline | Fits entire timeline duration inside viewport |
| `Ctrl + =` *(or `Ctrl + +`)* | Zoom In Timeline | Increases `pixelsPerSecond` |
| `Ctrl + -` | Zoom Out Timeline | Decreases `pixelsPerSecond` |
| `Ctrl + Mouse Wheel` | Smooth Anchored Zoom | Zooms centered around cursor/playhead |
| `Shift + Mouse Wheel` | Horizontal Timeline Scroll | Pans timeline left/right |

#### 2.7.5 Project, Import, Export & Window
| Shortcut | Action | Behavior / Notes |
| :--- | :--- | :--- |
| `Ctrl + N` | New Project | Creates a new project |
| `Ctrl + O` | Open Project | Opens project browser |
| `Ctrl + I` | Import Media | Opens system file picker into Media panel |
| `Ctrl + S` | Save Project | Saves project state |
| `Ctrl + Shift + S` | Save As | Saves a copy of the project |
| `Ctrl + E` | Export | Opens Export modal |
| `Ctrl + /` | Open Shortcuts Reference | Opens keyboard shortcut overlay/modal |
| `Esc` | Exit Fullscreen / Cancel | Exits fullscreen player, cancels drag, or closes modal |

---

## 3. Editing Features & Timeline Behavior

### 3.1 Timeline Mechanics: Magnet, Auto Snapping & Track Linkage

#### 3.1.1 Main Track Magnet (`P`)
- **Primary Video Track (`V1`):** CapCut designates a single primary **Main Track** distinct from overlay/audio lanes.
- **When Enabled (Default):** Acts as a magnetic/ripple track. Deleting, ripple-trimming (`Q`/`W`), or dragging a clip out of `V1` automatically shifts all downstream clips on `V1` left to close any gap, preventing unintended black frames. Inserting or expanding a clip pushes downstream `V1` clips right.
- **When Disabled:** Deleting or moving clips on `V1` leaves an empty gap in place, enabling free non-rippling positioning.
- **Secondary Tracks & Overlays Behavior:** Overlay tracks (PIP video, stickers, text, effects) and standalone audio tracks **do not** ripple alongside `V1` edits unless **Linkage (`~`)** is enabled or items are explicitly **Grouped** / nested in a **Compound Clip**. Without linkage or grouping, ripple edits on `V1` cause unlinked overlays/audio to drift relative to downstream `V1` clips.

#### 3.1.2 Auto Snapping (`N`)
- **When Enabled (Default):** Dragging a clip body, trim edge, or playhead within a pixel snap threshold displays a vertical snap guide line and magnetically aligns to:
  - Playhead timestamp
  - Start and end edges of adjacent clips on the same track and across other tracks
  - Timeline markers
  - Timeline origin (`00:00:00:00`)
- **When Disabled:** Allows sub-grid/frame-free dragging without magnetic pull.
- **Canvas Alignment Snapping:** Independently of timeline snapping, dragging visual/text layers inside the Player viewport triggers horizontal/vertical center and edge alignment guides.

#### 3.1.3 Track Linkage (`~` / Tilde)
- **Purpose:** Anchors secondary items (overlays, text, stickers, extracted/attached audio) to a parent clip on `V1` via relative offset (`child.startTime - parent.startTime`).
- **Behavior when ON:**
  - Moving or ripple-shifting a `V1` clip moves all linked secondary items by the exact same $\Delta t$, preserving frame-accurate sync.
  - **Splitting:** `Ctrl + B` splits the selected clip; `Ctrl + Shift + B` splits all unlocked tracks at the playhead simultaneously.
  - **Trimming:** Trimming a `V1` clip updates its bounds while keeping linked secondary items anchored (clamping/re-anchoring if the parent shrinks past the offset).
- **Behavior when OFF:** Secondary items stay pinned at their absolute timeline timestamps regardless of `V1` edits.
- **Extract / Detach Audio (`Shift + S` / Right-Click → *Extract audio*):** Strips embedded audio from a video clip into a separate audio clip on an audio track directly below, muting/detaching the audio stream on the video clip while optionally maintaining linkage.
- **Sync Video and Audio:** Multi-selecting a video clip and an external audio clip → Right-Click → *Sync video and audio* analyzes waveform correlation and aligns their timeline offsets automatically.

---

### 3.2 Clip Operations & State Rules

| Operation | Shortcut | Exact Behavior & State Rules |
| :--- | :--- | :--- |
| **Split Selected** | `Ctrl + B` | Slices selected clip(s) at playhead into `[start, playhead)` and `[playhead, end)`, preserving exact source continuity (`clipA.sourceOut == clipB.sourceIn`). No-op if playhead is outside clip bounds or `< 1` frame from an edge. |
| **Split All Tracks** | `Ctrl + Shift + B` | Splits every unlocked track's clip intersecting the current playhead. |
| **Blade / Select Tool** | `B` / `A` | Switches cursor between click-to-split blade mode and standard select/move/trim mode. |
| **Edge-Trim** | Drag left/right edge | Updates `startTime`, `duration`, `sourceIn`, and `sourceOut` clamped to `[0, mediaDuration]` and scaled by `speed`:<br>• **Left edge ($\Delta t$):** `newStartTime = clamp(startTime + Δt, prevClipEnd, endTime - minDur)`, `newSourceIn = clamp(sourceIn + Δt * speed, 0, sourceOut - minSourceDur)`, `newDuration = (sourceOut - newSourceIn) / speed`.<br>• **Right edge ($\Delta t$):** `newSourceOut = clamp(sourceOut + Δt * speed, sourceIn + minSourceDur, mediaDuration)`, `newDuration = (newSourceOut - sourceIn) / speed`. |
| **Ripple Trim Left / Right** | `Q` / `W` | `Q` trims away the clip segment *left* of the playhead and shifts the clip (plus downstream clips if Magnet is ON) left to close the gap. `W` removes the segment *right* of the playhead and ripples downstream clips left. |
| **Delete / Ripple Delete** | `Delete` / `Backspace` | Removes selected clip(s). Ripples downstream `V1` clips left when **Main Track Magnet** is ON; leaves a gap when Magnet is OFF or on secondary tracks. |
| **Slip Edit** | Context menu → *Trim clip* | Shifts `sourceIn` and `sourceOut` equally within `[0, mediaDuration]` while keeping `startTime` and `duration` fixed (exposed via trim modal in CapCut Desktop rather than a 1-key modifier). |
| **Slide Edit** | Drag + Snap / *Replace* | CapCut Desktop lacks a 1-key slide modifier; achieved by dragging with Auto Snapping or using *Replace* to swap media in-place. |
| **Copy / Paste** | `Ctrl + C` / `Ctrl + V` | Copies clip(s) with properties, effects, and keyframes; pastes starting at the playhead on the target track. |
| **Duplicate** | `Alt + Drag` / `Ctrl + D` | `Alt + Drag` creates an instant clone at the drop location; `Ctrl + D` duplicates adjacent/at playhead. |
| **Multi-Select** | Marquee / `Ctrl + A` / `[` / `]` | Dragging a marquee box in empty space selects intersected clips; `[` and `]` select all clips left/right of cursor. *(Clipmaid should also support standard desktop `Ctrl + Click` and `Shift + Click` additive/range selection.)* |
| **Freeze Frame** | Toolbar / Right-click | Captures the exact frame at the playhead and inserts a still-image segment (default `~3.0s`, freely trimmable), splitting the underlying clip if invoked mid-clip. |
| **Reverse** | Toolbar / Speed toggle | Reverses playback direction (`sourceOut → sourceIn`) for video frames and embedded audio. |
| **Group / Ungroup** | `Ctrl + G` / `Ctrl + Shift + G` | Binds multiple selected clips across tracks into one selection unit without flattening tracks. |
| **Compound Clip** | `Alt + G` / `Alt + Shift + G` | Nests stacked video, audio, text, and overlays into one master clip so unified transforms, transitions, or speed curves apply across all layers; double-clicking opens the nested timeline. |
| **Timeline Markers** | `M` / `Alt + M` / `Shift + M` | `M` adds a marker at playhead; `Alt + M` opens color/label marker; `Shift + M` / `Alt + Shift + M` step next/prev; double-click edits label/notes/color; `Delete` removes. |

---

### 3.3 Inspector & Creative Modules

#### 3.3.1 Transform (`Video > Basic`)
All spatial transforms operate relative to the **canvas center `(0, 0)`** and are keyframeable:
- **Position (`X`, `Y`):** Pixel offsets from canvas center; editable via numeric input, scrubbable drag, or direct Player canvas dragging.
- **Scale:** Percentage multiplier (default `100%`) with **Uniform Scale** lock toggle (unlocking enables independent `Scale X` / `Scale Y`).
- **Rotation:** Degrees (`-360°` to `+360°`+) via dial, numeric box, or Player lollipop handle.
- **Opacity:** `0%` (transparent) to `100%` (opaque) under `Basic` / `Blend`.
- **Flip / Mirror:** Horizontal mirror (toolbar + Inspector) and Vertical flip.
- **Crop (`Ctrl + Shift + C`):** Modal/overlay supporting freeform corner/edge handles, locked aspect presets (`16:9`, `9:16`, `1:1`, `4:3`, etc.), and in-crop rotation.

#### 3.3.2 Speed (`Speed > Normal` & `Speed > Curve`)
- **Normal Speed:**
  - **Range:** `0.1x` (10× slower) to `100x` (100× faster); default `1.0x`.
  - **Duration Coupling:** Changing speed immediately recalculates timeline duration:
    $$\text{duration} = \frac{\text{sourceOut} - \text{sourceIn}}{\text{speed}}$$
    When **Main Track Magnet** is ON, downstream `V1` clips ripple automatically to fit the updated duration.
  - **Keep Pitch:** Checkbox applying pitch-preserving time-stretching so audio maintains natural pitch.
  - **Smooth Slow-Mo / Optical Flow:** Frame-interpolation option for `< 1.0x` clips.
- **Curve Speed (Velocity Ramping):**
  - **Presets:** *Montage*, *Hero*, *Bullet*, *Jump Cut*, plus custom curves.
  - **Graph Model:** Non-destructive time-remapping curve with draggable velocity nodes (`0.1x` to `10x`); clip timeline duration updates dynamically as the integral of the inverse velocity curve.

#### 3.3.3 Audio (`Audio > Basic`)
- **Volume:** Measured in **decibels (`dB`)** on CapCut Desktop (`0.0 dB` = `100%` unity gain; range **`-∞ dB`** silence up to **`+20.0 dB`** boost). *(CapCut Mobile uses `0%–1000%`; Desktop uses `dB`.)*
- **Fade In / Fade Out:** Duration sliders in **seconds** (`0.0s` up to clip duration), also draggable directly via white corner fade dots on timeline waveforms.
- **Mute:** Clip volume `-∞ dB`, `Ctrl + M`, or track header Mute icon.
- **Normalize Loudness:** Scans clip audio and adjusts gain toward a uniform perceived loudness target (`~ -23 LUFS`).

#### 3.3.4 Text & Subtitles (`Text > Basic` & `Text > Animation`)
- **Typography:** Multi-line text content, font family & weight variant, resolution-independent font size, color picker, letter spacing (kerning), line spacing, and paragraph alignment (`Left`, `Center`, `Right`).
- **Styling Modules (toggleable):**
  - **Stroke (Outline):** Color + Thickness slider.
  - **Background (Box):** Color + Opacity (`0%–100%`) + Corner Radius + Width & Height padding + X/Y offset.
  - **Shadow:** Color + Opacity (`0%–100%`) + Blur + Distance + Angle.
- **Animations (`Text > Animation`):** Three stackable categories — **In** (e.g., *Typewriter*, *Fade In*, *Scale Up*), **Out** (e.g., *Fade Out*, *Slide Out*), and **Loop** (e.g., *Wave*, *Pulse*) — each with an independent **Duration** slider.
- **Auto Captions & Global Styling:** Generates timed subtitle clips from speech tracks; includes **Apply to all** to sync typography/stroke/background/shadow styling across all caption clips.

#### 3.3.5 Transitions (`Transitions` Panel)
- **Core Transition Types:** **Cross Dissolve** (*Mix*), **Dip to Black / Fade to Black** (*Black Fade*), **Slide** (*Left*, *Right*, *Up*, *Down*), and **Zoom** (*Zoom In*, *Zoom Out*, *Lens Zoom*).
- **Placement & Handle/Overlap Rules:**
  - Dropped onto the cut point between two touching clips on the same track (or via hover `+`).
  - **Overlap-Constrained Model:** Unlike traditional NLEs that silently consume hidden pre/post-roll handles, CapCut checks available clip length/headroom; if either adjacent clip is too short for the requested duration, CapCut displays *"Clips are too short for a transition"* or caps effective duration.
  - **Duration Control:** Inspector slider (`0.1s–5.0s`, default `~0.5s`) or dragging the left/right edges of the bow-tie on the timeline.
  - **Apply to All:** Replicates the selected transition type and duration across every cut on the track.

#### 3.3.6 Filters & Adjustments (`Filters` & `Adjust`)
- **Filters:** Preset color LUTs/looks controlled by a single **Intensity** slider (`0` to `100`).
- **Adjust (`Adjust > Basic` & Adjustment Layers):**
  - **Temp (Temperature):** `-50` to `+50` (cool/blue ↔ warm/amber; `-100..+100` in some sub-panels)
  - **Hue:** `-50` to `+50`
  - **Saturation:** `-100` to `+100` (min = monochrome)
  - **Brightness:** `-100` to `+100`
  - **Contrast:** `-100` to `+100`
  - **Exposure:** `-50` to `+50`
  - **Highlights / Shadows:** `-50` to `+50` (or `-100..+100`)
  - **Fade:** `0` to `100` (lifts black floor)
  - **Sharpness:** `0` to `100`
  - **Vignette:** `0` to `100` (darkens corners/edges)
  - **Scope:** Applied per clip (with **Apply to all**) or as a standalone **Adjustment Layer** clip on an upper track affecting all underlying tracks.

#### 3.3.7 Basic Keyframes & Easing Graphs
- **Adding Keyframes:** Position playhead inside a selected clip → click **Diamond (`◇+`)** next to any animatable property (`Position`, `Scale`, `Rotation`, `Opacity`, `Volume`, `Adjustments`). A diamond marker (`◆`) renders on the timeline clip bar at that local offset. Moving the playhead to another timestamp and changing the property **auto-inserts** a new keyframe.
- **Removing Keyframes:** Park playhead on an existing keyframe (diamond illuminates solid) and click the diamond toggle again to delete it.
- **Interpolation & Easing Graph (`Alt + K`):**
  - **Default:** **Linear** interpolation (constant rate between keyframes).
  - **Easing Modes:** With $\ge 2$ keyframes, opening the **Keyframe Graph** (`Alt + K`) enables **Linear**, **Ease In**, **Ease Out**, **Ease In/Out (Smooth)**, or draggable **Custom Bezier** control handles.

---

## 4. Non-Destructive Timeline Architecture & Performance

### 4.1 Temporal Coordinate System vs. UI Pixel Coordinates

A foundational NLE invariant (OpenTimelineIO, Remotion, MLT/Shotcut, Diffusion Studio) is the **strict separation of canonical media/timeline time from UI viewport geometry**:

1. **Canonical Time Representation (Float Seconds vs. Rational Time / Integer Frames):**
   - **OpenTimelineIO (`opentime`):** Avoids IEEE-754 drift across mixed frame rates (`23.976`, `29.97`, `60 fps`) using `RationalTime { value, rate }` and `TimeRange { start_time, duration }`.
   - **Remotion / Diffusion Studio:** Store integer frame counts (`from`, `durationInFrames`) anchored to composition `fps`.
   - **Clipmaid Recommendation (mixed-FPS game clips + deterministic FFmpeg export):** Store persistent timeline timestamps as **rational time / integer frame ticks** (or high-resolution integer microseconds / 90kHz ticks, or `number` seconds paired with strict `snapToFrame(seconds, fps)` quantization) with `fps` on the root `TimelineDocument`. This keeps frame-stepping (`←`/`→`) and FFmpeg `-ss`/`-t` cut points deterministic without cumulative floating-point drift.

2. **UI Projection (`pixelsPerSecond` + Scroll Offset):**
   - Viewport geometry (`pixelsPerSecond`, `scrollLeftPx`, `scrollTopPx`, `viewportWidthPx`) lives strictly in an **ephemeral UI/viewport store** — never in the persistent, undoable `TimelineDocument`.
   - Pure bijective projection helpers convert between canonical time and screen pixels:
     ```ts
     export const timeToPx = (timeSec: number, pixelsPerSecond: number): number =>
       timeSec * pixelsPerSecond;

     export const pxToTime = (px: number, pixelsPerSecond: number): number =>
       px / pixelsPerSecond;

     // Anchored zoom invariant: keeps time T under cursorViewportX stationary
     export function computeZoomScrollLeft(
       cursorViewportX: number,
       oldScrollLeft: number,
       oldPps: number,
       newPps: number,
     ): number {
       const anchorTime = (oldScrollLeft + cursorViewportX) / oldPps;
       return Math.max(0, anchorTime * newPps - cursorViewportX);
     }
     ```
   - Zooming recomputes layout coordinates only and **never** mutates clip timestamps or pushes entries onto the undo stack.

---

### 4.2 Source Media Timing vs. Timeline Placement

Non-destructive editing decouples **timeline placement** from **source media slice**:

- **`sourceIn` / `sourceOut` (Source Media Space):** Offsets inside the original file (`0 <= sourceIn < sourceOut <= mediaDuration`).
- **`startTime` / `duration` (Timeline Space):** Placement on the parent track.
- **`speed` (`playbackRate` / `LinearTimeWarp`):** Non-destructive retiming factor (`> 0`, default `1.0`).
- **Core Timing Invariants:**
  $$\text{timelineDuration} = \frac{\text{sourceOut} - \text{sourceIn}}{\text{speed}}$$
  $$\text{sourceTime}(t_{\text{timeline}}) = \text{sourceIn} + (t_{\text{timeline}} - \text{startTime}) \times \text{speed}$$
  - **Left-Trim ($\Delta t$):** Adjusts both `startTime` ($+\Delta t$) and `sourceIn` ($+\Delta t \times \text{speed}$), keeping the clip's right edge and downstream source alignment fixed.
  - **Right-Trim ($\Delta t$):** Adjusts `sourceOut` (and derived `duration`), leaving `startTime` and `sourceIn` untouched.
  - **Slip Edit ($\Delta s$):** Shifts `sourceIn` and `sourceOut` equally within `[0, mediaDuration]` while holding `startTime` and `duration` constant.

---

### 4.3 Track, Clip, Transition, Marker & Keyframe Data Model

- **Normalized Flat State (`Record<Id, T>` + Ordered ID Lists):** Store `tracks`, `clips`, and `assets` in normalized lookup maps paired with `trackOrder: string[]` and per-track `clipIds: string[]`. Compared to deeply nested arrays, normalized maps prevent cascading React re-renders and simplify Immer patch diffs.
- **Asset Indirection (`assetId`):** Clips reference `MediaAsset` by ID (OTIO `MediaReference` / MLT `<producer>` pattern), enabling multiple split segments to share one asset and allowing transparent preview proxy substitution (`proxyUrl` vs. `filePath`).
- **Transitions:** Supports inline adjacent overlap (OTIO `inOffset` / `outOffset` clamped by source handle headroom) or cross-track overlap compositing (MLT `Tractor`), governing both canvas alpha/shader blending and Web Audio gain crossfading.
- **Clip-Relative Keyframes:** Keyframes store `localTime` relative to `clip.startTime` (`0 <= localTime <= duration`) sorted ascending per `KeyframeChannel`, so moving a clip automatically carries its keyframe animation without recalculating timestamps.

#### Reference TypeScript Schema Blueprint
```ts
export type Seconds = number; // Or RationalTime / integer frame index anchored to project fps

export interface MediaAsset {
  id: string;
  filePath: string;
  assetUrl: string;          // Tauri convertFileSrc(filePath)
  proxyUrl?: string;         // Optional short-GOP proxy for scrubbing
  mediaDuration: Seconds;
  fps: number;
  width: number;
  height: number;
  hasVideo: boolean;
  audioStreams: { index: number; label: string; channels: number; sampleRate: number }[];
}

export interface TimelineTransition {
  id: string;
  type: 'crossfade' | 'dissolve' | 'dip-to-black' | 'slide-left' | 'zoom-in';
  duration: Seconds;         // Overlap span (inOffset + outOffset)
  inOffset: Seconds;         // Extension into preceding clip
  outOffset: Seconds;        // Extension into succeeding clip
  enabled: boolean;
}

export interface Keyframe<T = number> {
  id: string;
  localTime: Seconds;        // Relative to clip start (0..duration)
  value: T;
  easing: 'linear' | 'step' | { type: 'bezier'; x1: number; y1: number; x2: number; y2: number };
}

export interface KeyframeChannel {
  property: 'opacity' | 'volume' | 'scale' | 'x' | 'y' | 'rotation';
  keyframes: Keyframe[];     // Sorted ascending by localTime
}

export interface TimelineClip {
  id: string;
  trackId: string;
  assetId: string;
  audioStreamIndex?: number; // Multi-track game vs. mic separation
  startTime: Seconds;        // Timeline placement
  sourceIn: Seconds;         // Trim start in source media
  sourceOut: Seconds;        // Trim end in source media
  speed: number;             // Default 1.0; duration = (sourceOut - sourceIn) / speed
  linkedClipId?: string;     // Optional A/V link
  volume: number;            // Linear gain (or dB converted at audio graph)
  muted: boolean;
  keyframes: KeyframeChannel[];
  transitionOut?: TimelineTransition;
}

export interface TimelineTrack {
  id: string;
  name: string;
  type: 'video' | 'audio' | 'overlay';
  zIndex: number;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  visible: boolean;
  clipIds: string[];         // Sorted by startTime
}

export interface TimelineMarker {
  id: string;
  time: Seconds;
  duration?: Seconds;
  label: string;
  color: string;
}

export interface TimelineDocument {
  fps: number;
  tracks: Record<string, TimelineTrack>;
  trackOrder: string[];
  clips: Record<string, TimelineClip>;
  markers: TimelineMarker[];
}
```

---

### 4.4 Performant Filmstrip Thumbnails & Audio Waveforms

Decoding video frames and raw PCM audio on the JavaScript main thread blocks UI interaction. In Tauri, heavy extraction runs asynchronously in Rust/FFmpeg background workers (`tokio::process::Command`), persisting cached artifacts under Tauri's `app_cache_dir()`.

1. **Filmstrip Thumbnail Multi-Tier Cache:**
   - **Cache Key:** `(assetId, bucketWidthSec, timestampBucket)` where `timestampBucket = Math.floor(sourceTime / intervalSec) * intervalSec`.
   - **Quantized LOD Tiers:** Snap extraction requests to discrete zoom buckets (e.g., `intervalSec ∈ { 5.0, 2.0, 0.5, 0.1 }`, selected so each tile renders `~64–160px` wide at current `pixelsPerSecond`).
   - **L1 Memory LRU Cache:** Bounded `Map<string, ImageBitmap>` (e.g., max `256–512` tiles or `~100–150 MB` budget). On eviction, explicitly call `bitmap.close()` to release GPU/decoder memory immediately.
   - **L2 Disk Cache (`app_cache_dir()`):** Store low-resolution JPEG/WebP frames (height `90–120px`) or horizontal **sprite sheets** (`tile=10x10`), avoiding thousands of individual file opens and asset-protocol roundtrips.
   - **FFmpeg Extraction Commands:**
     - Overview strip / sprite sheet: `ffmpeg -i input.mp4 -vf "fps=1/2,scale=-1:90,tile=10x10" sprite_%03d.jpg`
     - Targeted zoom/scrub frame: place `-ss <time>` **before** `-i` for fast keyframe-accelerated input seeking.

2. **Audio Waveform Multi-Resolution Peak Binning (LOD):**
   - **Never transmit raw PCM over Tauri JSON IPC.** Follow the BBC `audiowaveform` / `waveform-data.js` pattern:
     - Rust spawns FFmpeg (`ffmpeg -i input.mp4 -map 0:a:<stream> -f s16le -ac 1 -ar 8000 pipe:1`) and downsamples `(min, max)` `Int8` or `Int16` peak pairs across multiple LOD resolutions (e.g., `samplesPerPeak ∈ { 64, 256, 1024, 4096 }`, yielding `~125` down to `~2` peaks/sec).
     - Cache binary peak buffers in `app_cache_dir()` keyed by `(assetId, streamIndex, samplesPerPeak)` and transfer as compact `Int8Array` / `Int16Array` binary payloads or via asset URL.
   - **Render Complexity:** At draw time, select the finest cached LOD whose `peaksPerPixel >= 1` (or nearest coarser tier), guaranteeing `O(viewportWidthPx)` waveform rendering regardless of multi-hour recording length.

---

### 4.5 Viewport Virtualization & Canvas Rendering Pipeline

1. **Horizontal & Vertical Windowing:**
   - Compute the visible time span with a `±0.5 × viewportWidth` overscan buffer for proactive thumbnail prefetching:
     ```ts
     const overscanPx = viewportWidth * 0.5;
     const visibleStartSec = Math.max(0, (scrollLeft - overscanPx) / pixelsPerSecond);
     const visibleEndSec = (scrollLeft + viewportWidth + overscanPx) / pixelsPerSecond;
     ```
   - Only tracks intersecting `[scrollTop, scrollTop + viewportHeight]` and clips where `clipEnd > visibleStartSec && clipStart < visibleEndSec` are queried or drawn.
   - **Canvas vs. DOM Split:**
     - **HTML5 `<canvas>` Layer (scaled by `devicePixelRatio`):** Draws Time Ruler ticks, waveform peak bars, and cached `ImageBitmap` filmstrip tiles in `<2ms` with zero DOM churn.
     - **Virtualized DOM Overlay:** Renders only visible clip containers, selection outlines, trim handles, inline badges, and transition bow-ties positioned via `transform: translate3d(x, 0, 0)` to avoid layout reflows.

2. **`requestAnimationFrame` Scheduling & Zoom/Scrub Throttling:**
   - Coalesce scroll, zoom, and resize events into a **single `requestAnimationFrame` draw pass** via a `dirtyFlag` + scheduled rAF handle.
   - **Graceful LOD Fallback During Rapid Zoom/Scrub:**
     - Draw **synchronously** from whatever coarsest thumbnail or waveform LOD already exists in L1 `ImageBitmap` / memory cache (stretching/scaling existing tiles temporarily).
     - **Debounce (`80–150ms`)** high-resolution FFmpeg tile extraction for newly revealed `(assetId, bucketWidthSec, timestampBucket)` keys, and cancel stale in-flight Rust jobs when zoom/scroll moves past them.
   - **OffscreenCanvas Caching:** For static waveform strips at a fixed zoom tier, cache rendered strips in an `OffscreenCanvas` / bitmap and blit via `ctx.drawImage()` during playhead movement or horizontal panning.

---

### 4.6 Frame-Accurate Seeking & Multi-Track Preview Sync

#### 4.6.1 Single Master Clock & `requestVideoFrameCallback`
HTML5 `<video>`, `<canvas>`, and `AudioContext` maintain independent internal clocks; a multi-track NLE compositor must enforce a single **Master Clock**:

- **During Playback:** Drive timeline time from `AudioContext.currentTime` (hardware-locked audio clock):
  ```ts
  timelineTime =
    playbackAnchorTimelineSec +
    (audioCtx.currentTime - playbackAnchorAudioSec) * masterRate;
  ```
  Account for `audioCtx.outputLatency` when synchronizing visual overlays and level meters to perceived audio.
- **When Paused / Suspended / Scrubbing:** Fall back to `performance.now()`.
- **Frame-Exact Video-to-Canvas Sync (`requestVideoFrameCallback`):**
  - Polling `video.currentTime` inside a 60Hz `rAF` loop risks sampling duplicate frames or missing 24/30/50fps cadences.
  - Register `video.requestVideoFrameCallback(onFrame)` on active `<video>` elements (streamed via Tauri `convertFileSrc`), using `metadata.mediaTime` as the true decoded frame timestamp and marking the compositor canvas dirty only when a new frame arrives or playhead/animated properties change.

#### 4.6.2 Multi-Track Audio, Speed (`playbackRate`), Drift Correction & Transitions
1. **Web Audio Routing (`MediaElementAudioSourceNode` vs. `AudioBufferSourceNode`):**
   - **`MediaElementAudioSourceNode` (Primary for Video & Long Audio):** Streams directly from disk via Tauri asset protocol with minimal RAM, and natively supports `video.playbackRate = clip.speed` with `video.preservesPitch = true`. Route through a Web Audio `GainNode` (do not set `video.muted = true` if that silences the `MediaElementAudioSourceNode` graph; `createMediaElementSource` disconnects direct speaker output automatically).
   - **`AudioBufferSourceNode` (Short SFX / Overdubs):** Sample-accurate scheduling via `source.start(when, offset, duration)` on `AudioContext.currentTime` with zero seek latency, though holding decoded PCM in RAM and requiring `AudioWorklet` for pitch-preserved speed changes.
2. **Continuous Drift Correction During Playback:**
   - Compare each active `<video>` element's `video.currentTime` against `expectedSourceTime = clip.sourceIn + (masterTimelineTime - clip.startTime) * clip.speed`:
     - **Deadband (`|drift| <= 30ms`):** Keep `video.playbackRate = clip.speed`.
     - **Soft Drift (`30ms < |drift| <= 400ms`):** Micro-nudge `video.playbackRate = clip.speed * clamp(1 - drift * 0.5, 0.95, 1.05)` instead of interrupting decoding with a seek.
     - **Hard Desync (`|drift| > 400ms`):** Issue a guarded hard seek (`video.currentTime = expectedSourceTime`) with a brief `10ms` gain ramp down/up to prevent audible clicks.
3. **Transitions (Dual-Clip Overlap):**
   - Pre-warm both outgoing and incoming `<video>` elements just prior to `tStart`.
   - Compute normalized transition progress `p = (t - tStart) / duration` (plus easing). Composite both frames onto the preview `<canvas>` (`globalAlpha`, clip paths, or WebGL shader) while scheduling linear/equal-power gain ramps on both `GainNode`s anchored to `audioCtx.currentTime`.
4. **Hardware Decoder Pool Limit:**
   - WebView2/Chromium caps concurrent hardware-accelerated `<video>` decoders (typically **4–8 active elements**). Maintain a **pooled `<video>` element allocator** bound only to clips active or pre-rolling within `[playhead - 0.5s, playhead + 2.0s]`, releasing/recycling elements outside that window.

#### 4.6.3 Defeating "Seek Storms" During Continuous Scrubbing
Long-GOP game recordings (H.264/HEVC with IDR keyframes every 1–2 seconds) force backward keyframe decoding on every `video.currentTime` assignment; firing seeks on every `pointermove` event floods the decoder pipeline ("seek storm") and stalls preview.

**Required Anti-Seek-Storm Pipeline:**
1. **Single-In-Flight Seek Gate (`isSeeking` + `pendingSeekTime`):**
   - Never assign `video.currentTime` while `video.seeking === true` or `isSeeking` is active.
   - Always overwrite `pendingSeekTime` with the latest requested timestamp.
   - When `seeked` fires, clear `isSeeking` and dispatch **only** the latest `pendingSeekTime` if it differs from the current position:
     ```ts
     function requestScrubSeek(video: HTMLVideoElement, targetTime: number, isDragging: boolean) {
       state.pendingSeekTime = targetTime;
       if (state.isSeeking) return;
       dispatchSeek(video, targetTime, isDragging);
     }
     ```
2. **Fast Drag + Exact Release:**
   - While `isDragging === true`, prefer `video.fastSeek?.(t)` (with `currentTime` fallback when coarse `fastSeek` is unsupported) throttled to `~30–60ms`.
   - On `pointerup`, always issue one final exact `video.currentTime = exactSourceTime` so the parked playhead displays the exact frame.
3. **Mute Audio During Scrub:** Mute/ramp down Web Audio track gains while actively dragging to prevent abrasive audio tearing, then resync clocks on `pointerup`.
4. **Optional Short-GOP Proxy Media:** For heavy 4K or ultra-long-GOP recordings, Rust/FFmpeg can generate an optional low-res short-GOP / All-Intra preview proxy (e.g., 720p, `-g 5` or `-g 1`) mapped to `asset.proxyUrl` for instant scrubbing while exporting from the original `asset.filePath`.

---

### 4.7 Undo/Redo History Pattern & Drag Transaction Grouping

#### 4.7.1 Pattern Comparison
| Approach | Mechanism | Strengths | Trade-offs |
| :--- | :--- | :--- | :--- |
| **Command Pattern** | Explicit `{ execute(), undo(), redo(), label }` objects | Minimal memory; explicit action labels; easy coalescing | Requires hand-writing inverse logic for every new composite edit |
| **Full Snapshot Stack** | Clone full state per action | Zero boilerplate | High memory/GC pressure as documents grow |
| **Immer `produceWithPatches` + Zustand/Zundo** | Structural sharing + forward `patches` & `inversePatches` | Automatic invertibility across complex compound edits (split + ripple + re-link); compact deltas | Must strictly exclude ephemeral UI state via `partialize` or a separate store |

**Recommendation for Clipmaid:** Pair **Zustand + Immer (`produceWithPatches`)** (or `zundo` `temporal` middleware restricted via `partialize` to `TimelineDocument` only) with semantic `actionLabel` metadata (`"Move Clip"`, `"Trim In"`, `"Ripple Delete"`).

#### 4.7.2 Persistent Document vs. Ephemeral Interaction State & `pointerup` Commit
Pointer gestures (`pointermove` for clip drags, trim handles, keyframe dragging, or Inspector sliders) fire at `60–120Hz`. Recording intermediate frames floods the undo stack.

- **Persistent Store (`TimelineDocument`):** `fps`, `tracks`, `trackOrder`, `clips`, `markers`, `canvas`. **Tracked by Undo/Redo.**
- **Ephemeral Store (`InteractionState`):** `playheadTime`, `isPlaying`, `pixelsPerSecond`, `scrollLeft`, `selectedClipIds`, `snapGuides`, `activeDragPreview`. **Never tracked by Undo/Redo.**

**Option A — Baseline Snapshot + Ephemeral Draft → Single `pointerup` Commit (Recommended):**
1. **`pointerdown`:** Capture `baselineDocument` (or affected clip snapshot) in an interaction ref/ephemeral store; push nothing to history.
2. **`pointermove`:** Mutate only the ephemeral preview draft (`activeDragPreview`) for 60fps UI/canvas feedback.
3. **`pointerup` / `pointercancel`:**
   - On `pointercancel` / `Escape`: discard ephemeral draft and restore cleanly with zero history impact.
   - On `pointerup`: run `produceWithPatches(baselineDocument, finalDraftRecipe)`. If `patches.length === 0` (e.g., click without movement), **skip pushing to history**. Otherwise push **one** `{ patches, inversePatches, label }` entry onto `past` and clear `future`.

**Option B — Zundo `temporal.pause()` / `resume()` Caveat & Fix:**
Calling `temporal.pause()` suppresses intermediate history entries, **but calling `resume()` alone does not commit a diff between pre-drag and post-drag state**. Re-anchor the pre-drag snapshot while paused before applying the final state:
```ts
// Safe Zundo single-entry drag commit pattern:
// 1. pointerdown: preDragDoc = useTimelineStore.getState().doc; temporal.pause();
// 2. pointermove: update store freely at 60fps (untracked while paused)
// 3. pointerup:
const finalDoc = useTimelineStore.getState().doc;
if (!isEqual(preDragDoc, finalDoc)) {
  useTimelineStore.setState({ doc: preDragDoc }); // still paused -> untracked
  useTimelineStore.temporal.getState().resume();
  useTimelineStore.setState({ doc: finalDoc });  // commits 1 clean undo step
} else {
  useTimelineStore.temporal.getState().resume();
}
```

**Keyboard Nudge Coalescing:** For rapid discrete actions such as `Alt + Left`/`Right` frame nudging or continuous arrow-key slider adjustments, coalesce consecutive edits sharing `(actionType, targetId)` within a `~400ms` debounce window by updating the top history entry's forward patches while preserving its original `inversePatches`.

---

## 5. Gate 1 Completeness Checklist Against R1

The matrix below verifies that every topic requested in **R1 (Wave 1 — CapCut Internet Research)** is fully specified in this document prior to advancing to Wave 2 (`docs/cut-architecture.md`).

| R1 Sub-Agent | Required R1 Topic | Section Coverage in `docs/capcut-research.md` | Status |
| :--- | :--- | :--- | :--- |
| **Sub-Agent 1: UI/UX & Layout** | 4-Panel Layout (Asset/Tool top-left, Player top-center, Context Inspector top-right, Full-width Timeline bottom) | §2.1, §2.2, §2.3, §2.4, §2.5 | Complete |
| **Sub-Agent 1: UI/UX & Layout** | Exact Timeline Toolbar layout & controls | §2.5 (Left & Right toolbar breakdown) | Complete |
| **Sub-Agent 1: UI/UX & Layout** | Split-pane resizing & layout reset | §2.6 | Complete |
| **Sub-Agent 1: UI/UX & Layout** | Dark-mode contrast hierarchy & Clipmaid purple/blue/magenta accent adaptation | §2.6 (Reference hierarchy + Clipmaid `tokens.css`/`design.md` mapping) | Complete |
| **Sub-Agent 1: UI/UX & Layout** | Clip representation (filmstrips, waveforms, badges, selection border, trim handles, transition bow-tie) | §2.5 (Track Headers & Clip Rendering Anatomy) | Complete |
| **Sub-Agent 1: UI/UX & Layout** | Complete Windows keyboard shortcuts (`Space`, `Ctrl+B`, `Ctrl+Z`, `Ctrl+Shift+Z`, `Delete`, frame-stepping, zoom, toggles) | §2.7 (§2.7.1 – §2.7.5) | Complete |
| **Sub-Agent 2: Editing Features** | Main Track Magnet, Auto Snapping (playhead, clip edges, markers), Track Linkage | §3.1 (§3.1.1 – §3.1.3) | Complete |
| **Sub-Agent 2: Editing Features** | Split, Edge-Trim, Ripple Delete, Slip/Slide, Copy/Paste/Duplicate, Multi-Select | §3.2 (Clip Operations table + math invariants) | Complete |
| **Sub-Agent 2: Editing Features** | Freeze Frame, Reverse, Extract Audio, Compound Clips / Grouping, Markers | §3.1.3, §3.2 | Complete |
| **Sub-Agent 2: Editing Features** | Transform (Position X/Y, Scale, Rotation, Opacity, Flip/Mirror, Crop) | §3.3.1 | Complete |
| **Sub-Agent 2: Editing Features** | Speed (Normal + Curve Presets, Keep Pitch, duration coupling) | §3.3.2 | Complete |
| **Sub-Agent 2: Editing Features** | Audio (Volume in dB, Fade In/Out, Mute, Loudness Normalization) | §3.3.3 | Complete |
| **Sub-Agent 2: Editing Features** | Text / Subtitles (Font, Color, Outline/Stroke, Background, Shadow, In/Out/Loop Animation, Auto Captions) | §3.3.4 | Complete |
| **Sub-Agent 2: Editing Features** | Transitions (Cross Dissolve, Dip to Black, Slide, Zoom, headroom/duration rules) | §3.3.5 | Complete |
| **Sub-Agent 2: Editing Features** | Filters / Adjustments (Brightness, Contrast, Saturation, Temp, Vignette, etc.) | §3.3.6 | Complete |
| **Sub-Agent 2: Editing Features** | Basic Keyframes & Easing Graph (`Alt+K`) | §3.3.7 | Complete |
| **Sub-Agent 3: Architecture & Perf** | Non-destructive data model (`time` in seconds/frames/rational vs. `pixelsPerSecond` zoom projection) | §4.1, §4.2, §4.3 | Complete |
| **Sub-Agent 3: Architecture & Perf** | Performant filmstrip thumbnails & audio waveforms (L1/L2 caching, LOD, virtualization, `rAF`, debounce/throttle) | §4.4, §4.5 | Complete |
| **Sub-Agent 3: Architecture & Perf** | Frame-accurate video/audio seeking, multi-track preview sync, anti-seek-storm pipeline, decoder pool | §4.6 (§4.6.1 – §4.6.3) | Complete |
| **Sub-Agent 3: Architecture & Perf** | Undo/Redo history pattern & single-entry `pointerup` drag transaction grouping | §4.7 (§4.7.1 – §4.7.2) | Complete |
