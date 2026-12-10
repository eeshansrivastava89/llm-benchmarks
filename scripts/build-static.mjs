import { execFile } from "node:child_process";
import { copyFile, cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { generateStaticExport } from "../src/lib/export.ts";
import { auditStaticBuild } from "./audit-static-build.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(process.cwd());
const distStatic = resolve(process.env.STATIC_OUTPUT_DIR ?? join(root, "dist-static"));
const exportDir = resolve(process.env.STATIC_EXPORT_DIR ?? join(root, "public", "export"));
const useExistingExport = process.env.STATIC_USE_EXISTING_EXPORT !== "false";

if (!useExistingExport) {
  await generateStaticExport({
    benchmarkDirectory: process.env.STATIC_BENCHMARK_DIR ?? join(root, "benchmarks"),
    runsRoot: process.env.STATIC_RUNS_ROOT ?? join(root, "runs"),
    publicExportDirectory: exportDir,
  });
}

// Always force NODE_ENV=production so Vite strips React dev-mode paths & banners even when run inside Vitest.
await execFileAsync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["vite", "build", "--mode", "production"],
  {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "production",
      VITE_STATIC_MODE: "true",
      VITE_STATIC_OUT_DIR: distStatic,
    },
  },
);

await mkdir(distStatic, { recursive: true });
for (const file of ["CNAME", "favicon.svg"]) {
  const src = join(root, "public", file);
  try {
    if ((await stat(src)).isFile()) await copyFile(src, join(distStatic, file));
  } catch {
    // optional
  }
}

// Mark the static HTML document explicitly for audit/verification and provide GitHub Pages SPA fallback.
const indexPath = join(distStatic, "index.html");
const indexHtml = (await readFile(indexPath, "utf8")).replace("<html ", '<html data-static-build="true" ');
await writeFile(indexPath, indexHtml, "utf8");
await copyFile(indexPath, join(distStatic, "404.html"));

// Copy local export only when not using external R2 media base URL
if (!process.env.VITE_PUBLIC_MEDIA_BASE_URL && !process.env.VITE_PUBLIC_MANIFEST_URL) {
  try {
    if ((await stat(exportDir)).isDirectory()) {
      await cp(exportDir, join(distStatic, "export"), { recursive: true });
    }
  } catch {
    // no local export dir
  }
}

const audit = await auditStaticBuild(distStatic);
console.log(`Static public gallery built to ${distStatic} (privacy audit passed: ${audit.filesChecked} files).`);
