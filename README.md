# Clipmaid

A lightweight Windows desktop game clipping tool built with **Tauri v2**, **Rust**, and **React + TypeScript + Tailwind CSS**.

> **Co-op Project & AI Assistants:** Multiple contributors work together on Clipmaid. Please work on feature branches and open Pull Requests rather than pushing directly to `main`. If you use an AI coding assistant, see [`AGENTS.md`](./AGENTS.md) for architecture details, workflow rules, and verification commands.

## Architecture

- **Single Windows Desktop App**: Bundled via Tauri v2 (Rust backend + WebView2 UI) into a single `.exe` / NSIS installer.
- **Capture & Replay Buffer (Windows-native)**: `windows-rs` (`Windows.Graphics.Capture` / DXGI + WASAPI + GPU hardware encoding) for minimal FPS overhead while gaming.
- **Clip Processing**: FFmpeg sidecar / CLI for lossless trimming, audio track mixing, thumbnails, and export compression (e.g., Discord size presets).

## Prerequisites

- **Node.js** 22+ and **pnpm**
- **Rust** toolchain (`rustup`, `cargo`, `clippy`, `rustfmt`)
- **FFmpeg** (`ffmpeg` / `ffprobe` on `PATH` for development)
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