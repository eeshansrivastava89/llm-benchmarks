import type { Attempt, Plan } from "../../../server/run-queue.ts";
import { profileName, type RunConfig } from "../../../src/lib/run-config.ts";
import { previewFps } from "./utils";
import type { EnrichedRun } from "../api";

export function copyConfig(plan: Plan): RunConfig {
  return {
    name: plan.name.slice(0, 93) + " (copy)",
    models: [...new Map(plan.jobs.map(j => [JSON.stringify(j.model), j.model])).values()],
    profiles: plan.profiles.map(({ id, version }) => ({ id, version })),
    benchmarks: plan.tasks.map(t => t.benchmark.id),
    repeats: plan.repeats, shuffle: plan.shuffle,
  };
}

// The latest execution stays on the jobs. Old single-execution libraries need no rewrite.
export function executions(plan: Plan) {
  const rows = (plan.history ?? []).map(e => e.attempts);
  if (plan.jobs.some(j => j.attempts.length)) rows.push(plan.jobs.map(j => j.attempts));
  return rows.map((attempts, i) => {
    const latest = attempts.map(a => a.at(-1));
    const completed = latest.filter(a => a?.status === "completed").length;
    const incomplete = latest.filter(a => a?.status === "incomplete").length;
    const all = attempts.flat();
    const started = all[0]?.startedAt;
    const ended = all.at(-1)?.endedAt;
    return { number: i + 1, attempts, started, ended, completed, incomplete,
      remaining: plan.jobs.length - completed - incomplete,
      retries: all.length - latest.filter(Boolean).length,
      status: i === rows.length - 1 ? plan.status : "finished" as const };
  });
}

export function planProgress(plan: Plan) {
  const latest = plan.jobs.map(j => j.attempts.at(-1)?.status);
  const pending = (i: number) => latest[i] !== "completed" && latest[i] !== "incomplete";
  const index = latest.findIndex((_, i) => pending(i));
  const job = plan.jobs[index];
  const next = plan.jobs.find((_, i) => i > index && pending(i));
  const profile = (j: typeof job) => {
    const p = plan.profiles[j.profile];
    return profileName(p.name, p.version);
  };
  const incomplete = latest.filter(s => s === "incomplete").length;
  const count = plan.jobs.length;
  if (!job) return { title: "Plan finished", detail: `${count - incomplete} of ${count} complete` + (incomplete ? ` · ${incomplete} without HTML` : "") };
  const position = `Run ${index + 1} of ${count}`;
  const title = `${position} · ${profile(job)}`;
  if (plan.status === "paused") return { title: "Plan paused", detail: plan.notice || `Resume at ${title}` };
  if (plan.status === "pausing") return { title, detail: "Pausing after this run" };
  const detail = next ? "Next · " + [
    next.task !== job.task && plan.tasks[next.task].benchmark.title,
    next.model.modelId !== job.model.modelId && next.model.modelId,
    next.model.provider !== job.model.provider && next.model.provider,
    profile(next), next.repeat !== job.repeat && `Repeat ${next.repeat}`,
  ].filter(Boolean).join(" · ") : "Final run";
  return { title, detail };
}

type Execution = ReturnType<typeof executions>[number];

export function describe(values: (number | undefined)[]) {
  const xs = values.filter((x): x is number => x != null && Number.isFinite(x)).sort((a,b) => a-b);
  const n = xs.length;
  if (!n) return { n, mean: undefined, median: undefined, sd: undefined };
  const mean = xs.reduce((a,b) => a+b, 0) / n;
  const median = (xs[Math.floor((n-1)/2)] + xs[Math.floor(n/2)]) / 2;
  const sd = n > 1 ? Math.sqrt(xs.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (n - 1)) : undefined;
  return { n, mean, median, sd };
}

