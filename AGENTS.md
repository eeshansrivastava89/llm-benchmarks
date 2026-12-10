# AGENTS.md

Project-specific instructions for coding agents working on Visual Bench.

## Product boundary

Visual Bench is a local-first web application for running, streaming, inspecting, comparing, and publishing visual HTML/Canvas benchmarks. Pi (`@earendil-works/pi-coding-agent`) is the source of truth for provider connections, model settings, cloud catalogs, and authentication. Local servers (Ollama, oMLX) are the source of truth for installed models and default generation settings. Visual Bench discovers their live inventory/metadata and runs headless Pi RPC (`--mode rpc`) inside OS-enforced write confinement (`sandbox-exec` on macOS, `bwrap` on Linux) with private per-run Pi configuration — never a global catalog sync and never fabricating token limits, sampling values, or capabilities.

Inspect AI, Python/`uv`, Data Science benchmarks, Astro, and the old CLI/TUI are retired. Do not reintroduce them.

## Design system

The UI strictly follows `~/dev/personal-app`'s design system (`ui/src/tokens.css`, `ui/src/styles.css`, `Geist Variable` / `Geist Mono Variable`, `ui/src/components/shell.tsx`, left rail on desktop + bottom `TabBar` on phone, light + dark OKLCH tokens, single blue accent, status colors strictly for status, centered modals on desktop / bottom sheets on phone).

## Data and archive safety

Historical `runs/` (212+ visual runs) and `comparison-exports/` are ignored local data and must always be preserved. `public/export/` is the legacy tracked gallery snapshot; new publishing uses incremental Cloudflare R2 media sync + runtime `manifest.json`. Never copy or commit `.env`, provider credentials, caches, or build output.

## Repository layout

- `server/` — Node 22+ Hono HTTP/SSE server, confined Pi RPC runner (`pi-rpc-runner.ts`), incremental R2 publisher (`r2-publish.ts`), and benchmark prompt store
- `ui/` — React 19 + TypeScript + Vite + Tailwind v4 + TanStack Router/Query web app (builds to `ui/dist` locally and `dist-static` for the read-only public gallery)
- `src/` — shared Pi provider discovery, local model policy/lifecycle, write confinement, dependency freshness, and visual capture/export modules (`src/lib/`)
- `benchmarks/*.md` — visual benchmark Markdown prompt definitions
- `deploy/` — macOS `launchd` LaunchAgent plist + installer (`deploy/install.sh`)
- `scripts/` — static gallery build & privacy audit
- `test/` & `tests/` — Node and Vitest suites
- `runs/` — ignored local visual benchmark runs

## Validation

```bash
npm run check       # tsc --noEmit
npm test            # Node server/Pi tests + Vitest unit/API tests
npm run build       # Vite production UI build (ui/dist)
npm run build:static # Read-only public gallery build + privacy audit (dist-static)
```

For live end-to-end verification, use a cloud model (e.g., `ollama-cloud/deepseek-v4.1-flash:1017` via Pi) — never load or test against local Ollama/oMLX models during automated runs.
