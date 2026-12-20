import { describe, expect, it } from "vitest";
import type { Attempt, Plan } from "../../server/run-queue.ts";
import type { EnrichedRun } from "../../ui/src/api.ts";
import { copyConfig, describe as stats, executions, planProgress, planReport, reportFile } from "../../ui/src/lib/plan-report.ts";

function attempt(id: string, elapsed: number, status: Attempt["status"] = "completed"): Attempt {
  return { id, runId: id, startedAt: 1000, endedAt: 1000 + elapsed, status };
}
function plan(): Plan {
  return {
    id: "study", name: '=test, "private"', createdAt: 1000, repeats: 1, shuffle: false,
    profiles: [{ id: "A", name: "Baseline", version: 1, instructions: "", skills: [] }],
    tasks: [{ benchmark: { id: "sakura", title: "Sakura", description: "", prompt: "do not export" },
      hash: "input", contexts: [{ text: "do not export", hash: "context", skills: [] }] }],
    jobs: [{ task: 0, model: { modelId: "alpha", provider: "fixture" }, profile: 0, repeat: 1,
      attempts: [attempt("failed", 90000, "failed"), attempt("second", 3000)] }],
    status: "finished", history: [{ attempts: [[attempt("first", 1000)]] }],
  };
}
function run(id: string, tokens?: number, rubric?: 1 | 2): EnrichedRun {
  return {
    runId: id, runDirectory: "/private/something", runner: { tokenMetrics: { generatedTokens: tokens } },
    review: rubric && { state: "reviewed", rubricVersion: rubric, sections: [], total: 80 },
  } as EnrichedRun;
}

describe("Plans research data", () => {
  it("shows the active profile, next job, pause and final counts without counting retries", () => {
    const p = plan();
    p.profiles.push({ ...p.profiles[0], id: "C", name: "C · Selected context" });
    p.jobs.push({ ...p.jobs[0], profile: 1, attempts: [] });
    p.jobs[0].attempts[1].status = "running";
    p.status = "running";
    expect(planProgress(p)).toEqual({ title: "Run 1 of 2 · Baseline", detail: "Next · C · Guidelines + Skills" });
    p.status = "pausing";
    expect(planProgress(p).detail).toMatch(/Pausing/);
    p.status = "paused";
    expect(planProgress(p).title).toBe("Plan paused");
    p.status = "running";
    p.jobs[0].attempts[1].status = "incomplete";
    expect(planProgress(p)).toEqual({ title: "Run 2 of 2 · C · Guidelines + Skills", detail: "Final run" });
    p.jobs[1].attempts.push(attempt("last", 5));
    p.status = "finished";
    expect(planProgress(p)).toEqual({ title: "Plan finished", detail: "1 of 2 complete · 1 without HTML" });
  });

  it("uses one outcome per execution and job, excluding retries from all means", () => {
    const p = plan();
    const report = planReport(p, [run("first", 100), run("second"), run("failed", 200)]);
    expect(report.rows).toHaveLength(3);
    const group = report.groups[0];
    expect(group).toMatchObject({ completed: 2, total: 2, retries: 1 });
    expect(group.stats.elapsedMs).toEqual({ n: 2, mean: 2000, median: 2000, sd: Math.sqrt(2e6) });
    expect(group.stats.generatedTokens).toMatchObject({ n: 1, mean: 100, sd: undefined });
    expect(group.stats.score.n).toBe(0);
    expect(stats([1, 0, 5]).median).toBe(1);
    expect(planReport(p, [], 1).rows).toHaveLength(1);
    expect(executions(p)[1].retries).toBe(1);
    expect(copyConfig(p).models).toEqual([p.jobs[0].model]);
  });
  it("distinguishes incomplete outcomes, missing results and active jobs", () => {
    const p = plan();
    p.jobs[0].attempts = [attempt("no-html", 400, "incomplete")];
    expect(planReport(p, []).groups[0]).toMatchObject({ total: 2, completed: 1 });
    p.jobs[0].attempts = [attempt("ongoing", 20, "running")];
    expect(planReport(p, []).groups[0].total).toBe(1);
    p.jobs[0].attempts = [];
    p.status = "ready";
    delete p.history;
    expect(executions(p)).toEqual([]);
  });
  it("keeps different rubrics and recorded model settings apart", () => {
    const p = plan();
    // Leave the failed, unreviewed retry in the same cell as its final graded attempt.
    const first = run("first", 10, 1);
    const second = run("second", 10, 2);
    expect(planReport(p, [first, second]).groups).toHaveLength(2);
    const other = run("second", 10, 1);
    other.runner!.modelConfig = { quantization: "Q4" };
    expect(planReport(p, [first, other]).mixed).toBe(true);
  });
  it("exports attempts without raw prompts, paths or spreadsheet formulas", () => {
    const r = planReport(plan(), [run("first", 100)]);
    const csv = reportFile(r, "csv");
    const json = reportFile(r, "json");
    expect(csv).toContain('"' + "'=test, " + '""private"""');
    expect(csv.split("\r\n")).toHaveLength(4);
    expect(JSON.parse(json).summaries[0].stats.generatedTokens.mean).toBe(100);
    expect(csv + json).not.toMatch(/do not export|\/private\//);
  });
});
