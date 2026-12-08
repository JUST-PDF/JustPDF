<div align="center">

# JustPDF

**A 100% local, open-source PDF viewer and editor — no paywalls, no sign-up**<br>
View, edit, annotate, truly redact, run offline Korean/English OCR and use an optional AI assistant, in the browser or as a Windows app.

[![Latest release](https://img.shields.io/github/v/release/JUST-PDF/JustPDF?label=release&color=success)](https://github.com/JUST-PDF/JustPDF/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![GitHub Pages](https://img.shields.io/website?url=https%3A%2F%2Fjust-pdf.github.io%2FJustPDF%2F&label=GitHub%20Pages&up_message=live&up_color=success&down_message=down)](https://just-pdf.github.io/JustPDF/)

**[Download for Windows](https://github.com/JUST-PDF/JustPDF/releases/latest)** &nbsp;·&nbsp; **[Open the web app](https://just-pdf.github.io/JustPDF/)**

[한국어 README](README.md) · [Report a bug / request a feature](https://github.com/JUST-PDF/JustPDF/issues/new/choose) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

<img src="docs/images/viewer-ai.png" alt="JustPDF main window — a sample PDF in the viewer and the AI side panel showing a structured summary of the whole document">

</div>

> [!NOTE]
> The user interface and most documentation are currently in **Korean**. This page is a short English summary.

JustPDF is a ribbon-style PDF viewer and editor that runs entirely on your machine.
The web app and the Windows desktop app share the same code.
Rendering, editing, saving and OCR all happen locally. A document only leaves your PC when you turn on an AI request yourself or open a PDF from a URL.

## Get it

### Windows app

1. Download **`JustPDF_<version>_x64-setup.exe`** from the [latest release](https://github.com/JUST-PDF/JustPDF/releases/latest).
2. Run it. It installs for the current user without admin rights and registers JustPDF as an "Open with" app for PDF files.
3. If **"Windows protected your PC"** appears, choose **More info → Run anyway**. The installer is not code-signed, so SmartScreen warns about it. Only do this for files downloaded from this repository's releases.

Windows 10/11 (64-bit). After installation it works fully offline.
To verify the download, run `Get-FileHash .\JustPDF_*_x64-setup.exe` in PowerShell and compare the result with the SHA-256 value in the release notes or the attached `SHA256SUMS.txt`.

### Web app (no install)

Open **<https://just-pdf.github.io/JustPDF/>**. Documents are processed inside your browser and are never uploaded.
Local CLI agents and the built-in MCP server are desktop-only. On the web, OCR runs single-threaded (GitHub Pages cannot send cross-origin isolation headers), so it is slower.

## Features

| Area | What you get |
|---|---|
| **Viewer** | Multiple tabs, lazy rendering for large files, search, thumbnails and outline, open from URL, presentation mode, print the final version |
| **Editing** | Page organizer (rotate, delete, duplicate, reorder, merge, split), in-place text editing, text boxes, images, signatures and stamps, watermarks, headers and page numbers, Korean AcroForm filling, compression, PDF ↔ image |
| **Annotations** | Highlight, underline, strikeout, pen, shapes, notes and links saved as native PDF annotations that stay editable when reopened |
| **Permanent redaction · Leak Guard** | Removes the covered text and image data when saving (page rebuilt at 250 DPI), warns if the same phrase is still visible on another page, cleans metadata |
| **Offline OCR** | PP-OCRv5 running locally (WebGPU, falling back to WASM); saves searchable PDFs; no internet required |
| **AI (optional)** | Bring your own API key (Gemini, OpenAI, Mistral, Upstage Solar or any OpenAI-compatible server) or use a CLI you are already signed in to (Claude Code, Codex, Antigravity CLI). Redacted areas are never sent, and large requests show estimated tokens and calls first. Resizable side panel and automatic model list after a successful connection test |
| **Built-in MCP server** (desktop) | Lets an external AI client read the open document and propose edits. Off by default, bound to `127.0.0.1`, token required |
| **AI edit permissions** | Read-only / review before applying (default) / apply automatically. AI only changes the in-memory document; saving to disk and confirming redactions always stay with you |

## Build from source

> [!IMPORTANT]
> Run **`npm run fetch-assets`** after `npm install`. The Korean font (NanumGothic) and the OCR model (PP-OCRv5, about 18 MB) are not in the repository; this command downloads them and checks their SHA-256 hashes.

Web (Node.js 22.13 or later):

```bash
git clone https://github.com/JUST-PDF/JustPDF.git
cd JustPDF
npm install
npm run fetch-assets
npm run dev          # http://localhost:5173
```

Windows desktop app (Tauri v2, NSIS installer). You also need Rust (the version is pinned by `src-tauri/rust-toolchain.toml` and installed automatically by rustup), Visual Studio Build Tools with "Desktop development with C++", and the WebView2 runtime (built into Windows 11).

```bash
npm run desktop:dev    # development: Vite dev server + native window
npm run desktop:build  # installer: src-tauri/target/release/bundle/nsis/
```

Tests: `npm run typecheck`, `npm test` (Vitest), `cd src-tauri && cargo test`, `npm run release:check`. See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## Documentation

Detailed documentation is in Korean: [design](docs/DESIGN.md), [manual testing](docs/MANUAL_TESTING.md), [release process](docs/RELEASING.md).

## Disclaimer and license

JustPDF is provided **"AS IS"** under the [Apache License 2.0](LICENSE), without warranties of any kind.
Redaction, OCR, AI and MCP features are assistive tools. Always open the saved file and check that redacted content is really gone; the final review is your responsibility.
Data you send to an AI provider (through an API or a local CLI) is subject to that provider's terms and privacy policy.

Copyright 2026 JUST-PDF. See [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled third-party components.
