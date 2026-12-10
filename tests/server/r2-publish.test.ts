import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { auditManifestPrivacy, getPublishStatus, runPublish, type ObjectUploader } from "../../server/r2-publish.ts";
import { prepareRun } from "../../src/lib/prompt-prep.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("R2 incremental publisher", () => {
  it("uploads only changed media by SHA-256 hash and skips unchanged objects on re-publish", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-bench-r2-"));
    tempDirs.push(root);
    const runsRoot = join(root, "runs");
    const benchmarkDirectory = join(root, "benchmarks");
    await mkdir(runsRoot, { recursive: true });
    await mkdir(benchmarkDirectory, { recursive: true });
    await writeFile(
      join(benchmarkDirectory, "sakura.md"),
      "---\nid: sakura\nkind: visual\ntitle: Sakura Tree\ndescription: Falling petals.\n---\n\nPrompt body.\n",
      "utf8",
    );

    const prepared = await prepareRun({
      runsRoot,
      benchmark: { id: "sakura", kind: "visual", title: "Sakura Tree", description: "Falling petals.", prompt: "Prompt body." },
      modelId: "deepseek-v4.1-flash:1017",
      modelSource: "cloud",
      backendLabel: "ollama-cloud",
    });
    await writeFile(join(prepared.paths.runDirectory, "preview.png"), Buffer.from("png-bytes"));
    await writeFile(join(prepared.paths.runDirectory, "preview.mp4"), Buffer.from("mp4-bytes"));
    // Update metadata to reference preview.mp4 as capture does
    const meta = JSON.parse(await (await import("node:fs/promises")).readFile(prepared.paths.metadataPath, "utf8"));
    meta.assets.videoMp4 = "preview.mp4";
    meta.status = "completed";
    await writeFile(prepared.paths.metadataPath, JSON.stringify(meta, null, 2));

    const uploaded: Array<{ key: string; contentType: string }> = [];
    const uploader: ObjectUploader = {
      async putObject({ key, contentType }) {
        uploaded.push({ key, contentType });
      },
    };
    const env = {
      R2_ACCOUNT_ID: "acct",
      R2_BUCKET: "visual-bench-media",
      R2_ACCESS_KEY_ID: "key",
      R2_SECRET_ACCESS_KEY: "secret",
      R2_PUBLIC_BASE_URL: "https://media.localai.eeshans.com",
    };

    const statusBefore = await getPublishStatus({ rootDir: root, benchmarkDirectory, runsRoot, env });
    expect(statusBefore.r2Configured).toBe(true);
    expect(statusBefore.unpublishedRuns).toBe(1);
    expect(statusBefore.pendingFiles).toBe(2);
    expect(statusBefore.privacyAuditPassed).toBe(true);

    const first = await runPublish({ rootDir: root, benchmarkDirectory, runsRoot, env, uploader });
    expect(first.mode).toBe("r2");
    expect(first.uploadedFiles).toBe(3); // preview.png + preview.mp4 + manifest.json
    expect(first.skippedFiles).toBe(0);

    uploaded.length = 0;
    const second = await runPublish({ rootDir: root, benchmarkDirectory, runsRoot, env, uploader });
    expect(second.uploadedFiles).toBe(1); // manifest.json only!
    expect(second.skippedFiles).toBe(2); // both media files skipped by SHA-256 hash!

    const statusAfter = await getPublishStatus({ rootDir: root, benchmarkDirectory, runsRoot, env });
    expect(statusAfter.unpublishedRuns).toBe(0);
    expect(statusAfter.pendingFiles).toBe(0);
  });

  it("blocks privacy violations before upload", () => {
    expect(() => auditManifestPrivacy('{"x": "http://127.0.0.1:11434"}')).toThrow(/loopback URL/);
    expect(() => auditManifestPrivacy('{"x": "/Users/eeshans/dev/secret"}')).toThrow(/local Unix home path/);
    expect(() => auditManifestPrivacy('{"baseUrl": "https://api.example.com"}')).toThrow(/private runner field/);
  });
});
