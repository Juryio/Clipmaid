# Clipmaid

A lightweight Windows desktop game clipping tool built with **Tauri v2**, **Rust**, and **React + TypeScript + Tailwind CSS**.

> **Co-op Project & AI Assistants:** Multiple contributors work together on Clipmaid. Please work on feature branches and open Pull Requests rather than pushing directly to `main`. If you use an AI coding assistant, see [`AGENTS.md`](./AGENTS.md) for architecture details, workflow rules, and verification commands.

## Download & Installation (Windows)

Die fertige Setup-Datei findest du immer auf der **[Releases-Seite](https://github.com/Juryio/Clipmaid/releases/latest)**.

1. **Herunterladen:** Lade unter **Assets** die Datei `Clipmaid_0.1.0_x64-setup.exe` herunter (All-in-One-Installer inkl. `ffmpeg.exe` und `ffprobe.exe` – es muss nichts zusätzlich installiert werden).
2. **Ausführen & SmartScreen bestätigen:** Starte die heruntergeladene Setup-Datei. Da Clipmaid ein Open-Source-Build ohne kostenpflichtiges Code-Signing-Zertifikat ist, zeigt Windows beim ersten Start ggf. die Meldung *„Der Computer wurde durch Windows geschützt“* → klicke auf **Weitere Informationen → Trotzdem ausführen**.
3. **Installieren:** Folge dem deutschen Installations-Assistenten. Clipmaid wird in deinem Benutzerordner (`%LOCALAPPDATA%\Clipmaid`) inkl. Desktop- und Startmenü-Verknüpfung installiert.
4. **Erster Start:**
   - Öffne Clipmaid und gehe zu **Einstellungen**.
   - Wähle **Monitor**, **Speicherort**, **Hotkeys** (Standard: `F8` zum Clippen), **Farb-Design** (sanftes Dunkel, Warm oder Hell) sowie optional einzelne Apps wie **Discord** als eigene Tonspur.
   - Klicke oben links auf **Replay-Buffer starten** – ab dann kannst du jederzeit per Hotkey sofort clippen.

## Architecture

- **Single Windows Desktop App**: Bundled via Tauri v2 (Rust backend + WebView2 UI) into a single `.exe` / NSIS installer.
- **Capture & Replay Buffer (Windows-native)**: `windows-rs` (`Windows.Graphics.Capture` / DXGI + WASAPI + GPU hardware encoding) for minimal FPS overhead while gaming.
- **Clip Processing**: FFmpeg sidecar / CLI for lossless trimming, audio track mixing, thumbnails, and export compression (e.g., Discord size presets).

## Prerequisites

- **Node.js** 22+ and **pnpm**
- **Rust** toolchain (`rustup`, `cargo`, `clippy`, `rustfmt`)
- **FFmpeg** (`ffmpeg` / `ffprobe` on `PATH` for development; for building the Windows NSIS installer, place `ffmpeg.exe` and `ffprobe.exe` in `src-tauri/binaries/`, which is gitignored)
- *(On Linux dev hosts)* `x86_64-pc-windows-msvc` target + `cargo-xwin` + `lld` + `llvm` + `nsis` for Windows cross-checks and builds

## Development

```bash
# Install frontend dependencies
pnpm install

# Run frontend typecheck, lint, and production bundle
pnpm typecheck
pnpm lint
pnpm build

# Run Rust unit tests (host)
cargo test --manifest-path src-tauri/Cargo.toml

# Cross-check Windows build (incl. windows-rs capture APIs) from Linux
cargo xwin check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc

# Run the desktop app on Windows
pnpm tauri dev
```