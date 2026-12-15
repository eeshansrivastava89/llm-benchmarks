import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../../server/app.ts";
import { prepareRun } from "../../src/lib/prompt-prep.ts";

const tempDirs: string[] = [];

async function makeTempWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "visual-bench-app-"));
  tempDirs.push(root);
  const runsRoot = join(root, "runs");
  const benchmarkDirectory = join(root, "benchmarks");
  await mkdir(runsRoot, { recursive: true });
  await mkdir(benchmarkDirectory, { recursive: true });
  await writeFile(
    join(benchmarkDirectory, "sakura.md"),
    "---\nid: sakura\nkind: visual\ntitle: Sakura Tree\ndescription: Falling petals.\n---\n\nAnimate a cherry blossom tree.\n",
    "utf8",
  );
  return { root, runsRoot, benchmarkDirectory };
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Hono server API", () => {
  it("lists visual benchmarks, saves new ones, and serves runs + sandboxed HTML previews", async () => {
    const { root, runsRoot, benchmarkDirectory } = await makeTempWorkspace();
    const prepared = await prepareRun({
      runsRoot,
      benchmark: { id: "sakura", kind: "visual", title: "Sakura Tree", description: "Falling petals.", prompt: "Animate." },
      modelId: "deepseek-v4.1-flash:1017",
      modelSource: "cloud",
      backendLabel: "ollama-cloud",
    });
    await writeFile(prepared.paths.htmlPath, "<!doctype html><h1>ok</h1>", "utf8");
    await writeFile(join(prepared.paths.runDirectory, "preview.png"), Buffer.from([137, 80, 78, 71]));

    const revealed: string[] = [];
    const { app } = createApp({
      rootDir: root,
      runsRoot,
      benchmarkDirectory,
      openPath: async (p) => { revealed.push(p); },
    });

    const health = await app.request("/api/health");
    expect(health.status).toBe(200);

    const benchRes = await app.request("/api/benchmarks");
    expect(benchRes.status).toBe(200);
    const benchJson = await benchRes.json();
    expect(benchJson.benchmarks).toHaveLength(1);
    expect(benchJson.benchmarks[0].id).toBe("sakura");

    // Save a new benchmark
    const saveRes = await app.request("/api/benchmarks/alpine-lake", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "alpine-lake",
        title: "Alpine Lake",
        description: "Reflective mountain water.",
        prompt: "Create an alpine lake.",
      }),
    });
    expect(saveRes.status).toBe(200);

    // List runs
    const runsRes = await app.request("/api/runs");
    expect(runsRes.status).toBe(200);
    const runsJson = await runsRes.json();
    expect(runsJson.runs).toHaveLength(1);
    const run = runsJson.runs[0];
    expect(run.urls.html).toContain("/preview-html/");

    // Sandboxed HTML preview must enforce CSP sandbox allow-scripts
    const htmlRes = await app.request(run.urls.html);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-security-policy")).toBe("sandbox allow-scripts");
    expect(await htmlRes.text()).toContain("<h1>ok</h1>");

    // Media serving with Range support
    const mediaRes = await app.request(run.urls.preview, { headers: { range: "bytes=0-1" } });
    expect(mediaRes.status).toBe(206);
    expect(mediaRes.headers.get("content-range")).toBe("bytes 0-1/4");

    // Reveal allows run dir, rejects outside paths
    const okReveal = await app.request("/api/reveal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: prepared.paths.runDirectory }),
    });
    expect(okReveal.status).toBe(200);
    expect(revealed).toHaveLength(1);

    const badReveal = await app.request("/api/reveal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/etc/passwd" }),
    });
    expect(badReveal.status).toBe(403);

    // Cross-origin write is blocked
    const csrfRes = await app.request("/api/runs", {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ runDirectory: prepared.paths.runDirectory }),
    });
    expect(csrfRes.status).toBe(403);

    // Live tool image endpoint serves saved raster images and blocks traversal / non-raster types
    const liveImgDir = join(root, ".bench-runtime", "live-images");
    await mkdir(liveImgDir, { recursive: true });
    await writeFile(join(liveImgDir, "run-1-tc1-0.png"), Buffer.from([137, 80, 78, 71]));
    await writeFile(join(liveImgDir, "bad.svg"), "<svg/>", "utf8");

    const liveImgOk = await app.request("/api/live/image/run-1-tc1-0.png");
    expect(liveImgOk.status).toBe(200);
    expect(liveImgOk.headers.get("content-type")).toBe("image/png");
    expect(liveImgOk.headers.get("x-content-type-options")).toBe("nosniff");

    const liveImgSvg = await app.request("/api/live/image/bad.svg");
    expect(liveImgSvg.status).toBe(400);

    const liveImgTraversal = await app.request("/api/live/image/..%2F..%2Fetc%2Fpasswd.png");
    expect(liveImgTraversal.status).toBe(400);
  });

  it("streams build, retry, and current live snapshot immediately when connecting to /api/events", async () => {
    const { root, runsRoot, benchmarkDirectory } = await makeTempWorkspace();
    const { app, liveManager } = createApp({
      rootDir: root,
      runsRoot,
      benchmarkDirectory,
      buildId: "test-build-123",
    });

    // Simulate an active snapshot state on the runner
    (liveManager as unknown as { snapshot: { status: string; benchmarkId: string } }).snapshot.status = "running";
    (liveManager as unknown as { snapshot: { status: string; benchmarkId: string } }).snapshot.benchmarkId = "sakura";

    const controller = new AbortController();
    const res = await app.request("/api/events", { signal: controller.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let received = "";
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !received.includes("event: live:state")) {
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise<{ value: undefined; done: true }>((r) => setTimeout(() => r({ value: undefined, done: true }), 400)),
      ]);
      if (value) received += decoder.decode(value, { stream: true });
      if (done) break;
    }
    controller.abort();
    await reader.cancel().catch(() => {});

    expect(received).toContain("event: build");
    expect(received).toContain("data: test-build-123");
    expect(received).toContain("retry: 1500");
    expect(received).toContain("event: live:state");
    expect(received).toContain('"benchmarkId":"sakura"');
  });
});
