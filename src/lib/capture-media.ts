import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { listRunMetadata } from "./runs.ts";
import type { RunCaptureAsset, RunMetadata, ViewportSettings } from "./types.ts";
import {
  assertFileExists,
  captureChromiumLaunchArgs,
  captureFrameRateErrorMessage,
  ensurePlaywrightBrowsers,
  isAnimationFrameRateAcceptable,
  launchWithBrowserInstall,
  parseFrameRateFromError
} from "./capture-validation.ts";
import { toRunError } from "./error-utils.ts";
import type { AnimationFrameRateMeasurement, CapturePage } from "./capture-validation.ts";

const DEFAULT_VIEWPORT: ViewportSettings = {
  width: 1600,
  height: 900
};
const DEFAULT_CAPTURE_AT_MS = 5000;
const DEFAULT_MIN_CAPTURE_RENDER_FPS = 12;
const DEFAULT_FRAME_RATE_SAMPLE_MS = 1600;
const DEFAULT_FRAME_RATE_WARMUP_MS = 400;
const DEFAULT_HTML_ASSET = "index.html";
const DEFAULT_PREVIEW_ASSET = "preview.png";
const MAX_PAGE_ERROR_LENGTH = 500;

class GeneratedPageRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeneratedPageRuntimeError";
  }
}

export interface CaptureLogger {
  log(message?: unknown, ...optionalParams: unknown[]): void;
  warn(message?: unknown, ...optionalParams: unknown[]): void;
  error(message?: unknown, ...optionalParams: unknown[]): void;
}

export interface CaptureMissingRunMediaOptions {
  runsRoot?: string;
  now?: Date;
  captureRunMedia?: (run: RunMetadata, options: CaptureRunMediaOptions) => Promise<CaptureRunMediaResult>;
  logger?: CaptureLogger;
}

export interface CaptureSingleRunMediaOptions extends CaptureMissingRunMediaOptions {
  runDirectory: string;
  force?: boolean;
}

export interface CaptureMissingRunMediaResult {
  captured: number;
  skipped: number;
  failed: number;
  runs: RunMetadata[];
}

export interface CaptureRunMediaOptions {
  now: Date;
  force?: boolean;
}

export interface CaptureRunMediaResult {
  captured: boolean;
  run: RunMetadata;
}

export async function captureMissingRunMedia(
  options: CaptureMissingRunMediaOptions = {}
): Promise<CaptureMissingRunMediaResult> {
  const runsRoot = options.runsRoot;
  const captureRunMedia = options.captureRunMedia ?? captureRunMediaWithPlaywright;
  const logger = options.logger ?? console;
  const runs = await listRunMetadata(runsRoot);
  let captured = 0;
  let skipped = 0;
  let failed = 0;

  logger.log(`[capture] scanning ${runs.length} saved run(s) for missing snapshots`);

  for (const run of runs) {
    const result = await captureOne(run, {
      captureRunMedia,
      logger,
      now: options.now ?? new Date()
    });
    captured += result.captured;
    skipped += result.skipped;
    failed += result.failed;
  }

  logger.log(`[capture] complete: ${captured} captured, ${skipped} skipped, ${failed} failed`);

  return {
    captured,
    skipped,
    failed,
    runs: await listRunMetadata(runsRoot)
  };
}

export async function captureSingleRunMedia(
  options: CaptureSingleRunMediaOptions
): Promise<CaptureMissingRunMediaResult> {
  const runsRoot = options.runsRoot;
  const captureRunMedia = options.captureRunMedia ?? captureRunMediaWithPlaywright;
  const logger = options.logger ?? console;
  const targetDirectory = resolve(options.runDirectory);
  const runs = await listRunMetadata(runsRoot);
  const run = runs.find((candidate) => resolve(candidate.runDirectory) === targetDirectory);

  if (!run) {
    throw new Error(`Run not found for capture: ${options.runDirectory}`);
  }

  const result = await captureOne(run, {
    captureRunMedia,
    force: options.force,
    logger,
    now: options.now ?? new Date()
  });

  return {
    ...result,
    runs: await listRunMetadata(runsRoot)
  };
}

async function captureOne(
  run: RunMetadata,
  options: {
    captureRunMedia: (run: RunMetadata, options: CaptureRunMediaOptions) => Promise<CaptureRunMediaResult>;
    force?: boolean;
    logger: CaptureLogger;
    now: Date;
  }
): Promise<Omit<CaptureMissingRunMediaResult, "runs">> {
  if (!shouldCaptureRun(run, options.force)) {
    return { captured: 0, skipped: 1, failed: 0 };
  }

  try {
    options.logger.log(`[capture] starting ${runLabel(run)}`);
    const result = await options.captureRunMedia(run, {
      now: options.now,
      force: options.force
    });

    if (result.captured) {
      // A screenshot of an interrupted draft does not complete the run.
      if (result.run.status !== "cancelled") await markCaptureCompleted(result.run, options.now);
      options.logger.log(`[capture] finished ${runLabel(run)}`);
      return { captured: 1, skipped: 0, failed: 0 };
    }

    options.logger.log(`[capture] skipped ${runLabel(run)}: capture produced no changes`);
    return { captured: 0, skipped: 1, failed: 0 };
  } catch (error) {
    options.logger.error(`[capture] failed ${runLabel(run)}:`, error);
    await markCaptureFailed(run, error, options.now);
    return { captured: 0, skipped: 0, failed: 1 };
  }
}

