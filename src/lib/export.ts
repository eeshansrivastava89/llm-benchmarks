import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, posix, resolve } from "node:path";
import { promisify } from "node:util";
import { assertSafePathSegment, assertSafeRunAssetPath, isPathInside, resolveRunAssetPath } from "./asset-paths.ts";
import { isMissingPathError } from "./error-utils.ts";
import { loadBenchmarks } from "./benchmarks.ts";
import { listRunMetadata } from "./runs.ts";
import { getSystemStats, type SystemStats } from "./system-stats.ts";
import type { BenchmarkRecord, RunCaptureAsset, RunCaptureMetadata, RunMetadata, RunRunnerMetadata } from "./types.ts";

const execFileAsync = promisify(execFile);

export const EXPORT_HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';";
export const EXPORT_HTML_CSP_TAG = `<meta http-equiv="Content-Security-Policy" content="${EXPORT_HTML_CSP}">`;

// The generated app embeds the local observations and design references.
export function isPublicBenchmark(benchmark: BenchmarkRecord): boolean {
  return (benchmark.kind ?? "visual") === "visual" && benchmark.id !== "ridgecrest";
}

export function isPublicRun(run: RunMetadata): boolean {
  return (run.kind ?? "visual") === "visual" && !run.experiment && isPublicBenchmark(run.benchmark);
}

export interface StaticExportManifest {
  version: 1;
  generatedAt: string;
  benchmarks: BenchmarkRecord[];
  runs: RunMetadata[];
  machineProfile: SystemStats;
}

export interface GenerateStaticExportOptions {
  benchmarkDirectory?: string;
  runsRoot?: string;
  publicExportDirectory?: string;
  generatedAt?: Date;
}

const DEFAULT_BENCHMARK_DIRECTORY = join(process.cwd(), "benchmarks");
const DEFAULT_RUNS_ROOT = join(process.cwd(), "runs");
const DEFAULT_PUBLIC_EXPORT_DIRECTORY = join(process.cwd(), "public", "export");
const EXPORTED_RUNS_DIRECTORY = "runs";
const WEBP_EXPORT_WIDTH = 960;
const WEBP_EXPORT_QUALITY = 82;

export function hardenExportedHtml(html: string): string {
  if (html.includes(EXPORT_HTML_CSP_TAG)) return html;
  const headMatch = /<head\b[^>]*>/iu.exec(html);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}\n${EXPORT_HTML_CSP_TAG}${html.slice(insertAt)}`;
  }
  const htmlMatch = /<html\b[^>]*>/iu.exec(html);
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${html.slice(0, insertAt)}\n<head>${EXPORT_HTML_CSP_TAG}</head>${html.slice(insertAt)}`;
  }
  const doctypeMatch = /<!doctype\b[^>]*>/iu.exec(html);
  if (doctypeMatch) {
    const insertAt = doctypeMatch.index + doctypeMatch[0].length;
    return `${html.slice(0, insertAt)}\n${EXPORT_HTML_CSP_TAG}${html.slice(insertAt)}`;
  }
  return `${EXPORT_HTML_CSP_TAG}\n${html}`;
}

export async function generateStaticExport(
  options: GenerateStaticExportOptions = {}
): Promise<StaticExportManifest> {
  const benchmarkDirectory = options.benchmarkDirectory ?? DEFAULT_BENCHMARK_DIRECTORY;
  const runsRoot = options.runsRoot ?? DEFAULT_RUNS_ROOT;
  const publicExportDirectory = options.publicExportDirectory ?? DEFAULT_PUBLIC_EXPORT_DIRECTORY;

  await rm(publicExportDirectory, { recursive: true, force: true });
  await mkdir(publicExportDirectory, { recursive: true });

  const [benchmarks, runs] = await Promise.all([
    loadBenchmarks(benchmarkDirectory),
    listRunMetadata(runsRoot)
  ]);
  const staticBenchmarks = benchmarks
    .filter(isPublicBenchmark)
    .map(toStaticBenchmark);
  const benchmarksById = new Map(staticBenchmarks.map((benchmark) => [benchmark.id, benchmark]));

  const visualRuns = runs.filter(isPublicRun);
  const exportedRuns = await mapWithConcurrency(visualRuns, 8, (run) =>
    exportRunAssets(run, publicExportDirectory, benchmarksById.get(run.benchmark.id))
  );

  const manifest: StaticExportManifest = {
    version: 1,
    generatedAt: (options.generatedAt ?? new Date()).toISOString(),
    benchmarks: staticBenchmarks,
    runs: exportedRuns,
    machineProfile: getSystemStats(options.generatedAt ?? new Date())
  };

  await writePrettyJson(join(publicExportDirectory, "manifest.json"), manifest);
  return manifest;
}

