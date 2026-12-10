# Visual Bench

[Live gallery](https://localai.eeshans.com/) · [Source](https://github.com/eeshansrivastava89/llm-benchmarks)

A local-first web app for running visual HTML/Canvas benchmarks across cloud and local LLMs, watching Pi build and self-verify the scene live, sending follow-up refinements, comparing results side by side, and publishing to the public gallery.

## Quick start

```bash
npm ci
npm run build
npm start
```

Open **http://127.0.0.1:4321**.

For UI development with HMR (proxies `/api`, `/media`, `/preview-html` to `:4321`):

```bash
npm run dev      # Hono API server on 127.0.0.1:4321
npm run dev:ui   # Vite dev server on 127.0.0.1:4322
```

### Always-on macOS setup (zero CLI daily use)

```bash
sh deploy/install.sh          # builds UI, loads LaunchAgent (127.0.0.1:4321) + optional Tailscale Serve
sh deploy/install.sh status   # check server health & tailnet status
sh deploy/install.sh remove   # unload agent
```

## How runs work

1. Click **New run** (or press `n`) to pick any authenticated Pi provider or live local server (`Ollama`, `oMLX`), choose a model, and select one or more visual benchmarks.
2. The server spawns **Pi in headless RPC mode (`--mode rpc`)** inside OS-enforced write confinement (`sandbox-exec` on macOS, `bwrap` on Linux) with private per-run config. Local models preserve server-managed generation settings and auto-unload afterward if the run loaded them.
3. Watch **Thinking** blocks, **Tool calls**, token usage, and a live sandboxed **16:9 HTML preview** (`<iframe sandbox="allow-scripts">`, opaque origin) stream in real time.
4. Send mid-run steering or post-settle follow-ups directly from the browser. On every settled turn, Playwright automatically captures `preview.png`, verifies zero page errors, measures live FPS, and refreshes the **Gallery**.

## Publishing (`localai.eeshans.com`)

Click **Export** in **Settings › Publishing**, then commit and push `public/export/` to `main`:

- Converts snapshots to compact 960px `preview.webp` thumbnails (~27 KB each) and injects a strict offline `Content-Security-Policy` into every exported `index.html`.
- Runs the privacy audit locally (strips prepared prompts, raw responses, session logs, local paths, loopback URLs, and credentials).
- GitHub Actions builds `dist-static` and deploys directly to GitHub Pages at `https://localai.eeshans.com/` with zero external media hosting or video files.

## Validation

```bash
npm run check
npm test
npm run build
npm run build:static
```
