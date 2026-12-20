import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  captureMissingRunMedia,
  captureSingleRunMedia
} from "../../src/lib/capture-media";
import { isAnimationFrameRateAcceptable } from "../../src/lib/capture-validation";
import type { RunMetadata } from "../../src/lib/types";

describe("capture media frame rate validation", () => {
  it("rejects animation capture when measured render FPS is too low", () => {
    expect(
      isAnimationFrameRateAcceptable({
        frames: 6,
        durationMs: 2000,
        fps: 3,
        minFps: 12
      })
    ).toBe(false);
    expect(
      isAnimationFrameRateAcceptable({
        frames: 34,
        durationMs: 2000,
        fps: 17,
        minFps: 12
      })
    ).toBe(true);
  });
});

describe("capture media metadata updates", () => {
  it("rejects uncaught page errors and removes snapshot produced by the failed capture", async () => {
    const { runsRoot, run } = await writePreparedRun();
    await writeFile(
      join(run.runDirectory, "metadata.json"),
      JSON.stringify({
        ...run,
        settings: {
          preview: {
            captureAtMs: 0,
            viewport: { width: 320, height: 180 },
            video: false
          }
        }
      }),
      "utf8"
    );
    await writeFile(
      join(run.runDirectory, "index.html"),
      "<!doctype html><script>setTimeout(() => { throw new Error('fixture animation crashed'); }, 50)</script>",
      "utf8"
    );

    await expect(
      captureSingleRunMedia({
        runsRoot,
        runDirectory: run.runDirectory,
        now: new Date("2026-05-08T12:00:00.000Z"),
        force: true
      })
    ).resolves.toMatchObject({
      captured: 0,
      failed: 1,
      skipped: 0
    });

    const metadata = JSON.parse(
      await readFile(join(run.runDirectory, "metadata.json"), "utf8")
    ) as RunMetadata;
    expect(metadata.status).toBe("failed");
    expect(metadata.error?.message).toMatch(/Generated page crashed during capture:.*fixture animation crashed/);
    expect(metadata.capture?.preview?.status).toBe("failed");
    await expect(stat(join(run.runDirectory, ".capture-preview.png"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(run.runDirectory, "preview.png"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([true, false])("keeps cancelled drafts cancelled on capture (success %s)", async (success) => {
    const { runsRoot, run } = await writePreparedRun();
    const path = join(run.runDirectory, "metadata.json");
    const cancelledAt = "2026-05-08T11:30:00.000Z";
    await writeFile(path, JSON.stringify({ ...run, status: "cancelled", cancelledAt }));
    const result = await captureSingleRunMedia({
      runsRoot, runDirectory: run.runDirectory, force: true,
      captureRunMedia: async (current) => {
        if (!success) throw new Error("no preview");
        return { captured: true, run: current };
      }
    });
    expect(result.captured).toBe(Number(success));
    expect(result.failed).toBe(Number(!success));
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ status: "cancelled", cancelledAt });
  });

  it("clears previous failure metadata when a later capture succeeds", async () => {
    const { runsRoot, run } = await writePreparedRun();
    await writeFile(
      join(run.runDirectory, "metadata.json"),
      JSON.stringify({
        ...run,
        assets: { metadata: "metadata.json", html: "index.html" },
        status: "failed",
        failedAt: "2026-05-08T11:30:00.000Z",
        error: { message: "Previous capture failed." }
      }),
      "utf8"
    );

    await expect(
      captureMissingRunMedia({
        runsRoot,
        now: new Date("2026-05-08T12:00:00.000Z"),
        captureRunMedia: async (capturedRun) => ({
          captured: true,
          run: capturedRun
        })
      })
    ).resolves.toMatchObject({
      captured: 1,
      failed: 0
    });

    const metadata = JSON.parse(
      await readFile(join(run.runDirectory, "metadata.json"), "utf8")
    ) as RunMetadata;
    expect(metadata.status).toBe("completed");
    expect(metadata.completedAt).toBe("2026-05-08T12:00:00.000Z");
    expect(metadata.failedAt).toBeUndefined();
    expect(metadata.error).toBeUndefined();
  });

  it("replaces a migrated run path when capture updates metadata", async () => {
    const { runsRoot, run } = await writePreparedRun();
    await writeFile(
      join(run.runDirectory, "metadata.json"),
      JSON.stringify({
        ...run,
        assets: { metadata: "metadata.json", html: "index.html" },
        runDirectory: "/old/repository/runs/sakura/model-a/run-1"
      }),
      "utf8"
    );

    await captureMissingRunMedia({
      runsRoot,
      now: new Date("2026-05-08T12:00:00.000Z"),
      captureRunMedia: async (capturedRun) => ({
        captured: true,
        run: capturedRun
      })
    });

    const metadata = JSON.parse(
      await readFile(join(run.runDirectory, "metadata.json"), "utf8")
    ) as RunMetadata;
    expect(metadata.runDirectory).toBe(run.runDirectory);
  });

  it("recaptures one run when forced even if preview snapshot already exists", async () => {
    const { runsRoot, run } = await writePreparedRun();
    let forcedOption: boolean | undefined;

    await expect(
      captureSingleRunMedia({
        runsRoot,
        runDirectory: run.runDirectory,
        force: true,
        now: new Date("2026-05-08T12:00:00.000Z"),
        captureRunMedia: async (capturedRun, options) => {
          forcedOption = options.force;
          return {
            captured: true,
            run: capturedRun
          };
        }
      })
    ).resolves.toMatchObject({
      captured: 1,
      skipped: 0,
      failed: 0
    });

    expect(forcedOption).toBe(true);
  });
});

async function writePreparedRun() {
  const runsRoot = await mkdtemp(join(tmpdir(), "visual-capture-metadata-"));
  const runDirectory = join(runsRoot, "sakura", "model-a", "run-1");
  const run: RunMetadata = {
    runId: "run-1",
    benchmark: {
      id: "sakura",
      title: "Sakura",
      description: "Cherry blossom animation.",
      prompt: "Draw sakura."
    },
    model: {
      id: "model-a",
      slug: "model-a"
    },
    status: "prepared",
    createdAt: "2026-05-08T11:00:00.000Z",
    updatedAt: "2026-05-08T11:00:00.000Z",
    runDirectory,
    assets: {
      metadata: "metadata.json",
      html: "index.html",
      preview: "preview.png"
    }
  };

  await mkdir(runDirectory, { recursive: true });
  await writeFile(join(runDirectory, "metadata.json"), JSON.stringify(run), "utf8");
  await writeFile(join(runDirectory, "index.html"), "<!doctype html><html></html>", "utf8");
  return { runsRoot, run };
}