function shouldCaptureRun(run: RunMetadata, force = false): boolean {
  if (run.kind && run.kind !== "visual") return false;
  return Boolean(run.assets?.html && (force || !run.assets?.preview));
}

function runLabel(run: RunMetadata): string {
  return `${run.benchmark?.id ?? "unknown-prompt"}/${run.model?.slug ?? run.model?.id ?? "unknown-model"}/${run.runId}`;
}

async function captureRunMediaWithPlaywright(
  run: RunMetadata,
  options: CaptureRunMediaOptions
): Promise<CaptureRunMediaResult> {
  const { chromium } = await import("@playwright/test");
  const viewport = run.settings?.preview?.viewport ?? DEFAULT_VIEWPORT;
  const captureAtMs = run.settings?.preview?.captureAtMs ?? DEFAULT_CAPTURE_AT_MS;
  const needsPreview = Boolean(options.force || !run.assets?.preview);
  const htmlAsset = run.assets?.html ?? DEFAULT_HTML_ASSET;
  const previewAsset = run.assets?.preview ?? DEFAULT_PREVIEW_ASSET;
  const htmlPath = join(run.runDirectory, htmlAsset);
  const previewPath = join(run.runDirectory, previewAsset);
  const previewCapturePath = options.force ? join(run.runDirectory, ".capture-preview.png") : previewPath;
  let previewWritten = false;
  let pageRuntimeFailed = false;

  if (!needsPreview) {
    return { captured: false, run };
  }

  await assertFileExists(htmlPath);
  await mkdir(run.runDirectory, { recursive: true });
  if (options.force) {
    await rm(previewCapturePath, { force: true });
  }

  const launchArgs = captureChromiumLaunchArgs();
  console.log(`[capture] chromium launch args: ${launchArgs.join(" ")}`);
  const browser = await launchWithBrowserInstall(
    () =>
      chromium.launch({
        headless: true,
        args: launchArgs
      }),
    () => ensurePlaywrightBrowsers(console),
    console
  );
  let frameRate: AnimationFrameRateMeasurement | undefined;
  let context;

  try {
    context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => {
      pageErrors.push(formatPageError(error));
    });

    await page.goto(pathToFileURL(htmlPath).href, {
      waitUntil: "load",
      timeout: 30000
    });

    if (captureAtMs > 0) {
      await page.waitForTimeout(captureAtMs);
    }
    assertNoPageErrors(pageErrors);

    await page.screenshot({
      path: previewCapturePath,
      fullPage: false
    });
    previewWritten = true;
    assertNoPageErrors(pageErrors);
    console.log(`[capture] preview saved: ${previewCapturePath}`);

    frameRate = await measureAnimationFrameRate(page, {
      minFps: DEFAULT_MIN_CAPTURE_RENDER_FPS,
      sampleMs: DEFAULT_FRAME_RATE_SAMPLE_MS,
      warmupMs: DEFAULT_FRAME_RATE_WARMUP_MS
    });
    console.log(
      `[capture] measured render FPS: ${frameRate.fps.toFixed(1)} ` +
        `(${frameRate.frames} frame(s) over ${Math.round(frameRate.durationMs)}ms, ` +
        `minimum ${frameRate.minFps})`
    );
    if (!isAnimationFrameRateAcceptable(frameRate)) {
      console.warn(`[capture] ${captureFrameRateErrorMessage(frameRate, viewport)}`);
    }
    assertNoPageErrors(pageErrors);

    await context.close();
    context = undefined;
  } catch (error) {
    pageRuntimeFailed = error instanceof GeneratedPageRuntimeError;
    throw error;
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    if (pageRuntimeFailed && previewWritten) {
      await rm(previewCapturePath, { force: true }).catch(() => {});
    }
    await browser.close();
  }

  if (options.force) {
    await rename(previewCapturePath, previewPath);
  }

  const timestamp = options.now.toISOString();
  const nextRun = await writeUpdatedRunMetadata(run, {
    assets: {
      ...run.assets,
      html: htmlAsset,
      preview: previewAsset
    },
    capture: {
      ...run.capture,
      preview: {
        status: "ready",
        path: previewAsset,
        capturedAt: timestamp,
        ...(frameRate
          ? {
              quality: {
                measuredFps: Number(frameRate.fps.toFixed(1)),
                minFps: frameRate.minFps,
                sampleMs: Math.round(frameRate.durationMs),
                frames: frameRate.frames,
                viewport,
                launchArgs
              }
            }
          : {})
      } satisfies RunCaptureAsset
    },
    updatedAt: timestamp
  });

  return {
    captured: true,
    run: nextRun
  };
}