async function exportRunAssets(
  run: RunMetadata,
  publicExportDirectory: string,
  canonicalBenchmark?: BenchmarkRecord
): Promise<RunMetadata> {
  const benchmarkId = assertSafePathSegment(run.benchmark.id, "Export path segment");
  const modelSlug = assertSafePathSegment(run.model.slug, "Export path segment");
  const runId = assertSafePathSegment(run.runId, "Export path segment");
  const exportRunDirectory = posix.join(
    "export",
    EXPORTED_RUNS_DIRECTORY,
    benchmarkId,
    modelSlug,
    runId
  );
  const outputDirectory = join(
    publicExportDirectory,
    EXPORTED_RUNS_DIRECTORY,
    benchmarkId,
    modelSlug,
    runId
  );
  assertPathInsideExportRoot(outputDirectory, publicExportDirectory);
  await mkdir(outputDirectory, { recursive: true });

  const metadataAsset = safeAsset(run.assets.metadata ?? "metadata.json");
  const previewSourceAsset = run.assets.preview ? safeAsset(run.assets.preview) : undefined;
  const htmlSourceAsset = run.assets.html ? safeAsset(run.assets.html) : undefined;

  const [exportedPreviewAsset, exportedHtmlAsset] = await Promise.all([
    exportPreviewAsset(run, outputDirectory, previewSourceAsset),
    exportHtmlAsset(run, outputDirectory, htmlSourceAsset)
  ]);

  const assets: RunMetadata["assets"] = {
    metadata: metadataAsset,
    ...(exportedPreviewAsset ? { preview: exportedPreviewAsset } : {}),
    ...(exportedHtmlAsset ? { html: exportedHtmlAsset } : {})
  };

  const exportedRun: RunMetadata = {
    ...(run.schemaVersion ? { schemaVersion: run.schemaVersion } : {}),
    kind: "visual",
    runId: run.runId,
    benchmark: canonicalBenchmark ?? toStaticBenchmark(run.benchmark),
    model: run.model,
    status: run.status,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    ...(run.preparedAt ? { preparedAt: run.preparedAt } : {}),
    ...(run.completedAt ? { completedAt: run.completedAt } : {}),
    ...(run.failedAt ? { failedAt: run.failedAt } : {}),
    ...(run.cancelledAt ? { cancelledAt: run.cancelledAt } : {}),
    ...(run.skippedAt ? { skippedAt: run.skippedAt } : {}),
    runDirectory: exportRunDirectory,
    ...(run.settings ? { settings: run.settings } : {}),
    assets,
    ...(run.runner ? { runner: toPublicRunner(run.runner) } : {}),
    ...(run.capture ? { capture: toPublicCapture(run.capture) } : {})
  };

  await writePrettyJson(join(outputDirectory, metadataAsset), exportedRun);
  return exportedRun;
}

