# Android RisuAI

**Unofficial Android Fork of [RisuAI](https://github.com/kwaroran/RisuAI) (v2026.12.240)**

- **App Name:** Android RisuAI
- **Android Package ID:** `org.androidrisuai.app`
- **License:** [GNU General Public License v3.0 (GPL-3.0)](./LICENSE)
- **Legal Documents:** [Terms of Service (`TERMS.md`)](./TERMS.md) · [Privacy Policy (`PRIVACY.md`)](./PRIVACY.md)

> **Modification Notice (2026-12-11):**  
> This repository is an unofficial, modified Android distribution of RisuAI created for mobile usability. It is **not** officially affiliated with or maintained by Kwaroran or Sionyw.

---

## Credits & Upstream Attribution

This project stands on the shoulders of remarkable open-source projects. We deeply respect and thank their creators and contributors:

- **Original RisuAI:** Copyright (C) 2024 **Kwaroran** & Contributors — https://github.com/kwaroran/RisuAI (GPL-3.0)  
  All core architecture, AI integrations, lorebook/regex/Lua/plugin systems, and character engines come from RisuAI. Please support the original project ([Patreon](https://www.patreon.com/RisuAI)).
- **PocketRisu:** **PocketRisu Creators & Contributors** — https://github.com/PocketRisu/PocketRisu (GPL-3.0)  
  Key mobile UX workflows (orphan media/data cleanup, bulk message deletion, display theme/CSS presets and split settings, split chat-bot settings, additional assets gallery viewer, pinned character grid button, and mobile touch drag-and-drop sidebar interactions) were deeply inspired by PocketRisu's design.
- **HaejeokRisuai (해적리스):** **nevaeh5379** & Contributors — https://github.com/nevaeh5379/HaejeokRisuai  
  Inspired the direction of replacing slow WebView IndexedDB storage with a native SQLite-backed database layer and save-loop optimizations for faster loading and smoother mobile performance while maintaining 100% save compatibility with original RisuAI.
- **App Icon Attribution:** The Android robot motif in the app icon is reproduced or modified from work created and shared by Google and used according to terms described in the Creative Commons 3.0 Attribution License (CC BY 3.0).

---

## Key Modifications for Android

- **Capacitor Android Packaging & Native Bridge (`android/`, `src/ts/capacitorBridge.ts`)**
  - Edge-to-edge system bar / cutout / IME inset handling and pinch-to-zoom support
  - External Android file chooser (`ACTION_GET_CONTENT`) with multi-file module import support
  - Streaming Android `MediaStore` downloads with real-time progress bar (`DownloadProgressBar.svelte`)
  - Native disk-cached `/api/asset/<hex>` streaming for fast chat loading and full plugin/HTML export compatibility (e.g., Clean Log, V3 plugins)
  - Guaranteed `application/wasm` MIME serving in WebView for native-speed `@panpka/rapidcbs` WASM CBS parsing and Lua execution
- **Upstream v2026.12.240 Optimizations + Native SQLite (WAL) Storage** *(inspired by RisuAI upstream & HaejeokRisuai)*
  - Incorporates upstream RisuAI v2026.12.240 core updates: `@panpka/rapidcbs` default CBS engine, opt-in per-chat `RisuSave` blocks (`splitChatSaving`), `saveChangeTracking` (`Reflect.ownKeys`), `streamed_fetch` chunk coalescing, streaming low-RAM module import, `getDatabase`/`patchDatabase` partial writes, Lua edit callback caching, Aurora theme, `--risu-radius-scale`, custom HTML onboarding & floating buttons, GPT-5.6 / Kimi K3 / NAI 5 / Voyage Context 4 support, and Pyodide removal
  - Android native SQLite (WAL mode) + atomic `fsync` file-backed storage (`RisuSqliteStore.java`) with automatic zero-loss IndexedDB→SQLite migration
  - Zero-copy local HTTP binary reads (`/__risu_sqlite__/get/<hex>`) and direct `/api/asset/<hex>` disk streaming without double storage
  - Native batch streaming backup export (all asset formats including WebP/JPG/MP4/MP3) & single-transaction batch restore (100% byte-compatible with original RisuAI `.bin` backups)
  - Event-driven 0ms flush wakeup, 64-bit dual-hash deduplication, surgical character/lore/chat reactive tracking, debounced token counting & CBS highlighting, and full V2/V3 plugin DB write hooks
- **Mobile Chat & Editing Enhancements**
  - Stable edit-mode scroll anchoring (`scrollAnchor.ts`) without internal textarea scrollbars
  - Bulk chat deletion (single message, rewind below, delete above)
  - Dynamic Chat Editor with line numbers, Find/Replace, undo, and a standalone Log Exporter (TXT/HTML/PNG with live browser CSS inlining, split HTML copy/save, asset embedding, and `[LBDATA]` filtering)
  - Adjustable chat-list bottom toggle drawer height
  - Fullscreen code/text editor with wrapped-line-aligned line numbers, Find/Replace, and go-to-line (`FullscreenCodeEditor.svelte`), plus separated Copy/Clear/Expand toolbar and individual Regex & Lorebook export
  - Custom CSS / Custom HTML compatibility fixes and Ollama model loading fixes
- **Mobile Settings, Sidebar & Asset Management**
  - Two-screen Sound & Display settings (`테마 및 CSS` / `디스플레이 · 소리 설정`) with `.json`/`.risutheme`/`.css` theme presets and per-section resets
  - Three-screen Chat Bot settings (`모델` / `매개변수` / `커스텀 모델`)
  - Pinned Character Grid button above character icons and mobile touch long-press drag-and-drop reordering & folder creation (`Sidebar.svelte`)
  - Orphan media/data cleanup tool (`orphanCleanup.ts`, `OrphanCleanupPanel.svelte`) with instant SQLite size indexing
  - Fullscreen searchable Additional Assets gallery & ghost-free swipe lightbox viewer with grab-and-drag reordering, replace, sort, and animated inline asset renaming (`AssetViewerModal.svelte`)
- **Fork Legal & Licensing Compliance**
  - Dedicated `Android RisuAI` Terms of Service & Privacy Policy viewer (`TERMS.md`, `PRIVACY.md`, `LegalDocModal.svelte`)
  - Separate notices and links to original RisuAI/Sionyw legal terms wherever optional RisuAI services (Risu Account login/sync, Risu Realm) are used
  - Independent app name (`Android RisuAI`) and package ID (`org.androidrisuai.app`)

---

## Building from Source

### Prerequisites
- Node.js 22+ & `pnpm`
- JDK 21
- Android SDK (API 35)

### 1. Install Dependencies & Build Web Bundle

```bash
pnpm install
```

Set `VITE_RISU_LEGAL_CONFIGURED=TRUE` only if you have reviewed and complied with `src/lib/Others/Legal.svelte` (configured your own Terms/Privacy documents if redistributing):

```powershell
# PowerShell
$env:VITE_RISU_LEGAL_CONFIGURED = "TRUE"
pnpm run android:build
```

### 2. Optional Release Signing (`android/keystore.properties`)

This repository does **not** include any private signing key. To build a signed release APK, create `android/keystore.properties` (gitignored) or set environment variables (`RISU_KEYSTORE_PATH`, `RISU_KEYSTORE_PASSWORD`, `RISU_KEY_ALIAS`, `RISU_KEY_PASSWORD`):

```properties
storeFile=/absolute/or/relative/path/to/your-release.keystore
storePassword=YOUR_STORE_PASSWORD
keyAlias=YOUR_KEY_ALIAS
keyPassword=YOUR_KEY_PASSWORD
```

### 3. Build Android APK

```powershell
cd android
.\gradlew.bat assembleRelease
```

The output APK will be located under `android/app/build/outputs/apk/release/`.

---

## License

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version**.

See [`LICENSE`](./LICENSE) for the full license text.