function assertNoPageErrors(pageErrors: string[]): void {
  if (pageErrors.length === 0) return;

  const uniqueErrors = [...new Set(pageErrors)];
  const detail = uniqueErrors.slice(0, 3).join("; ");
  const additionalCount = uniqueErrors.length - 3;
  throw new GeneratedPageRuntimeError(
    `Generated page crashed during capture: ${detail}` +
      (additionalCount > 0 ? ` (${additionalCount} additional error(s))` : "")
  );
}

function formatPageError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const firstLine = message.split(/\r?\n/u, 1)[0]?.trim();
  return (firstLine || "Unknown page error").slice(0, MAX_PAGE_ERROR_LENGTH);
}

async function markCaptureFailed(
  run: RunMetadata,
  error: unknown,
  now: Date
): Promise<void> {
  const timestamp = now.toISOString();
  const runError = toRunError(error);
  const frameRate = parseFrameRateFromError(runError.message);
  const previewAsset = run.assets?.preview ?? DEFAULT_PREVIEW_ASSET;
  const preview = {
    status: "failed" as const,
    path: previewAsset,
    capturedAt: timestamp,
    error: runError,
    ...(frameRate
      ? {
          quality: {
            measuredFps: frameRate.measuredFps,
            minFps: frameRate.minFps,
            viewport: frameRate.viewport
          }
        }
      : {})
  };

  await writeUpdatedRunMetadata(run, {
    status: run.status === "cancelled" ? "cancelled" : "failed",
    failedAt: timestamp,
    completedAt: undefined,
    error: runError,
    assets: {
      ...run.assets,
      preview: undefined
    },
    capture: {
      ...run.capture,
      preview
    },
    updatedAt: timestamp
  });
}

async function markCaptureCompleted(run: RunMetadata, now: Date): Promise<void> {
  const timestamp = now.toISOString();
  await writeUpdatedRunMetadata(run, {
    status: "completed",
    completedAt: timestamp,
    failedAt: undefined,
    error: undefined,
    updatedAt: timestamp
  });
}

async function writeUpdatedRunMetadata(
  run: RunMetadata,
  update: Partial<RunMetadata>
): Promise<RunMetadata> {
  const metadataAsset = run.assets?.metadata ?? "metadata.json";
  const metadataPath = join(run.runDirectory, metadataAsset);
  const current = JSON.parse(await readFile(metadataPath, "utf8")) as RunMetadata;
  const next: RunMetadata = {
    ...current,
    ...update,
    runDirectory: run.runDirectory,
    assets: {
      ...current.assets,
      ...update.assets,
      metadata: current.assets?.metadata ?? metadataAsset
    },
    capture: {
      ...current.capture,
      ...update.capture
    }
  };

  await writeFile(metadataPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

async function measureAnimationFrameRate(
  page: CapturePage,
  options: {
    minFps: number;
    sampleMs: number;
    warmupMs: number;
  }
): Promise<AnimationFrameRateMeasurement> {
  return page.evaluate(
    ({ minFps, sampleMs, warmupMs }) =>
      new Promise<AnimationFrameRateMeasurement>((resolve) => {
        let frameCount = 0;
        let sampleStart = 0;
        let previousFrame = 0;
        let maxFrameGapMs = 0;
        let settled = false;

        function finish(now: number) {
          if (settled) return;
          settled = true;
          const durationMs = Math.max(1, now - sampleStart);
          resolve({
            frames: frameCount,
            durationMs,
            fps: frameCount / (durationMs / 1000),
            minFps,
            maxFrameGapMs
          });
        }

        function sample(now: number) {
          if (frameCount > 0) {
            maxFrameGapMs = Math.max(maxFrameGapMs, now - previousFrame);
          }
          frameCount += 1;
          previousFrame = now;

          if (now - sampleStart >= sampleMs) {
            finish(now);
            return;
          }

          requestAnimationFrame(sample);
        }

        function begin(now: number) {
          sampleStart = now;
          previousFrame = now;
          requestAnimationFrame(sample);
          window.setTimeout(
            () => finish(performance.now()),
            sampleMs + Math.max(1000, sampleMs)
          );
        }

        requestAnimationFrame((firstFrame) => {
          if (warmupMs <= 0) {
            begin(firstFrame);
            return;
          }

          const warmupStart = firstFrame;
          function warmup(now: number) {
            if (now - warmupStart >= warmupMs) {
              begin(now);
              return;
            }
            requestAnimationFrame(warmup);
          }
          requestAnimationFrame(warmup);
        });
      }),
    options
  );
}
