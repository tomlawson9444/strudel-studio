# Strudel Studio

Describe music in plain words and Claude Code or Antigravity writes it as a [Strudel](https://strudel.cc) track you can play, arrange, tweak, download and merge with other tracks.

- **Multi-agent composing & A/B compare:** switch at the top right between **Claude Code** and **Antigravity (`agy`)** (with model picker), or click **Compare both** to compose with both agents side by side, audition each, and open or mix them together.
- **Prompt improver:** click **✦ Improve** to sharpen a rough prompt or chat edit and review/edit/approve it before sending.
- **Checked before you hear it:** every layer is dry-run in the real Strudel engine. Syntax errors, unknown sounds and silent layers go back to the active AI agent to fix (up to two rounds), and the app tells you what it fixed.
- **Edit by chat & per-layer tweaks:** ask for track-wide changes in the sidebar or click **✦** on any individual layer to rewrite just that part. Full **Version History**, **Undo**, **Redo**, and **Fork** let you experiment fearlessly.
- **Hands-on studio controls:** edit any layer's syntax-highlighted code live while it plays, with Mute, Solo, Level, **FX macros** (Filter, Space, Pan), **Tap Tempo**, **Live Key Transpose**, **Live Audio Visualizer** (spectrum/waveform), a **Visual Song Arranger** (Intro / Main / Breakdown / Drop), and **Reusable Layer Snippets**.
- **Sound Browser, Custom Vault & Web Sound Discovery:** audition built-in synths, drum banks, VCSL samples, and General MIDI soundfonts (`gm_*`), upload your own `.wav`/`.mp3`/`.ogg`/`.flac` samples, load remote GitHub Strudel packs, search open web audio (Strudel packs, Wikimedia Commons, Internet Archive), or tick **Find web sounds** to let the AI discover and download fitting samples automatically.
- **Download:** Strudel code (`.js`), audio (`.wav`), **Stems (`.zip`)** with one WAV per layer, a strudel.cc link, or a project file (`.json`) that re-imports with all its layers.
- **Merge two tracks:** click either track's wheel icon to preview it, then combine via *AI blend*, *Layer mixer*, *Sequence*, or *Style transfer*.
- **Library, Dark Mode & AI Water Tracker:** tracks and snippets are saved in IndexedDB with clickable `#tag` filters, light/dark theme toggle, and a playful header **AI Water Tracker** estimating cooling water from real token usage.
- **Keyboard:** Space plays and stops, 1–9 mutes a layer, Shift + 1–9 solos it, Ctrl + Enter composes.

## Choosing an AI agent

Use the **Claude Code / Antigravity** switcher at the top right to pick which agent composes, edits and merges tracks:

- **Claude Code (your Claude plan).** If [Claude Code](https://claude.com/product/claude-code) is installed and signed in, clicking **Claude Code** switches to it immediately so requests count toward your Pro, Max or Team usage limits. If Claude Code isn't signed in, it starts Claude's own browser sign-in. Requests run as `claude -p` with no tools, no MCP servers and no settings files, in a temporary folder.
- **Antigravity (`agy`).** If the Antigravity CLI is installed and authenticated, clicking **Antigravity** switches to it immediately. Open the chevron (`▾`) next to the switcher to pick any model from `agy models` (default `gemini-4-neon-high`, override with `STUDIO_AGY_MODEL`).
- **Claude API.** Run `ant auth login` (or set `ANTHROPIC_API_KEY`) before `npm run dev`, then pick “Use the Claude API” in the agent settings menu (`▾`). Usage is billed to that Claude Console organization.

Model choices: `STUDIO_MODEL` (Claude API, default `claude-opus-5-5`), `STUDIO_CC_MODEL` (Claude Code, default `opus`), and `STUDIO_AGY_MODEL` (Antigravity, default `gemini-4-neon-high`).

## Run it

Needs Node 20+.

```sh
npm install
npm run dev           # http://localhost:5173, then click "Sign in with Claude"
```

Playback, editing, downloads, the layer mixer and sequencing all work without credentials; only composing, chat edits, AI fixes, AI blend and style transfer need them.

Single-port production mode: `npm run build && npm start` (serves on http://127.0.0.1:8787).

Optional environment variables: `STUDIO_MODEL` (default `claude-opus-5-5`), `PORT` (default 8787), `HOST` (default 127.0.0.1).

## How it works

```
browser (Vite + React)                     server (Hono, Node)
  Strudel engine (@strudel/web)              /api/generate  /api/edit
  validate.ts: dry-run each layer   ⇄ SSE ⇄   /api/repair    /api/merge
  compile.ts: layers → stack()/arrange()     Claude API, structured output (zod schemas)
  IndexedDB library (Dexie)                  holds the credentials; browser never sees them
```

- A track is a list of **layers**, each one Strudel expression. `compile()` joins them with `stack(...)` (or `arrange(...)` for sequences) and sets the tempo with `setcps(bpm/60/4)`, so one cycle is one bar.
- Claude returns JSON matching the schemas in `shared/track.ts`, never free text. The Strudel guide in `server/prompts/system.md` is sent as a cached system prompt.
- The server only accepts requests from localhost pages and binds to 127.0.0.1 by default.

## Tests

```sh
npm test              # unit tests; compiled code is evaluated with the real Strudel core
npm run dev           # then, in another terminal:
npm run e2e           # 54 browser checks in headless Chromium (playback, validation, exports, merges, studio features)
```

`npm run e2e` uses `/usr/bin/chromium`; set `CHROME=/path/to/chrome` to use another browser. It makes no AI calls.

## Notes

- Sounds: Strudel's synths, General MIDI (`gm_*`) soundfonts, the sample banks strudel.cc loads (dirt-samples, Tidal drum machines, piano, VCSL), plus user-uploaded and web-discovered custom samples stored in `samples/`.
- Works around two Strudel 1.4 audio-context bugs (see `src/strudel/engine.ts`) so playback survives WAV exports.

## License

AGPL-3.0, the same as Strudel, which this app bundles. If you host a modified version, you must offer its source to its users.
