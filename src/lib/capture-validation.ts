/**
 * Capture media validation utilities.
 *
 * Extracted from capture-media.ts to separate validation/FFmpeg helpers
 * from the capture orchestration logic.
 */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { isMissingPathError } from "./error-utils.ts";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const PLAYWRIGHT_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

export interface BrowserInstallLogger {
  log(message?: unknown, ...optionalParams: unknown[]): void;
  warn(message?: unknown, ...optionalParams: unknown[]): void;
}

export interface AnimationFrameRateMeasurement {
  frames: number;
  durationMs: number;
  fps: number;
  minFps: number;
  maxFrameGapMs?: number;
}

export type CapturePage = {
  evaluate<T, Arg>(pageFunction: (arg: Arg) => T | Promise<T>, arg: Arg): Promise<T>;
};

export function isAnimationFrameRateAcceptable(
  measurement: AnimationFrameRateMeasurement
): boolean {
  return measurement.fps >= measurement.minFps;
}

export function captureFrameRateErrorMessage(
  measurement: AnimationFrameRateMeasurement,
  viewport: { width: number; height: number }
): string {
  return (
    `Captured animation rendered too slowly: ${measurement.fps.toFixed(1)} FPS ` +
    `at ${viewport.width}x${viewport.height}. Minimum is ${measurement.minFps} FPS. ` +
    "Open the HTML to inspect the live version, then optimize the generated animation or recapture after editing it."
  );
}

export function parseFrameRateFromError(message: string): {
  measuredFps: number;
  minFps: number;
  viewport: { width: number; height: number };
} | undefined {
  const match = /rendered too slowly:\s*([0-9.]+)\s*FPS\s*at\s*(\d+)x(\d+).*Minimum is\s*([0-9.]+)\s*FPS/iu.exec(message);
  if (!match) return undefined;

  return {
    measuredFps: Number(match[1]),
    viewport: {
      width: Number(match[2]),
      height: Number(match[3])
    },
    minFps: Number(match[4])
  };
}

export function captureChromiumLaunchArgs(platform = process.platform): string[] {
  const args = [
    "--ignore-gpu-blocklist",
    "--enable-gpu-rasterization"
  ];

  if (platform === "darwin") {
    args.push("--use-gl=angle", "--use-angle=metal");
  }

  return args;
}

export async function assertFileExists(path: string): Promise<void> {
  const result = await stat(path);
  if (!result.isFile()) {
    throw new Error(`Expected file at ${path}.`);
  }
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    const result = await stat(path);
    return result.isFile();
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }

    throw error;
  }
}

export function isMissingPlaywrightBrowserError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Executable doesn't exist|Looks like Playwright was just installed or updated/iu.test(message);
}

export async function launchWithBrowserInstall<T>(
  launch: () => Promise<T>,
  ensureBrowsers: () => Promise<void>,
  logger: Pick<BrowserInstallLogger, "warn"> = console
): Promise<T> {
  try {
    return await launch();
  } catch (error) {
    if (!isMissingPlaywrightBrowserError(error)) throw error;
    logger.warn("[capture] Playwright browser binary is missing; installing Chromium before retrying");
    await ensureBrowsers();
    return launch();
  }
}

let browserInstallPromise: Promise<void> | undefined;

export function ensurePlaywrightBrowsers(
  logger: BrowserInstallLogger = console
): Promise<void> {
  browserInstallPromise ??= installPlaywrightChromium(logger).finally(() => {
    browserInstallPromise = undefined;
  });
  return browserInstallPromise;
}

async function installPlaywrightChromium(logger: BrowserInstallLogger): Promise<void> {
  logger.warn("[capture] installing Playwright Chromium (one-time download)");
  try {
    const playwrightCli = join(
      dirname(require.resolve("playwright/package.json")),
      "cli.js"
    );
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [playwrightCli, "install", "chromium"],
      {
        maxBuffer: 16 * 1024 * 1024,
        timeout: PLAYWRIGHT_INSTALL_TIMEOUT_MS
      }
    );
    const summary = lastNonEmptyLine(`${stdout}\n${stderr}`);
    logger.log(`[capture] Playwright Chromium installed${summary ? `: ${summary}` : ""}`);
  } catch (error) {
    const detail = lastNonEmptyLine(installErrorOutput(error));
    throw new Error(
      "Playwright Chromium could not be installed automatically. " +
        "Run `npx playwright install chromium` and retry capture." +
        (detail ? ` Installer output: ${detail}` : "")
    );
  }
}

function installErrorOutput(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const { stdout, stderr } = error as { stdout?: string | Buffer; stderr?: string | Buffer };
    const output = [stdout, stderr]
      .filter((value) => value !== undefined)
      .map((value) => String(value))
      .join("\n");
    if (output.trim()) return output;
  }

  return error instanceof Error ? error.message : String(error);
}

function lastNonEmptyLine(text: string): string | undefined {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 ? lines[lines.length - 1] : undefined;
}
