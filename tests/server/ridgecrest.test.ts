import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createApp } from "../../server/app.ts";
import { listVisualBenchmarks } from "../../server/benchmarks-store.ts";
import { generateStaticExport } from "../../src/lib/export.ts";
import { prepareRun } from "../../src/lib/prompt-prep.ts";

it("stages Ridgecrest inputs, previews the local app and omits it from publishing", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "ridgecrest-test-"));
  const benchmarkDirectory = join(import.meta.dirname, "../../benchmarks");
  const runsRoot = join(rootDir, "runs");
  try {
    const benchmarks = await listVisualBenchmarks(benchmarkDirectory);
    const benchmark = benchmarks.find((b) => b.id === "ridgecrest")!;
    expect(benchmark.title).toContain("v2");
    expect(benchmark.prompt).toContain("index.html");
    expect(benchmark.prompt).toContain("30 minutes");
    expect(benchmark.prompt).toContain("M4 and M5");
    const { paths } = await prepareRun({ runsRoot, benchmark, modelId: "fixture" });
    expect((await readdir(paths.runDirectory)).sort()).toEqual([
      "logbook", "metadata.json", "observations.csv", "prompt.md",
    ]);
    expect((await readFile(join(paths.runDirectory, "observations.csv"), "utf8")).trim().split("\n")).toHaveLength(7);
    expect(await readFile(join(paths.runDirectory, "logbook/logbook.css"), "utf8")).toContain("--paper:");
    await writeFile(paths.htmlPath, "<h1>Local only</h1>");
    const { app } = createApp({ rootDir, benchmarkDirectory, runsRoot });
    const { runs, unpublishedCount } = await (await app.request("/api/runs")).json();
    expect(runs).toHaveLength(1);
    expect(unpublishedCount).toBe(0);
    const html = await app.request(runs[0].urls.html);
    expect(await html.text()).toContain("Local only");
    expect(html.headers.get("content-security-policy")).toContain("connect-src 'none'");
    const manifest = await generateStaticExport({
      benchmarkDirectory, runsRoot, publicExportDirectory: join(rootDir, "out"),
    });
    expect(manifest.runs).toEqual([]);
    expect(manifest.benchmarks.map((b) => b.id)).not.toContain("ridgecrest");
    expect(manifest.benchmarks.map((b) => b.id)).toContain("sakura");
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

it("totals a manual Ridgecrest review only for the exact HTML that was graded", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "ridgecrest-review-"));
  try {
    const benchmarkDirectory = join(rootDir, "benchmarks");
    const runsRoot = join(rootDir, "runs");
    const benchmark = (await listVisualBenchmarks(join(import.meta.dirname, "../../benchmarks")))
      .find((b) => b.id === "ridgecrest")!;
    const { paths, run } = await prepareRun({ runsRoot, benchmark, modelId: "fixture" });
    const html = "<h1>Graded app</h1>";
    await writeFile(paths.htmlPath, html);
    const dir = join(benchmarkDirectory, "ridgecrest/evaluator/reviews");
    await mkdir(dir, { recursive: true });
    const file = join(dir, run.runId + ".json");
    const { app } = createApp({ rootDir, benchmarkDirectory, runsRoot });
    const read = async () => (await (await app.request("/api/runs")).json()).runs[0].review;
    expect(await read()).toBeUndefined();
    await writeFile(file, "invalid");
    expect(await read()).toEqual({ state: "invalid" });
    const section = (checks: number[]) => ({ checks, evidence: "Example evidence" });
    const grade = {
      htmlSha256: createHash("sha256").update(html).digest("hex"),
      summary: "Reviewed", disqualified: false,
      sections: {
        Data: section([5, 5, 5, 5, 5, 5]), Research: section([2, 0, 5, 5]),
        Usability: section([5, 5, 5, 5]), Design: section([5, 5, 5]), Reliability: section([5, 5, 5]),
      },
    };
    await writeFile(file, JSON.stringify(grade));
    expect(await read()).toMatchObject({ state: "reviewed", total: 92 });
    const v2 = {
      ...grade, rubricVersion: 2,
      sections: {
        Data: grade.sections.Data, Research: section([5, 5, 5, 5, 5]),
        Usability: grade.sections.Usability, Design: grade.sections.Design, Efficiency: section([2, 5]),
      },
    };
    await writeFile(file, JSON.stringify(v2));
    const result = await read();
    expect(result).toMatchObject({ state: "reviewed", total: 97 });
    expect(result.sections.at(-1)).toMatchObject({ name: "Efficiency", max: 10, points: 7 });
    await writeFile(file, JSON.stringify({ ...grade, rubricVersion: 2 }));
    expect(await read()).toEqual({ state: "invalid" });
    await writeFile(file, JSON.stringify(v2));
    await writeFile(paths.htmlPath, "Edited after grading");
    expect(await read()).toEqual({ state: "changed" });
    grade.sections.Design = section([5, 5, 4]);
    await writeFile(file, JSON.stringify(grade));
    expect(await read()).toEqual({ state: "invalid" });
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
