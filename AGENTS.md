# AGENTS.md — AI Assistant Guide for Clipmaid

This file gives AI coding assistants (and human contributors) all essential context about **Clipmaid** so you can work effectively from your first turn.

## 1. Project Overview

**Clipmaid** is a lightweight **Windows-only** desktop game clipping application (similar in spirit to Medal.tv / SteelSeries GG), packaged as a **single desktop application** (`.exe` / NSIS installer) using **Tauri v2**.

- **Target OS:** Windows only (Windows 10/11). Development and CI checks may also run on Linux cloud VMs via Windows cross-compilation (`cargo-xwin`).
- **Core Goals:** Minimal FPS/CPU/RAM overhead while gaming in the background, instant replay-buffer clipping, fast timeline trimming, multi-track audio (game + mic), and quick export (e.g., Discord file-size presets).

## 2. Co-op / Multi-Contributor Workflow (Important!)

Clipmaid is a **collaborative co-op project** actively worked on by multiple people (and their AI assistants). Follow these rules strictly:

- **Never push directly to `main`.** Always create a dedicated branch (`feat/<name>`, `fix/<name>`, `chore/<name>`) and open a **Pull Request** on GitHub.
- **Sync before starting work:** Fetch `origin` and base new branches on the latest `origin/main` to avoid merge conflicts.
- **Keep PRs focused and reviewable:** Include a clear summary and verification steps in the PR description so collaborators can review quickly.
- **Do not commit secrets, local configs, or large binaries:** Platform sidecar binaries (such as `ffmpeg.exe`) belong in `src-tauri/binaries/` (gitignored) or automated download/build steps—never committed to Git.
- **Never commit mock data, test fixtures, or demo content to GitHub:** Only production-ready code without hardcoded demo clips, fake users/friends, fake telemetry, or placeholder stats may be committed or pushed. Real backend state and clean empty states must be used in committed code.
- **Respect existing architecture decisions:** Before introducing new frameworks, switching package managers, or making major structural changes, discuss/confirm with the user first.

## 3. Tech Stack & Architecture

- **Desktop Shell:** Tauri v2 (`src-tauri/tauri.conf.json`, NSIS bundle target)
- **Frontend (`src/`):**
  - React 19 + TypeScript (`strict: true`) + Vite 6 + Tailwind CSS v4 + `lucide-react`
  - **Package manager:** `pnpm` (always use `pnpm` and keep `pnpm-lock.yaml` in sync; do not use `npm` or `yarn`)
- **Backend (`src-tauri/`):**
  - Rust (edition 2021)
  - **Capture & Replay Buffer (`src-tauri/src/capture/`):** Windows-native capture via `windows-rs` (`Windows.Graphics.Capture` / DXGI + WASAPI + GPU hardware encoding via NVENC / AMD AMF / Intel QuickSync). Keep Windows-only APIs gated behind `#[cfg(target_os = "windows")]` with clean abstractions/stubs so unit tests still run on Linux dev hosts.
  - **Media Processing (`src-tauri/src/ffmpeg/`):** FFmpeg CLI / sidecar for lossless clip trimming (stream copy), audio track mixing, thumbnail generation, and export compression.
  - **IPC (`src-tauri/src/commands.rs`):** Tauri commands exposed to the React frontend.

## 4. Environment & Verification Commands

Cloud dev environments are configured automatically via `.agents/environment.json` (installs FFmpeg, LLVM/LLD, NSIS, Linux Tauri host libs, Rust `x86_64-pc-windows-msvc` target, `cargo-xwin`, and `pnpm` dependencies).

Before committing or opening a PR, run the relevant checks:

```bash
# Frontend
pnpm typecheck
pnpm lint
pnpm build

# Rust host tests & formatting
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml --check

# Windows MSVC cross-check (on Linux dev hosts, validates windows-rs code)
cargo xwin check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc

# Run the desktop app locally on Windows
pnpm tauri dev
```

## 5. Conventions

- Write code, identifiers, comments, and commit messages in **English**.
- Reply to contributors in whatever language they use (e.g., German or English).
- Keep UI dark-mode-first and responsive for desktop window sizes (`minWidth: 960`, `minHeight: 600`).