function observation(plan: Plan, execution: Execution, job: number, attempt: Attempt, index: number, run?: EnrichedRun) {
  const j = plan.jobs[job];
  const task = plan.tasks[j.task];
  const p = plan.profiles[j.profile];
  const runner = run?.runner;
  const tokens = runner?.tokenMetrics;
  const review = run?.review?.state === "reviewed" ? run.review : undefined;
  const elapsedMs = attempt.endedAt != null ? attempt.endedAt - attempt.startedAt : undefined;
  const output = tokens?.generatedTokens;
  const settings = {
    contextWindow: runner?.modelConfig?.contextWindow, reasoning: runner?.modelConfig?.reasoning,
    quantization: runner?.modelConfig?.quantization, output: runner?.settingsControl?.output,
    thinking: runner?.settingsControl?.thinking, harness: runner?.harnessVersion,
  };
  const profile = profileName(p.name, p.version);
  const variant = JSON.stringify([settings, review?.rubricVersion]);
  const key = JSON.stringify([j.task, j.model.provider, j.model.modelId, j.profile, variant]);
  return {
    key, variant, run, data: {
      planId: plan.id, plan: plan.name, shuffled: plan.shuffle, execution: execution.number, position: job + 1,
      benchmark: task.benchmark.id, task: task.benchmark.title, provider: j.model.provider, model: j.model.modelId,
      profile, profileId: p.id, version: p.version, inputHash: task.hash, contextHash: task.contexts[j.profile].hash,
      ...settings, repeat: j.repeat, attempt: index + 1, attemptId: attempt.id, status: attempt.status,
      finalAttempt: index === execution.attempts[job].length - 1, runId: attempt.runId,
      startedAt: new Date(attempt.startedAt).toISOString(), endedAt: attempt.endedAt ? new Date(attempt.endedAt).toISOString() : undefined,
      elapsedMs, firstHtmlMs: runner?.firstHtmlMs, generatedTokens: output,
      inputTokens: tokens?.inputTokens, cacheReadTokens: tokens?.cacheReadTokens, cacheWriteTokens: tokens?.cacheWriteTokens,
      // End-to-end throughput includes tool time and capture, never presented as model decode speed.
      outputPerSecond: output != null && elapsedMs && elapsedMs > 0 ? output * 1000 / elapsedMs : undefined,
      fps: previewFps(run),
      review: run?.review?.state, rubric: review?.rubricVersion, score: review?.total, disqualified: review?.disqualified,
      sections: review && Object.fromEntries(review.sections.map(s => [s.name, s.points])),
    },
  };
}

type Row = ReturnType<typeof observation>;
const metrics = ["score", "elapsedMs", "generatedTokens", "inputTokens", "cacheReadTokens", "cacheWriteTokens", "firstHtmlMs", "outputPerSecond", "fps"] as const;
function summarize(rows: Row[]) {
  const final = rows.filter(r => r.data.finalAttempt && r.data.status !== "running");
  const completed = final.filter(r => r.data.status === "completed");
  const stats = Object.fromEntries(metrics.map(m => [m, describe(completed.map(r => r.data[m]))])) as
    Record<typeof metrics[number], ReturnType<typeof describe>>;
  const outcome = rows.find(r => r.data.finalAttempt)!;
  return { key: outcome.key, rows, sample: outcome.data, completed: completed.length, total: final.length,
    retries: rows.filter(r => !r.data.finalAttempt).length, stats };
}

export function planReport(plan: Plan, runs: EnrichedRun[], filter = 0) {
  const byId = new Map(runs.map(r => [r.runId, r]));
  const byAttempt = new Map(runs.filter(r => r.queueAttemptId).map(r => [r.queueAttemptId, r]));
  const groups = new Map<string, Row[]>();
  const variants = new Map<string, Set<string>>();
  const rows: Row[] = [];
  for (const e of executions(plan)) {
    if (filter && e.number !== filter) continue;
    e.attempts.forEach((attempts, job) => {
      const samples = attempts.map((a, index) => observation(plan, e, job, a, index,
        byAttempt.get(a.id) ?? (a.runId ? byId.get(a.runId) : undefined)));
      // A failed attempt may lack a review or model metadata. Keep it under its final outcome.
      const outcome = samples.at(-1);
      if (!outcome) return;
      rows.push(...samples);
      if (!groups.has(outcome.key)) groups.set(outcome.key, []);
      groups.get(outcome.key)!.push(...samples);
      const { provider, model, profileId, benchmark } = outcome.data;
      const cell = JSON.stringify([provider, model, profileId, benchmark]);
      if (!variants.has(cell)) variants.set(cell, new Set());
      variants.get(cell)!.add(outcome.variant);
    });
  }
  return { rows, groups: [...groups.values()].map(summarize).sort((a,b) => {
    const x = a.sample, y = b.sample;
    return x.task.localeCompare(y.task) || x.model.localeCompare(y.model) || x.profile.localeCompare(y.profile);
  }), mixed: [...variants.values()].some(set => set.size > 1) };
}

export type Report = ReturnType<typeof planReport>;

function csvCell(value: unknown) {
  let s = typeof value === "object" && value ? JSON.stringify(value) : String(value ?? "");
  if (typeof value === "string" && /^\s*[=+\-@]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

// Allowlist the research data. Never serialize an EnrichedRun, raw trace or local absolute path.
export function reportFile(report: Report, format: "csv" | "json") {
  const attempts = report.rows.map(r => r.data);
  const summaries = report.groups.map(({ sample, stats, completed, total, retries, rows }) => ({
    benchmark: sample.benchmark, model: sample.model, provider: sample.provider, profile: sample.profile,
    version: sample.version, rubric: sample.rubric, completed, total, retries, stats,
    attempts: rows.map(r => r.data.attemptId),
  }));
  if (format === "json") return JSON.stringify({ attempts, summaries }, null, 2);
  const columns = [...new Set(attempts.flatMap(a => Object.keys(a)))];
  return [columns.map(csvCell).join(","), ...attempts.map(a => columns.map(k => csvCell(a[k as keyof typeof a])).join(","))].join("\r\n");
}
