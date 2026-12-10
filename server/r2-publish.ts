import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, posix, resolve } from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import { assertSafePathSegment, assertSafeRunAssetPath, resolveRunAssetPath } from "../src/lib/asset-paths.ts";
import { generateStaticExport, type StaticExportManifest } from "../src/lib/export.ts";
import { listRunMetadata } from "../src/lib/runs.ts";
import { getSystemStats } from "../src/lib/system-stats.ts";
import type { BenchmarkRecord, RunCaptureAsset, RunCaptureMetadata, RunMetadata, RunRunnerMetadata } from "../src/lib/types.ts";
import { listVisualBenchmarks } from "./benchmarks-store.ts";

export interface R2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
}

export interface PublishedHashState {
  schemaVersion: 1;
  updatedAt: string;
  publicBaseUrl: string;
  /** Map from R2 object key -> sha256 hex digest */
  objects: Record<string, string>;
  /** Set of published run keys (`benchmarkId::runId`) */
  runKeys: string[];
}

export interface PublishStatus {
  mode: "r2" | "local-static";
  r2Configured: boolean;
  publicBaseUrl: string | null;
  bucket: string | null;
  totalRuns: number;
  publishedRuns: number;
  unpublishedRuns: number;
  pendingFiles: number;
  pendingBytes: number;
  lastPublishedAt: string | null;
  privacyAuditPassed: boolean;
  privacyAuditError?: string;
}

export interface PublishResult {
  mode: "r2" | "local-static";
  uploadedFiles: number;
  skippedFiles: number;
  uploadedBytes: number;
  totalRuns: number;
  durationMs: number;
  publicBaseUrl: string | null;
  manifestKey: string;
}

export interface ObjectUploader {
  putObject(input: {
    bucket: string;
    key: string;
    body: Buffer | string;
    contentType: string;
    cacheControl: string;
  }): Promise<void>;
}

