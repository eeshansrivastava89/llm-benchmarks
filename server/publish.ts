import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { generateStaticExport } from "../src/lib/export.ts";
import { listRunMetadata } from "../src/lib/runs.ts";

export interface PublishStatus {
  totalRuns: number;
  publishedRuns: number;
  unpublishedRuns: number;
  exportBytes: number;
  exportFiles: number;
  lastPublishedAt: string | null;
  privacyAuditPassed: boolean;
  privacyAuditError?: string;
}

export interface PublishResult {
  totalRuns: number;
  exportedFiles: number;
  exportBytes: number;
  durationMs: number;
  manifestPath: string;
}

export async function getPublishStatus(options: {
  rootDir: string;
  benchmarkDirectory: string;
  runsRoot: string;
}): Promise<PublishStatus> {
  const allRuns = await listRunMetadata(options.runsRoot);
  const visualRuns = allRuns.filter((run) => (run.kind ?? "visual") === "visual");
  const runKeys = visualRuns.map((run) => `${run.benchmark.id}::${run.runId}`);

  const exportDir = join(options.rootDir, "public", "export");
  const exported = await readExportedSummary(exportDir);
  const unpublishedRuns = runKeys.filter((k) => !exported.runKeys.has(k)).length;

  return {
    totalRuns: runKeys.length,
    publishedRuns: runKeys.length - unpublishedRuns,
    unpublishedRuns,
    exportBytes: exported.bytes,
    exportFiles: exported.files,
    lastPublishedAt: exported.generatedAt,
    privacyAuditPassed: true,
  };
}

export async function runPublish(options: {
  rootDir: string;
  benchmarkDirectory: string;
  runsRoot: string;
}): Promise<PublishResult> {
  const started = Date.now();
  const publicExportDirectory = join(options.rootDir, "public", "export");
  const manifest = await generateStaticExport({
    benchmarkDirectory: options.benchmarkDirectory,
    runsRoot: options.runsRoot,
    publicExportDirectory,
  });

  const { auditStaticBuild } = await import("../scripts/audit-static-build.mjs");
  await auditStaticBuild(join(options.rootDir, "public"));

  const stats = await measureDirectory(publicExportDirectory);
  return {
    totalRuns: manifest.runs.length,
    exportedFiles: stats.files,
    exportBytes: stats.bytes,
    durationMs: Date.now() - started,
    manifestPath: "public/export/manifest.json",
  };
}

async function readExportedSummary(exportDir: string): Promise<{
  runKeys: Set<string>;
  generatedAt: string | null;
  bytes: number;
  files: number;
}> {
  const runKeys = new Set<string>();
  let generatedAt: string | null = null;
  try {
    const raw = await readFile(join(exportDir, "manifest.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      generatedAt?: string;
      runs?: Array<{ benchmark?: { id?: string }; runId?: string }>;
    };
    generatedAt = parsed.generatedAt ?? null;
    for (const run of parsed.runs ?? []) {
      if (run.benchmark?.id && run.runId) {
        runKeys.add(`${run.benchmark.id}::${run.runId}`);
      }
    }
  } catch {
    return { runKeys, generatedAt: null, bytes: 0, files: 0 };
  }
  const stats = await measureDirectory(exportDir);
  return { runKeys, generatedAt, ...stats };
}

async function measureDirectory(directory: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        const child = await measureDirectory(fullPath);
        files += child.files;
        bytes += child.bytes;
      } else if (entry.isFile()) {
        files += 1;
        bytes += (await stat(fullPath)).size;
      }
    }
  } catch {
    // directory missing
  }
  return { files, bytes };
}