async function exportPreviewAsset(
  run: RunMetadata,
  outputDirectory: string,
  asset?: string
): Promise<string | undefined> {
  if (!asset) return undefined;
  const sourcePath = resolveRunAssetPath(run.runDirectory, asset);

  // Convert raster snapshots to compact 960px WebP thumbnails when cwebp is installed;
  // fall back cleanly to copying the original snapshot if unavailable or non-image.
  if (/\.(?:png|jpe?g)$/iu.test(asset)) {
    const webpAsset = asset.replace(/\.(?:png|jpe?g)$/iu, ".webp");
    const webpPath = resolveRunAssetPath(outputDirectory, webpAsset);
    try {
      await execFileAsync("cwebp", [
        "-quiet",
        "-q",
        String(WEBP_EXPORT_QUALITY),
        "-resize",
        String(WEBP_EXPORT_WIDTH),
        "0",
        sourcePath,
        "-o",
        webpPath
      ]);
      return webpAsset;
    } catch {
      await rm(webpPath, { force: true }).catch(() => {});
    }
  }

  try {
    await copyFile(sourcePath, resolveRunAssetPath(outputDirectory, asset));
    return asset;
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
}

async function exportHtmlAsset(
  run: RunMetadata,
  outputDirectory: string,
  asset?: string
): Promise<string | undefined> {
  if (!asset) return undefined;
  const sourcePath = resolveRunAssetPath(run.runDirectory, asset);
  try {
    const rawHtml = await readFile(sourcePath, "utf8");
    const hardened = hardenExportedHtml(rawHtml);
    await writeFile(resolveRunAssetPath(outputDirectory, asset), hardened, "utf8");
    return asset;
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return results;
}

function safeAsset(asset: string): string {
  return assertSafeRunAssetPath(asset);
}

function assertPathInsideExportRoot(path: string, root: string): void {
  if (!isPathInside(resolve(path), resolve(root))) {
    throw new Error("Export path must stay inside the public export directory.");
  }
}

function toStaticBenchmark(benchmark: BenchmarkRecord): BenchmarkRecord {
  return {
    id: benchmark.id,
    kind: "visual",
    title: benchmark.title,
    description: benchmark.description,
    prompt: benchmark.prompt
  };
}

function toPublicRunner(runner: RunRunnerMetadata): RunRunnerMetadata {
  return {
    mode: runner.mode,
    ...(runner.modelSource ? { modelSource: runner.modelSource } : {}),
    ...(runner.intendedRunner ? { intendedRunner: runner.intendedRunner } : {}),
    ...(runner.actualRunner ? { actualRunner: runner.actualRunner } : {}),
    ...(isPublicSafeLabel(runner.harnessLabel) ? { harnessLabel: runner.harnessLabel } : {}),
    ...(isPublicSafeLabel(runner.harnessVersion) ? { harnessVersion: runner.harnessVersion } : {}),
    ...(runner.backendLabel ? { backendLabel: runner.backendLabel } : {}),
    ...(isPublicSafeLabel(runner.model) ? { model: runner.model } : {}),
    ...(typeof runner.retries === "number" ? { retries: runner.retries } : {}),
    ...(runner.fallbacksUsed ? { fallbacksUsed: runner.fallbacksUsed } : {}),
    ...(runner.tokenMetrics?.reported ? { tokenMetrics: runner.tokenMetrics } : {})
  };
}

function toPublicCapture(capture: RunCaptureMetadata): RunCaptureMetadata {
  return {
    ...(capture.preview ? { preview: toPublicCaptureAsset(capture.preview) } : {}),
    ...(capture.video ? { video: toPublicCaptureAsset(capture.video) } : {})
  };
}

function toPublicCaptureAsset(asset: RunCaptureAsset): RunCaptureAsset {
  return {
    status: asset.status,
    ...(asset.capturedAt ? { capturedAt: asset.capturedAt } : {}),
    ...(asset.reason ? { reason: asset.reason } : {}),
    ...(asset.error?.message ? { error: { message: toPublicErrorMessage(asset.error.message) } } : {}),
    ...(asset.quality
      ? {
          quality: {
            measuredFps: asset.quality.measuredFps,
            minFps: asset.quality.minFps,
            sampleMs: asset.quality.sampleMs,
            frames: asset.quality.frames,
            viewport: asset.quality.viewport
          }
        }
      : {})
  };
}

function isPublicSafeLabel(value: string | undefined): value is string {
  if (!value) return false;
  return !containsLocalPathOrUrl(value);
}

function toPublicErrorMessage(message: string): string {
  if (containsLocalPathOrUrl(message)) {
    return "Capture failed. See local run evidence for details.";
  }
  return message;
}

function containsLocalPathOrUrl(value: string): boolean {
  return (
    /\bfile:\/\//iu.test(value) ||
    /\bhttps?:\/\//iu.test(value) ||
    /(^|\s)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_. -]+)+/u.test(value) ||
    /[A-Za-z]:[\\/]/u.test(value) ||
    /\\\\[A-Za-z0-9_.-]+\\/u.test(value)
  );
}

async function writePrettyJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
