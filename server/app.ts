import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";

import { checkDependencies, dependencyNotice, readCachedDependencyCheck } from "../src/dependency-versions.mjs";
import { assertSafeRunAssetPath, isPathInside, resolveRunAssetPath } from "../src/lib/asset-paths.ts";
import { backendIdentity, isBackendKey } from "../src/lib/backend-labels.ts";
import { captureMissingRunMedia, captureSingleRunMedia, DEFAULT_VIDEO_DURATION_MS } from "../src/lib/capture-media.ts";
import { exportComparisonVideo } from "../src/lib/comparison-video.ts";
import { slugModelId } from "../src/lib/paths.ts";
import { deleteRunDirectory, listRunMetadata } from "../src/lib/runs.ts";
import { getSystemStats } from "../src/lib/system-stats.ts";
import type { RunMetadata } from "../src/lib/types.ts";
import { discoverModels } from "../src/providers.mjs";
import { assertWriteConfinementAvailable } from "../src/write-confinement.mjs";
import { listVisualBenchmarks, saveVisualBenchmark } from "./benchmarks-store.ts";
import { LiveRunManager, readLatestLiveTrace, type StartRunRequest } from "./pi-rpc-runner.ts";
import { getPublishStatus, runPublish, type ObjectUploader } from "./r2-publish.ts";

const execFileAsync = promisify(execFile);

export interface ServerDeps {
  rootDir?: string;
  runsRoot?: string;
  benchmarkDirectory?: string;
  uiDistDir?: string;
  buildId?: string;
  env?: NodeJS.ProcessEnv;
  discoverModelsFn?: typeof discoverModels;
  liveManager?: LiveRunManager;
  r2Uploader?: ObjectUploader;
  openPath?: (target: string) => Promise<void>;
  captureVideoDurationMs?: number;
}

interface DiscoveredProviderCache {
  at: number;
  modelRuntime: StartRunRequest["modelRuntime"];
  providers: Array<{
    provider: string;
    backend: { location?: string; status?: string; endpoint?: string };
    models: Array<StartRunRequest["model"]>;
  }>;
  diagnostics: string[];
}

const StartRunSchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
  benchmarkIds: z.array(z.string().min(1)).min(1),
});

const ContinueRunSchema = z.object({
  runDirectory: z.string().min(1),
  provider: z.string().min(1),
  modelId: z.string().min(1),
});

const MessageSchema = z.object({
  message: z.string().min(1),
});

const BenchmarkSaveSchema = z.object({
  id: z.string().min(2),
  title: z.string().min(1),
  description: z.string().min(1),
  prompt: z.string().min(1),
});

const PatchRunSchema = z.object({
  runDirectory: z.string().min(1),
  backend: z.string().optional(),
  modelId: z.string().optional(),
});

const DeleteRunSchema = z.object({
  runDirectory: z.string().min(1),
});

const CaptureSchema = z.object({
  runDirectory: z.string().optional(),
  force: z.boolean().optional(),
});

const CompareExportSchema = z.object({
  runDirectories: z.array(z.string().min(1)).min(2).max(6),
});

const RevealSchema = z.object({
  path: z.string().min(1),
});