const PRIVACY_RULES: Array<[string, RegExp]> = [
  ["loopback URL", /https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?/iu],
  ["local file URL", /\bfile:\/\//iu],
  ["local Unix home path", /\/(?:Users|home)\/[A-Za-z0-9_.-]+\//u],
  ["local Windows path", /\b[A-Za-z]:\\(?:Users|Documents and Settings)\\/u],
  ["authorization header", /["']?authorization["']?\s*[:=]\s*(?:["']?Bearer\b|["'][^"']+)/iu],
  ["API key field", /["'](?:api[_-]?key|apikey|anonKey|accessToken|secret)["']\s*:/iu],
  ["JWT-like token", /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/u],
  ["provider key-like token", /\b(?:sk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{16,}\b/u],
  ["private runner field", /"(?:baseUrl|launchCommand|commandAsset|requestAsset|streamAsset|responseAsset|promptText)"\s*:/u],
];

export function readR2Config(env: NodeJS.ProcessEnv = process.env): R2Config | null {
  const accountId = env.R2_ACCOUNT_ID?.trim();
  const bucket = env.R2_BUCKET?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const publicBaseUrl = env.R2_PUBLIC_BASE_URL?.trim()?.replace(/\/+$/, "");
  if (!accountId || !bucket || !accessKeyId || !secretAccessKey || !publicBaseUrl) {
    return null;
  }
  return { accountId, bucket, accessKeyId, secretAccessKey, publicBaseUrl };
}

export function createR2Uploader(config: R2Config): ObjectUploader {
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  return {
    async putObject({ bucket, key, body, contentType, cacheControl }) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: cacheControl,
        }),
      );
    },
  };
}

export function auditManifestPrivacy(manifestJson: string): void {
  const violations: string[] = [];
  for (const [rule, pattern] of PRIVACY_RULES) {
    if (pattern.test(manifestJson)) violations.push(rule);
  }
  if (violations.length > 0) {
    throw new Error(`Publish privacy audit failed: ${violations.join(", ")}`);
  }
}

interface MediaAssetPlan {
  localPath: string;
  key: string;
  contentType: string;
  size: number;
  sha256?: string;
}

export interface PublishPlan {
  manifest: StaticExportManifest;
  manifestJson: string;
  media: MediaAssetPlan[];
  runKeys: string[];
}

export async function buildPublishPlan(options: {
  benchmarkDirectory: string;
  runsRoot: string;
  now?: Date;
}): Promise<PublishPlan> {
  const now = options.now ?? new Date();
  const [benchmarks, allRuns] = await Promise.all([
    listVisualBenchmarks(options.benchmarkDirectory),
    listRunMetadata(options.runsRoot),
  ]);
  const visualRuns = allRuns.filter((run) => (run.kind ?? "visual") === "visual");
  const staticBenchmarks = benchmarks.map(toStaticBenchmark);
  const byId = new Map(staticBenchmarks.map((b) => [b.id, b]));
  const media: MediaAssetPlan[] = [];
  const exportedRuns: RunMetadata[] = [];
  const runKeys: string[] = [];

  for (const run of visualRuns) {
    const benchmarkId = assertSafePathSegment(run.benchmark.id, "Export path segment");
    const modelSlug = assertSafePathSegment(run.model.slug, "Export path segment");
    const runId = assertSafePathSegment(run.runId, "Export path segment");
    const keyPrefix = posix.join("runs", benchmarkId, modelSlug, runId);
    runKeys.push(`${benchmarkId}::${runId}`);

    const preview = run.assets.preview ? assertSafeRunAssetPath(run.assets.preview) : undefined;
    const videoMp4 = run.assets.videoMp4 ? assertSafeRunAssetPath(run.assets.videoMp4) : undefined;

    for (const asset of [preview, videoMp4]) {
      if (!asset) continue;
      const localPath = resolveRunAssetPath(run.runDirectory, asset);
      try {
        const info = await stat(localPath);
        if (info.isFile()) {
          media.push({
            localPath,
            key: posix.join(keyPrefix, asset),
            contentType: mimeFor(asset),
            size: info.size,
          });
        }
      } catch {
        // missing media asset is skipped cleanly
      }
    }

    exportedRuns.push({
      ...(run.schemaVersion ? { schemaVersion: run.schemaVersion } : {}),
      kind: "visual",
      runId: run.runId,
      benchmark: byId.get(run.benchmark.id) ?? toStaticBenchmark(run.benchmark),
      model: run.model,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      ...(run.preparedAt ? { preparedAt: run.preparedAt } : {}),
      ...(run.completedAt ? { completedAt: run.completedAt } : {}),
      ...(run.failedAt ? { failedAt: run.failedAt } : {}),
      ...(run.cancelledAt ? { cancelledAt: run.cancelledAt } : {}),
      ...(run.skippedAt ? { skippedAt: run.skippedAt } : {}),
      runDirectory: posix.join("export", keyPrefix),
      ...(run.settings ? { settings: run.settings } : {}),
      assets: {
        metadata: "metadata.json",
        ...(preview ? { preview } : {}),
        ...(videoMp4 ? { videoMp4 } : {}),
      },
      ...(run.runner ? { runner: toPublicRunner(run.runner) } : {}),
      ...(run.capture ? { capture: toPublicCapture(run.capture) } : {}),
    });
  }

  const manifest: StaticExportManifest = {
    version: 1,
    generatedAt: now.toISOString(),
    benchmarks: staticBenchmarks,
    runs: exportedRuns,
    machineProfile: getSystemStats(now),
  };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  return { manifest, manifestJson, media, runKeys };
}

export async function getPublishStatus(options: {
  rootDir: string;
  benchmarkDirectory: string;
  runsRoot: string;
  env?: NodeJS.ProcessEnv;
}): Promise<PublishStatus> {
  const config = readR2Config(options.env);
  const plan = await buildPublishPlan({
    benchmarkDirectory: options.benchmarkDirectory,
    runsRoot: options.runsRoot,
  });

  let privacyAuditPassed = true;
  let privacyAuditError: string | undefined;
  try {
    auditManifestPrivacy(plan.manifestJson);
  } catch (error) {
    privacyAuditPassed = false;
    privacyAuditError = error instanceof Error ? error.message : String(error);
  }

  const state = await readHashState(options.rootDir);
  const legacyExportKeys = state ? null : await readLegacyExportRunKeys(options.rootDir);
  const knownRunKeys = new Set(state?.runKeys ?? legacyExportKeys ?? []);
  const unpublishedRuns = plan.runKeys.filter((k) => !knownRunKeys.has(k)).length;

  let pendingFiles = 0;
  let pendingBytes = 0;
  const knownObjects = state?.objects ?? {};
  for (const item of plan.media) {
    const runKey = runKeyFromMediaKey(item.key);
    const alreadyKnown = state ? Object.hasOwn(knownObjects, item.key) : (runKey ? knownRunKeys.has(runKey) : false);
    if (!alreadyKnown) {
      pendingFiles++;
      pendingBytes += item.size;
    }
  }

  return {
    mode: config ? "r2" : "local-static",
    r2Configured: Boolean(config),
    publicBaseUrl: config?.publicBaseUrl ?? null,
    bucket: config?.bucket ?? null,
    totalRuns: plan.runKeys.length,
    publishedRuns: plan.runKeys.length - unpublishedRuns,
    unpublishedRuns,
    pendingFiles,
    pendingBytes,
    lastPublishedAt: state?.updatedAt ?? null,
    privacyAuditPassed,
    privacyAuditError,
  };
}

export async function runPublish(options: {
  rootDir: string;
  benchmarkDirectory: string;
  runsRoot: string;
  env?: NodeJS.ProcessEnv;
  uploader?: ObjectUploader;
}): Promise<PublishResult> {
  const started = Date.now();
  const config = readR2Config(options.env);
  const plan = await buildPublishPlan({
    benchmarkDirectory: options.benchmarkDirectory,
    runsRoot: options.runsRoot,
  });
  // Always enforce privacy audit before uploading or exporting anything.
  auditManifestPrivacy(plan.manifestJson);

  if (!config) {
    const publicExportDirectory = join(options.rootDir, "public", "export");
    await generateStaticExport({
      benchmarkDirectory: options.benchmarkDirectory,
      runsRoot: options.runsRoot,
      publicExportDirectory,
    });
    return {
      mode: "local-static",
      uploadedFiles: plan.media.length + 1,
      skippedFiles: 0,
      uploadedBytes: plan.media.reduce((acc, m) => acc + m.size, 0) + Buffer.byteLength(plan.manifestJson),
      totalRuns: plan.runKeys.length,
      durationMs: Date.now() - started,
      publicBaseUrl: null,
      manifestKey: "public/export/manifest.json",
    };
  }

  const uploader = options.uploader ?? createR2Uploader(config);
  const prevState = await readHashState(options.rootDir);
  const nextObjects: Record<string, string> = { ...(prevState?.objects ?? {}) };

  let uploadedFiles = 0;
  let skippedFiles = 0;
  let uploadedBytes = 0;

  for (const item of plan.media) {
    const buffer = await readFile(item.localPath);
    const hash = createHash("sha256").update(buffer).digest("hex");
    if (nextObjects[item.key] === hash) {
      skippedFiles++;
      continue;
    }
    await uploader.putObject({
      bucket: config.bucket,
      key: item.key,
      body: buffer,
      contentType: item.contentType,
      cacheControl: "public, max-age=31536000, immutable",
    });
    nextObjects[item.key] = hash;
    uploadedFiles++;
    uploadedBytes += buffer.byteLength;
  }

  // Rewrite manifest runDirectory to relative `runs/...` under publicBaseUrl
  const r2Manifest = {
    ...plan.manifest,
    mediaBaseUrl: config.publicBaseUrl,
    runs: plan.manifest.runs.map((run) => ({
      ...run,
      runDirectory: run.runDirectory.replace(/^export\//, ""),
    })),
  };
  const r2ManifestJson = `${JSON.stringify(r2Manifest, null, 2)}\n`;
  auditManifestPrivacy(r2ManifestJson);

  await uploader.putObject({
    bucket: config.bucket,
    key: "manifest.json",
    body: r2ManifestJson,
    contentType: "application/json; charset=utf-8",
    cacheControl: "public, max-age=60",
  });
  uploadedFiles++;
  uploadedBytes += Buffer.byteLength(r2ManifestJson);

  await writeHashState(options.rootDir, {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    publicBaseUrl: config.publicBaseUrl,
    objects: nextObjects,
    runKeys: plan.runKeys,
  });

  return {
    mode: "r2",
    uploadedFiles,
    skippedFiles,
    uploadedBytes,
    totalRuns: plan.runKeys.length,
    durationMs: Date.now() - started,
    publicBaseUrl: config.publicBaseUrl,
    manifestKey: "manifest.json",
  };
}

function hashStatePath(rootDir: string): string {
  return resolve(rootDir, ".bench-runtime", "r2-published.json");
}

async function readHashState(rootDir: string): Promise<PublishedHashState | null> {
  try {
    const parsed = JSON.parse(await readFile(hashStatePath(rootDir), "utf8")) as PublishedHashState;
    if (parsed?.schemaVersion === 1 && parsed.objects && Array.isArray(parsed.runKeys)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function writeHashState(rootDir: string, state: PublishedHashState): Promise<void> {
  const path = hashStatePath(rootDir);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function readLegacyExportRunKeys(rootDir: string): Promise<string[]> {
  try {
    const manifest = JSON.parse(
      await readFile(resolve(rootDir, "public", "export", "manifest.json"), "utf8"),
    ) as StaticExportManifest;
    return (manifest.runs ?? []).map((r) => `${r.benchmark?.id}::${r.runId}`);
  } catch {
    return [];
  }
}

function runKeyFromMediaKey(key: string): string | null {
  const parts = key.split("/");
  if (parts.length >= 4 && parts[0] === "runs") {
    return `${parts[1]}::${parts[3]}`;
  }
  return null;
}

function mimeFor(file: string): string {
  const ext = extname(file).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".webm") return "video/webm";
  if (ext === ".json") return "application/json";
  return "application/octet-stream";
}

function toStaticBenchmark(benchmark: BenchmarkRecord): BenchmarkRecord {
  return {
    id: benchmark.id,
    kind: "visual",
    title: benchmark.title,
    description: benchmark.description,
    prompt: benchmark.prompt,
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
    ...(runner.tokenMetrics?.reported ? { tokenMetrics: runner.tokenMetrics } : {}),
  };
}

function toPublicCapture(capture: RunCaptureMetadata): RunCaptureMetadata {
  return {
    ...(capture.preview ? { preview: toPublicCaptureAsset(capture.preview) } : {}),
    ...(capture.video ? { video: toPublicCaptureAsset(capture.video) } : {}),
  };
}

function toPublicCaptureAsset(asset: RunCaptureAsset): RunCaptureAsset {
  return {
    status: asset.status,
    ...(asset.capturedAt ? { capturedAt: asset.capturedAt } : {}),
    ...(asset.reason ? { reason: asset.reason } : {}),
    ...(asset.error?.message ? { error: { message: containsLocalPathOrUrl(asset.error.message) ? "Capture failed." : asset.error.message } } : {}),
    ...(asset.quality ? {
      quality: {
        measuredFps: asset.quality.measuredFps,
        minFps: asset.quality.minFps,
        sampleMs: asset.quality.sampleMs,
        frames: asset.quality.frames,
        viewport: asset.quality.viewport,
      },
    } : {}),
  };
}

function isPublicSafeLabel(value: string | undefined): value is string {
  return Boolean(value && !containsLocalPathOrUrl(value));
}

function containsLocalPathOrUrl(value: string): boolean {
  return (
    /\bfile:\/\//iu.test(value) ||
    /\bhttps?:\/\//iu.test(value) ||
    /(^|\s)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_. -]+)+/u.test(value) ||
    /[A-Za-z]:[\\/]/u.test(value)
  );
}
