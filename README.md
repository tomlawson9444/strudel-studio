# Strudel Studio

**Describe music in plain English and get live, editable, multi-layer [Strudel](https://strudel.cc) tracks**—not a black-box MP3. Play, live-code, arrange sections, swap sounds, pull in custom or web-discovered samples, merge tracks, and export WAV or individual stems (`.zip`).

Works with **Claude Code**, **Antigravity (`agy`)**, **Claude API**, **OpenAI API** (or OpenRouter/compatible gateways), **Gemini API**, or **local Ollama**—and you can explore, play, edit, merge, and export demo tracks with **no AI credentials at all**.

![Strudel Studio — Dark Mode Studio](docs/studio-dark.png)

---

## Features

- **Multi-agent switching & A/B Compare:** Switch between **Claude Code**, **Antigravity** (with model selector), **Claude API**, **OpenAI**, **Gemini**, or **Ollama** right from the top-right bar. Have both Claude Code and Antigravity signed in? Click **Compare both** to compose side-by-side, audition each, and open or mix them together.
- **Prompt Improver (`✦ Improve`):** Turn a rough idea into a sharper, musically specific prompt—review, edit, and approve it before sending (works in both Compose and Chat).
- **Dry-run checked before you hear it:** Every layer is evaluated in the real Strudel engine before playback. Syntax errors, silent bars, and unknown sound names automatically loop back to the AI to repair (up to two rounds).
- **Hands-on Studio & Live Performance:**
  - Live-editable syntax-highlighted Strudel code per layer, pattern wheel, and one-bar piano rolls following the playhead.
  - Mute, Solo, Level, **FX macros** (Filter / Space / Pan), **Tap Tempo**, **Live Key Transpose**, and a real-time **Audio Visualizer** (click to switch Spectrum ↔ Waveform).
  - **Visual Song Arranger:** Build Intro / Main / Breakdown / Drop sections in a layer × section grid compiled straight to Strudel `arrange(...)`.
  - **Per-layer AI tweak (`✦`)**, **Reusable Layer Snippets (`★`)**, **Version History**, **Undo / Redo**, and **Fork**.
- **Sound Browser, Custom Vault & Web Sound Discovery:**
  - Audition 600+ built-in synths, drum machines, VCSL acoustic samples, and General MIDI soundfonts (`gm_*`, including choir/voice patches).
  - Upload your own `.wav`/`.mp3`/`.ogg`/`.flac` samples, load remote GitHub Strudel packs (`eddyflux/crate`, `yaxu/clean-breaks`, `switchangel/breaks`, `switchangel/pad`, or any `strudel.json`), or search open web audio directly inside the drawer.
  - Toggle **Find web sounds** on Compose so the AI automatically hunts open web audio libraries, downloads 1–3 fitting samples into your local `samples/` vault, and weaves them into the track.
- **Merge Two Tracks:** Click either track's wheel icon to preview it, then combine via **AI blend**, **Layer mixer** (auto-transposes keys & snaps tempo, no AI), **Sequence** (crossfade arrangement, no AI), or **Style transfer**.
- **Exports:** Strudel code (`.js`), offline **Audio (`.wav`)**, **Stems (`.zip`)** with one WAV per layer, `strudel.cc` share links, and full project `.json` files.
- **Library, Dark Mode & AI Water Tracker:** Local IndexedDB library with clickable `#tag` filters, light/dark theme toggle, and a playful header **AI Water Tracker** estimating data-center cooling water from real token usage.

---

## Screenshots

| Compose & Multi-Agent Dock | Merge & Layer Mixer |
| --- | --- |
| ![Compose view](docs/compose.png) | ![Merge view](docs/merge.png) |

| Sound Browser & Web Audio Discovery |
| --- |
| ![Sound Browser](docs/sound-browser.png) |

---

## Quick Start

Requires **Node.js 20+**.

```sh
git clone https://github.com/tomlawson9444/strudel-studio.git
cd strudel-studio
npm install
npm run dev
```

Open **http://localhost:5173**. Click **Load demo tracks** to try playback, live coding, FX, arranging, merging, and WAV/Stems export immediately—no API key required.

For single-port production mode:

```sh
npm run build
npm start   # serves on http://127.0.0.1:8787
```

---

## Connecting an AI Provider

Use the switcher at the **top right** (click `▾` to see all detected providers and model pickers):

| Provider | Setup | Notes |
| --- | --- | --- |
| **Claude Code** | Install [Claude Code](https://claude.com/product/claude-code) & sign in (or click **Claude Code** in the app) | Uses your Claude Pro / Max / Team plan; no API key needed (`STUDIO_CC_MODEL`, default `opus`) |
| **Antigravity (`agy`)** | Install & authenticate Antigravity CLI | Uses your Antigravity quota with full model picker (`STUDIO_AGY_MODEL`, default `gemini-4-neon-high`) |
| **Claude API** | `export ANTHROPIC_API_KEY=...` (or `ant auth login`) | Pay-as-you-go Anthropic Console (`STUDIO_MODEL`, default `claude-opus-5-5`) |
| **OpenAI / Compatible** | `export OPENAI_API_KEY=...` (optional `OPENAI_BASE_URL` for OpenRouter / LM Studio) | Structured JSON output (`STUDIO_OPENAI_MODEL`, default `gpt-4.1`) |
| **Google Gemini API** | `export GEMINI_API_KEY=...` | Native JSON schema output (`STUDIO_GEMINI_MODEL`, default `gemini-2.5-pro`) |
| **Local Ollama** | Run `ollama serve` with a local model pulled | Auto-detected at `http://127.0.0.1:11434` (`OLLAMA_HOST`, `STUDIO_OLLAMA_MODEL`) |

See [.env.example](.env.example) for all optional environment variables (`PORT`, `HOST`, `STUDIO_SAMPLES_DIR`, etc.).

---

## Keyboard Shortcuts

- **Space** — Play / stop
- **1–9** — Mute / unmute layer 1–9
- **Shift + 1–9** — Solo layer 1–9
- **Ctrl + Enter** (or **⌘ + Enter**) — Compose track

---

## Architecture

```text
Browser (Vite + React + TypeScript)            Local Server (Hono + Node)
  @strudel/web + @strudel/soundfonts             /api/generate        /api/edit
  validate.ts: dry-run every layer     ⇄ SSE ⇄   /api/repair          /api/merge
  compile.ts: stack() / arrange()                /api/improve-prompt  /api/samples/*
  IndexedDB (Dexie): tracks, history,            Claude Code / Antigravity / Claude API /
  snippets                                       OpenAI / Gemini / Ollama (structured JSON)
```

The local server binds to `127.0.0.1` by default, rejects non-localhost origins, and never exposes credentials to the browser.

---

## Tests

```sh
npm run typecheck     # TypeScript check
npm test              # 26 unit tests (evaluates compiled code with real Strudel core)
npm run dev           # then, in another terminal:
npm run e2e           # 54 headless Chromium E2E checks (playback, exports, merges, studio features)
```

`npm run e2e` uses `/usr/bin/chromium`; set `CHROME=/path/to/chrome` to use another browser. It makes no paid AI calls.

---

## License

**AGPL-3.0-only** — matching [Strudel](https://strudel.cc), which this app bundles. See [LICENSE](LICENSE).