export function createApp(deps: ServerDeps = {}) {
  const rootDir = resolve(deps.rootDir ?? process.cwd());
  const runsRoot = resolve(deps.runsRoot ?? join(rootDir, "runs"));
  const benchmarkDirectory = resolve(deps.benchmarkDirectory ?? join(rootDir, "benchmarks"));
  const uiDistDir = resolve(deps.uiDistDir ?? join(rootDir, "ui", "dist"));
  const env = deps.env ?? process.env;
  const buildId = deps.buildId ?? String(Date.now());
  const discoverModelsFn = deps.discoverModelsFn ?? discoverModels;
  const captureVideoDurationMs = deps.captureVideoDurationMs ?? DEFAULT_VIDEO_DURATION_MS;
  const openPath = deps.openPath ?? (async (target: string) => { await execFileAsync("open", [target]); });

  const sseClients = new Set<(event: string, data: unknown) => void>();
  const broadcast = (event: string, data: unknown) => {
    for (const send of sseClients) send(event, data);
  };

  let runsCache: { at: number; runs: RunMetadata[] } | null = null;
  const invalidateRuns = () => {
    runsCache = null;
    broadcast("runs:changed", { at: Date.now() });
  };

  const liveManager =
    deps.liveManager ??
    new LiveRunManager({
      rootDir,
      runsRoot,
      captureVideoDurationMs,
      env,
      onRunsChanged: invalidateRuns,
    });

  liveManager.on("state", (snapshot) => broadcast("live:state", snapshot));
  liveManager.on("preview", (payload) => broadcast("live:preview", payload));

  let providerCache: DiscoveredProviderCache | null = null;
  async function getProviders(refresh = false): Promise<DiscoveredProviderCache> {
    if (!refresh && providerCache && Date.now() - providerCache.at < 30_000) {
      return providerCache;
    }
    const discovered = await discoverModelsFn(rootDir);
    providerCache = {
      at: Date.now(),
      modelRuntime: discovered.modelRuntime as unknown as StartRunRequest["modelRuntime"],
      providers: discovered.providers as DiscoveredProviderCache["providers"],
      diagnostics: discovered.diagnostics ?? [],
    };
    return providerCache;
  }

  async function getRuns(): Promise<RunMetadata[]> {
    if (runsCache && Date.now() - runsCache.at < 5_000) return runsCache.runs;
    const all = await listRunMetadata(runsRoot);
    const visual = all.filter((r) => (r.kind ?? "visual") === "visual");
    runsCache = { at: Date.now(), runs: visual };
    return visual;
  }

  const app = new Hono();

  // Origin / CSRF guard on mutating API routes
  app.use("/api/*", async (c, next) => {
    if (c.req.method === "POST" || c.req.method === "PUT" || c.req.method === "PATCH" || c.req.method === "DELETE") {
      const fetchSite = c.req.header("sec-fetch-site")?.toLowerCase();
      if (fetchSite && !["same-origin", "same-site", "none"].includes(fetchSite)) {
        return c.json({ error: "Write requests must come from the local app origin." }, 403);
      }
      const origin = c.req.header("origin");
      if (origin) {
        try {
          const reqOrigin = new URL(c.req.url).origin;
          const provided = new URL(origin).origin;
          if (provided !== reqOrigin) {
            return c.json({ error: "Write requests must come from the local app origin." }, 403);
          }
        } catch {
          return c.json({ error: "Invalid Origin header." }, 403);
        }
      }
    }
    await next();
  });

  app.get("/api/health", (c) => c.json({ ok: true, buildId }));

  app.get("/api/events", (c) => {
    return streamSSE(c, async (stream) => {
      let open = true;
      const send = (event: string, data: unknown) => {
        if (!open) return;
        void stream.writeSSE({ event, data: JSON.stringify(data) }).catch(() => {
          open = false;
        });
      };
      sseClients.add(send);
      await stream.writeSSE({ event: "build", data: buildId });

      stream.onAbort(() => {
        open = false;
        sseClients.delete(send);
      });

      while (open) {
        await stream.sleep(15_000);
        if (open) {
          await stream.writeSSE({ event: "ping", data: String(Date.now()) }).catch(() => {
            open = false;
          });
        }
      }
      sseClients.delete(send);
    });
  });

  app.get("/api/benchmarks", async (c) => {
    const benchmarks = await listVisualBenchmarks(benchmarkDirectory);
    return c.json({ benchmarks });
  });

  app.post("/api/benchmarks", async (c) => {
    const parsed = BenchmarkSaveSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid benchmark" }, 400);
    const saved = await saveVisualBenchmark(benchmarkDirectory, parsed.data);
    broadcast("runs:changed", { at: Date.now() });
    return c.json({ benchmark: saved });
  });

  app.put("/api/benchmarks/:id", async (c) => {
    const raw = await readBody(c);
    const parsed = BenchmarkSaveSchema.safeParse({ ...(raw as object), id: c.req.param("id") });
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid benchmark" }, 400);
    const saved = await saveVisualBenchmark(benchmarkDirectory, parsed.data);
    broadcast("runs:changed", { at: Date.now() });
    return c.json({ benchmark: saved });
  });

  app.get("/api/runs", async (c) => {
    const [runs, publish] = await Promise.all([
      getRuns(),
      getPublishStatus({ rootDir, benchmarkDirectory, runsRoot, env }).catch(() => null),
    ]);
    const publishedSet = new Set<string>();
    // Mark published runs from hash state or legacy export manifest
    try {
      const stateRaw = await readFile(join(rootDir, ".bench-runtime", "r2-published.json"), "utf8");
      const parsed = JSON.parse(stateRaw) as { runKeys?: string[] };
      for (const k of parsed.runKeys ?? []) publishedSet.add(k);
    } catch {
      try {
        const legacy = JSON.parse(await readFile(join(rootDir, "public", "export", "manifest.json"), "utf8")) as {
          runs?: Array<{ benchmark?: { id?: string }; runId?: string }>;
        };
        for (const r of legacy.runs ?? []) publishedSet.add(`${r.benchmark?.id}::${r.runId}`);
      } catch {
        // no export yet
      }
    }

    const enriched = runs.map((run) => {
      const relDir = relative(runsRoot, resolve(run.runDirectory)).split(sep).join("/");
      const published = publishedSet.has(`${run.benchmark.id}::${run.runId}`);
      return {
        ...run,
        relDir,
        published,
        urls: {
          preview: run.assets.preview ? `/media/${encodePathSegments(relDir)}/${encodeURIComponent(run.assets.preview)}` : null,
          video: run.assets.videoMp4
            ? `/media/${encodePathSegments(relDir)}/${encodeURIComponent(run.assets.videoMp4)}`
            : run.assets.video
              ? `/media/${encodePathSegments(relDir)}/${encodeURIComponent(run.assets.video)}`
              : null,
          html: run.assets.html ? `/preview-html/${encodePathSegments(relDir)}/${encodeURIComponent(run.assets.html)}` : null,
        },
      };
    });

    return c.json({
      runs: enriched,
      unpublishedCount: publish?.unpublishedRuns ?? 0,
      captureSettings: { videoDurationMs: captureVideoDurationMs },
    });
  });

  app.patch("/api/runs", async (c) => {
    const parsed = PatchRunSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid patch" }, 400);
    const runDir = resolve(parsed.data.runDirectory);
    if (!isPathInside(runDir, runsRoot)) return c.json({ error: "Run directory outside runs root." }, 400);
    const metaPath = join(runDir, "metadata.json");
    const current = JSON.parse(await readFile(metaPath, "utf8")) as RunMetadata;
    const modelId = parsed.data.modelId?.trim() || current.model.id;
    const backend = parsed.data.backend?.trim();
    const runnerPatch: Record<string, unknown> = {};
    if (backend) {
      const key = backend === "llama.cpp" ? "llama-cpp" : backend.toLowerCase();
      if (isBackendKey(key)) {
        const id = backendIdentity(key);
        runnerPatch.modelSource = id.modelSource;
        runnerPatch.backendLabel = id.label;
      } else {
        runnerPatch.modelSource = "cloud";
        runnerPatch.backendLabel = backend;
      }
    }
    const next: RunMetadata = {
      ...current,
      model: { ...current.model, id: modelId, slug: current.model.slug || slugModelId(modelId) },
      updatedAt: new Date().toISOString(),
      runner: { ...(current.runner ?? { mode: "external" }), ...runnerPatch, model: modelId },
    };
    await writeFile(metaPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    invalidateRuns();
    return c.json({ run: next });
  });

  app.delete("/api/runs", async (c) => {
    const parsed = DeleteRunSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid delete" }, 400);
    await deleteRunDirectory({ runsRoot, runDirectory: parsed.data.runDirectory });
    invalidateRuns();
    return c.json({ deleted: true, runDirectory: parsed.data.runDirectory });
  });

  app.post("/api/runs/capture", async (c) => {
    const parsed = CaptureSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid capture request" }, 400);
    const result = parsed.data.runDirectory
      ? await captureSingleRunMedia({
          runsRoot,
          runDirectory: parsed.data.runDirectory,
          force: parsed.data.force ?? false,
          videoDurationMs: captureVideoDurationMs,
        })
      : await captureMissingRunMedia({ runsRoot, videoDurationMs: captureVideoDurationMs });
    invalidateRuns();
    return c.json(result);
  });

  app.get("/api/providers", async (c) => {
    const refresh = c.req.query("refresh") === "1";
    try {
      const data = await getProviders(refresh);
      return c.json({
        providers: data.providers.map((p) => ({
          provider: p.provider,
          backend: p.backend,
          models: p.models.map((m) => ({
            id: m.id,
            name: m.name ?? m.id,
            provider: m.provider,
            contextWindow: m.contextWindow ?? null,
            input: m.input ?? [],
            reasoning: Boolean(m.reasoning),
            localDiscovery: Boolean(m.localDiscovery),
            localModelPolicy: m.localModelPolicy ?? null,
            unavailableReason: (m as { unavailableReason?: string }).unavailableReason ?? null,
            backend: m.backend ?? p.backend,
          })),
        })),
        diagnostics: data.diagnostics,
      });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error), providers: [], diagnostics: [] }, 502);
    }
  });

  app.get("/api/live", async (c) => {
    const current = liveManager.getSnapshot();
    if (current.status === "idle" && current.steps.length === 0) {
      const latest = await readLatestLiveTrace(rootDir);
      if (latest) return c.json({ live: latest });
    }
    return c.json({ live: current });
  });

  app.post("/api/live/start", async (c) => {
    const parsed = StartRunSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid run request" }, 400);

    const [catalog, benchmarks] = await Promise.all([
      getProviders(false),
      listVisualBenchmarks(benchmarkDirectory),
    ]);
    const providerEntry = catalog.providers.find((p) => p.provider === parsed.data.provider);
    if (!providerEntry) return c.json({ error: `Provider "${parsed.data.provider}" not found.` }, 404);
    const model = providerEntry.models.find((m) => m.id === parsed.data.modelId);
    if (!model) return c.json({ error: `Model "${parsed.data.modelId}" not found under ${parsed.data.provider}.` }, 404);
    if ((model as { unavailableReason?: string }).unavailableReason) {
      return c.json({ error: (model as { unavailableReason?: string }).unavailableReason }, 400);
    }

    const chosen = parsed.data.benchmarkIds.map((id) => {
      const found = benchmarks.find((b) => b.id === id);
      if (!found) throw new Error(`Benchmark "${id}" not found.`);
      return found;
    });

    const snapshot = await liveManager.startRuns({
      provider: providerEntry.provider,
      model,
      modelRuntime: catalog.modelRuntime,
      benchmarks: chosen,
    });
    return c.json({ live: snapshot });
  });

  app.post("/api/live/continue", async (c) => {
    const parsed = ContinueRunSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid continue request" }, 400);
    if (!isPathInside(resolve(parsed.data.runDirectory), runsRoot)) {
      return c.json({ error: "Run directory outside runs root." }, 400);
    }
    const catalog = await getProviders(false);
    const providerEntry = catalog.providers.find((p) => p.provider === parsed.data.provider);
    if (!providerEntry) return c.json({ error: `Provider "${parsed.data.provider}" not found.` }, 404);
    const model = providerEntry.models.find((m) => m.id === parsed.data.modelId);
    if (!model) return c.json({ error: `Model "${parsed.data.modelId}" not found.` }, 404);

    const snapshot = await liveManager.continueRun({
      runDirectory: parsed.data.runDirectory,
      model,
      modelRuntime: catalog.modelRuntime,
    });
    return c.json({ live: snapshot });
  });

  app.post("/api/live/message", async (c) => {
    const parsed = MessageSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid message" }, 400);
    const snapshot = await liveManager.sendMessage(parsed.data.message);
    return c.json({ live: snapshot });
  });

  app.post("/api/live/stop", async (c) => {
    const snapshot = await liveManager.stopRun();
    return c.json({ live: snapshot });
  });

  app.post("/api/live/close", async (c) => {
    const snapshot = await liveManager.closeSession();
    return c.json({ live: snapshot });
  });

  // Serve raster images extracted from Pi tool results (e.g. `read preview.png`)
  app.get("/api/live/image/:file", async (c) => {
    const file = c.req.param("file");
    if (!/^[a-zA-Z0-9._-]+$/.test(file) || file.includes("..")) {
      return c.text("Invalid image name", 400);
    }
    const ext = extname(file).toLowerCase();
    if (![".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) {
      return c.text("Unsupported image type", 400);
    }
    const dir = resolve(rootDir, ".bench-runtime", "live-images");
    const filePath = resolve(dir, file);
    if (!isPathInside(filePath, dir)) return c.text("Forbidden", 403);
    try {
      const data = await readFile(filePath);
      return new Response(data, {
        status: 200,
        headers: {
          "content-type": contentTypeFor(ext),
          "cache-control": "public, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    } catch {
      return c.text("Not found", 404);
    }
  });

  app.post("/api/compare/export", async (c) => {
    const parsed = CompareExportSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid comparison request" }, 400);
    const result = await exportComparisonVideo({
      runsRoot,
      runDirectories: parsed.data.runDirectories,
      outputRoot: join(rootDir, "comparison-exports"),
    });
    return c.json(result);
  });

  app.get("/api/publish/status", async (c) => {
    const status = await getPublishStatus({ rootDir, benchmarkDirectory, runsRoot, env });
    return c.json({ publish: status });
  });

  app.post("/api/publish", async (c) => {
    const result = await runPublish({
      rootDir,
      benchmarkDirectory,
      runsRoot,
      env,
      uploader: deps.r2Uploader,
    });
    broadcast("publish:changed", result);
    broadcast("runs:changed", { at: Date.now() });
    return c.json({ result });
  });

  app.get("/api/system", async (c) => {
    const [confinement, depRows, notice] = await Promise.all([
      assertWriteConfinementAvailable({ repositoryRoot: rootDir, env })
        .then((r: { platform: string; runtime: string; executable: string }) => ({ available: true as const, ...r }))
        .catch((e: unknown) => ({ available: false as const, error: e instanceof Error ? e.message : String(e) })),
      readCachedDependencyCheck(rootDir).catch(() => null),
      dependencyNotice(rootDir, { env }).catch(() => null),
    ]);
    const piAgentDir = env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
    return c.json({
      stats: getSystemStats(),
      confinement,
      dependencyNotice: notice,
      dependencies: depRows,
      paths: [
        { id: "runs", label: "Runs history", path: runsRoot, description: "All local visual runs and captured media" },
        { id: "benchmarks", label: "Benchmark prompts", path: benchmarkDirectory, description: "Visual benchmark Markdown definitions" },
        { id: "exports", label: "Comparison exports", path: join(rootDir, "comparison-exports"), description: "Exported side-by-side MP4 videos" },
        { id: "pi", label: "Pi configuration", path: piAgentDir, description: "Provider credentials, models, and auth" },
      ],
    });
  });

  app.post("/api/system/check-deps", async (c) => {
    const rows = await checkDependencies({ rootDir });
    return c.json({ dependencies: rows });
  });

  app.post("/api/reveal", async (c) => {
    const parsed = RevealSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: "Path is required." }, 400);
    const target = resolve(parsed.data.path);
    const piAgentDir = resolve(env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"));
    const allowedRoots = [
      runsRoot,
      benchmarkDirectory,
      resolve(rootDir, "comparison-exports"),
      piAgentDir,
    ];
    const allowed = allowedRoots.some((base) => target === base || isPathInside(target, base));
    if (!allowed) return c.json({ error: "Path is outside allowlisted Visual Bench folders." }, 403);
    await openPath(target);
    return c.json({ opened: true, path: target });
  });

  // Stream local run media (PNG, MP4, WebM) with HTTP Range support
  app.get("/media/*", async (c) => {
    const rawRest = c.req.path.replace(/^\/media\//, "");
    const segments = rawRest.split("/").map((s) => decodeURIComponent(s));
    if (segments.length < 4) return c.text("Not found", 404);
    const assetName = assertSafeRunAssetPath(segments.at(-1)!);
    const runDir = resolve(runsRoot, ...segments.slice(0, -1));
    if (!isPathInside(runDir, runsRoot)) return c.text("Forbidden", 403);
    const filePath = resolveRunAssetPath(runDir, assetName);
    const ext = extname(filePath).toLowerCase();
    if (![".png", ".jpg", ".jpeg", ".webp", ".mp4", ".webm"].includes(ext)) {
      return c.text("Unsupported media type", 400);
    }
    return serveFileWithRange(c, filePath, contentTypeFor(ext));
  });

  // Serve generated index.html strictly sandboxed so it can never access workbench origin
  app.get("/preview-html/*", async (c) => {
    const rawRest = c.req.path.replace(/^\/preview-html\//, "");
    const segments = rawRest.split("/").map((s) => decodeURIComponent(s));
    if (segments.length < 4) return c.text("Not found", 404);
    const assetName = assertSafeRunAssetPath(segments.at(-1)!);
    if (extname(assetName).toLowerCase() !== ".html") return c.text("Only HTML previews allowed", 400);
    const runDir = resolve(runsRoot, ...segments.slice(0, -1));
    if (!isPathInside(runDir, runsRoot)) return c.text("Forbidden", 403);
    const filePath = resolveRunAssetPath(runDir, assetName);
    try {
      const html = await readFile(filePath, "utf8");
      return new Response(html, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "sandbox allow-scripts",
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
        },
      });
    } catch {
      return c.text("HTML not found", 404);
    }
  });

  // Serve built React SPA from ui/dist
  app.get("*", async (c) => {
    const reqPath = c.req.path === "/" ? "index.html" : c.req.path.replace(/^\/+/, "");
    const candidate = resolve(uiDistDir, reqPath);
    if (isPathInside(candidate, uiDistDir)) {
      try {
        const info = await stat(candidate);
        if (info.isFile()) {
          return serveFileWithRange(c, candidate, contentTypeFor(extname(candidate).toLowerCase()));
        }
      } catch {
        // fall through to SPA index.html
      }
    }
    try {
      const indexHtml = await readFile(join(uiDistDir, "index.html"), "utf8");
      return c.html(indexHtml);
    } catch {
      return c.text("UI build not found. Run `npm run build` or `npm run dev:ui`.", 503);
    }
  });

  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  });

  return { app, liveManager };
}

async function readBody(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  return JSON.parse(text);
}

function encodePathSegments(rel: string): string {
  return rel.split("/").map((s) => encodeURIComponent(s)).join("/");
}

async function serveFileWithRange(c: Context, filePath: string, contentType: string): Promise<Response> {
  let info;
  try {
    info = await stat(filePath);
    if (!info.isFile()) return c.text("Not found", 404);
  } catch {
    return c.text("Not found", 404);
  }

  const total = info.size;
  const rangeHeader = c.req.header("range");
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      if (start >= 0 && start <= end && end < total) {
        const stream = Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream;
        return new Response(stream, {
          status: 206,
          headers: {
            "content-type": contentType,
            "content-length": String(end - start + 1),
            "content-range": `bytes ${start}-${end}/${total}`,
            "accept-ranges": "bytes",
          },
        });
      }
    }
  }

  const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream;
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": contentType,
      "content-length": String(total),
      "accept-ranges": "bytes",
    },
  });
}

function contentTypeFor(ext: string): string {
  switch (ext) {
    case ".html": return "text/html; charset=utf-8";
    case ".js": case ".mjs": return "text/javascript; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".json": return "application/json; charset=utf-8";
    case ".svg": return "image/svg+xml";
    case ".png": return "image/png";
    case ".jpg": case ".jpeg": return "image/jpeg";
    case ".webp": return "image/webp";
    case ".gif": return "image/gif";
    case ".mp4": return "video/mp4";
    case ".webm": return "video/webm";
    case ".woff2": return "font/woff2";
    case ".woff": return "font/woff";
    case ".webmanifest": return "application/manifest+json";
    default: return "application/octet-stream";
  }
}
