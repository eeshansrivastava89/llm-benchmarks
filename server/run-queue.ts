import { randomInt, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { isInteractive, maxPlanJobs, previousLocalModels, runCount, type ModelRef, type RunConfig } from "../src/lib/run-config.ts";
import type { BenchmarkRecord, RunMetadata } from "../src/lib/types.ts";
import type { LiveRunManager, LiveRunSnapshot, StartRunRequest } from "./pi-rpc-runner.ts";
import { inputHash, resolveContext, revise, skills, starters, type Profile } from "./profiles.ts";

const id = z.string().min(1).max(512);
const planSchema: z.ZodType<RunConfig> = z.object({
  name: z.string().trim().min(1).max(100),
  models: z.array(z.object({ provider: id, modelId: id }).strict()).min(1),
  profiles: z.array(z.object({ id, version: z.number().int().positive() }).strict()).min(1),
  benchmarks: z.array(id).min(1), repeats: z.number().int().positive(),
  shuffle: z.boolean(),
}).strict();

export type Attempt = {
  id: string; runId?: string; startedAt: number; endedAt?: number;
  status: "running" | "completed" | "incomplete" | "failed" | "interrupted";
};
export type Job = {
  model: ModelRef; profile: number; task: number; repeat: number; attempts: Attempt[];
};
export type Plan = {
  id: string; name: string; createdAt: number; repeats: number; shuffle: boolean;
  interactive?: boolean;
  // Completed executions only. Each row follows the immutable job order.
  history?: { attempts: Attempt[][] }[];
  profiles: Profile[];
  tasks: { benchmark: BenchmarkRecord; hash: string; contexts: ReturnType<typeof resolveContext>[] }[];
  jobs: Job[]; status: "ready" | "running" | "pausing" | "paused" | "finished"; notice?: string;
};
type Library = { profiles: Profile[]; plans: Plan[] };
export type RunLibrary = Library & { skills: typeof skills };
type Dependencies = {
  live: LiveRunManager;
  onChange?: () => void;
  benchmarks: () => Promise<BenchmarkRecord[]>;
  runs: () => Promise<RunMetadata[]>;
  resolveModel: (model: ModelRef, refresh?: boolean) => Promise<Omit<StartRunRequest, "benchmark" | "attemptId" | "experiment">>;
};

function finished(job: Job) {
  const last = job.attempts.at(-1);
  return last?.status === "completed" || last?.status === "incomplete";
}

function distinctModels(jobs: Job[]) {
  return [...new Map(jobs.map(j => [JSON.stringify(j.model), j.model])).values()];
}

function buildPlan(data: RunConfig, library: Library, available: BenchmarkRecord[]): Plan {
  const { name, models, repeats, shuffle } = data;
  if (runCount(data) > maxPlanJobs)
    throw new Error("Split this queue into plans of up to 1,000 runs.");
  for (const list of [models.map(m => JSON.stringify(m)), data.profiles.map(p => JSON.stringify(p)), data.benchmarks]) {
    if (new Set(list).size !== list.length) throw new Error("Remove duplicate selections.");
  }
  const profiles = data.profiles.map(ref => {
    const profile = library.profiles.find(p => p.id === ref.id && p.version === ref.version);
    if (!profile) throw new Error("Unknown profile revision.");
    return profile;
  });
  const tasks = data.benchmarks.map(key => {
    const task = available.find(b => b.id === key);
    if (!task) throw new Error("Unknown benchmark.");
    const { id, title, description, prompt } = task;
    return { benchmark: { id, title, description, prompt }, hash: inputHash(task), contexts: profiles.map(p => resolveContext(p, id)) };
  });
  const jobs: Job[] = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    tasks.forEach((_, task) => {
      const block = models.flatMap(model => profiles.map((_, profile) =>
        ({ model, task, profile, repeat, attempts: [] })));
      if (shuffle) {
        for (let i = block.length - 1; i > 0; i--) {
          const j = randomInt(i + 1);
          [block[i], block[j]] = [block[j], block[i]];
        }
      }
      jobs.push(...block);
    });
  }
  return { id: randomUUID(), createdAt: Date.now(), name, repeats, shuffle, profiles, tasks, jobs, status: "ready" };
}

// One local server owns the queue. Commit every transition before starting another paid request.
export class RunQueue {
  private readonly path: string;
  private readonly deps: Dependencies;
  private readonly library: Library;
  private active?: Plan;
  private stopping?: Promise<unknown>;
  private stopRequested = false;
  private recovery?: Promise<void>;
  private closed = false;

  constructor(rootDir: string, deps: Dependencies) {
    this.deps = deps;
    const dir = join(rootDir, ".bench-runtime", "experiments");
    this.path = join(dir, "library.json");
    this.library = existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : { profiles: starters.slice(), plans: [] };
    if (this.library.plans.some(p => ["running", "pausing"].includes(p.status))) {
      this.recovery = this.recover();
      this.recovery.catch(() => {}); // Surface recovery errors through the API.
    }
  }

  private save() {
    const temp = this.path + ".tmp";
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify(this.library), { mode: 0o600, flush: true });
    renameSync(temp, this.path);
    this.deps.onChange?.();
  }

  private async recover() {
    const runs = await this.deps.runs();
    for (const plan of this.library.plans) {
      if (plan.status !== "running" && plan.status !== "pausing") continue;
      for (const job of plan.jobs) {
        const a = job.attempts.at(-1);
        if (a?.status !== "running") continue;
        const run = runs.find(r => (r.queueAttemptId ?? r.experiment?.attemptId) === a.id);
        a.runId = run?.runId ?? a.runId;
        a.status = run?.status === "completed" ? "completed" : "interrupted";
        if (run?.completedAt) a.endedAt = Date.parse(run.completedAt);
      }
      plan.status = plan.jobs.every(finished) ? "finished" : "paused";
      plan.notice = "Server restarted. Completed attempts were preserved. Resume retries any interrupted run.";
    }
    this.save();
  }

  get interactive() { return this.active?.interactive === true; }
  get pending() {
    const plan = this.active;
    if (!plan) return [];
    return plan.jobs.flatMap((job, index) => {
      if (finished(job) || job.attempts.at(-1)?.status === "running") return [];
      const task = plan.tasks[job.task].benchmark;
      return [{ id: plan.id + "-" + index, ...job.model, benchmarkId: task.id, benchmarkTitle: task.title }];
    });
  }

  get currentId() { return this.active?.id; }
  get busy() { return !!this.active; }

  async read(): Promise<RunLibrary> {
    await this.recovery;
    return { ...this.library, skills };
  }

  async edit(raw: unknown) {
    await this.recovery;
    const profile = revise(this.library.profiles, raw);
    this.library.profiles.push(profile);
    try { this.save(); } catch (error) { this.library.profiles.pop(); throw error; }
    return profile;
  }

  async create(raw: unknown, action: "start" | "save" = "save") {
    await this.recovery;
    const config = planSchema.parse(raw);
    const plan = buildPlan(config, this.library, await this.deps.benchmarks());
    if (action === "start") {
      // The default single-model sweep retains steering, follow-ups and gallery publishing.
      plan.interactive = isInteractive(config);
      if (this.active) {
        if (!plan.interactive || !this.interactive || this.active.status !== "running") {
          throw new Error("Finish or pause the active queue first.");
        }
        // Appending a new ordinary submission extends the same ordered job list.
        const current = this.active;
        await this.deps.resolveModel(config.models[0]);
        if (this.active !== current || current.status !== "running") throw new Error("Queue changed. Submit again.");
        if (current.jobs.length + plan.jobs.length > maxPlanJobs) throw new Error("Queue is full.");
        const offset = current.tasks.length;
        current.tasks.push(...plan.tasks);
        current.jobs.push(...plan.jobs.map(j => ({ ...j, task: j.task + offset })));
        try { this.save(); } catch (error) {
          current.tasks.length = offset;
          current.jobs.length -= plan.jobs.length;
          throw error;
        }
        return current;
      }
      this.checkIdle();
    } else {
      const previous = previousLocalModels(await this.deps.runs());
      for (const model of distinctModels(plan.jobs)) {
        if (!previous.some(p => p.provider === model.provider && p.modelId === model.modelId)) {
          await this.deps.resolveModel(model);
        }
      }
    }
    this.store(plan);
    if (action === "start") await this.start(plan.id);
    return plan;
  }

  private store(plan: Plan) {
    this.library.plans.unshift(plan);
    try { this.save(); } catch (error) { this.library.plans.shift(); throw error; }
    return plan;
  }

  async remove(id: string) {
    await this.recovery;
    const plans = this.library.plans;
    const index = plans.findIndex(p => p.id === id);
    if (index < 0) return "missing";
    if (this.currentId === id || ["running", "pausing"].includes(plans[index].status)) return "active";

    // Run files keep their experiment stamps, including the private export boundary.
    const [plan] = plans.splice(index, 1);
    try { this.save(); } catch (error) { plans.splice(index, 0, plan); throw error; }
    return "removed";
  }

  duplicate(id: string) {
    const source = this.library.plans.find(p => p.id === id);
    if (!source) throw new Error("Unknown plan.");
    return this.store({
      ...source, history: undefined, id: randomUUID(), createdAt: Date.now(), name: source.name + " (copy)",
      jobs: source.jobs.map(job => ({ ...job, attempts: [] })), status: "ready", notice: undefined,
    });
  }

  private checkIdle() {
    const live = this.deps.live;
    if (this.closed || this.busy || (live.isBusy() && live.getSnapshot().status !== "settled")) {
      throw new Error("Wait for the active run to finish.");
    }
  }

  start(id: string, again?: number) {
    const plan = this.library.plans.find(p => p.id === id);
    if (!plan) throw new Error("Unknown plan.");
    this.checkIdle();
    if (again !== undefined) {
      // Require the execution number the user saw so a delayed request cannot replay twice.
      if (plan.interactive || plan.status !== "finished" || again !== (plan.history?.length ?? 0) + 1)
        throw new Error("Execution changed. Refresh the plan before running again.");
      (plan.history ??= []).push({ attempts: plan.jobs.map(job => job.attempts) });
      for (const job of plan.jobs) job.attempts = [];
    } else if (!["ready", "paused"].includes(plan.status)) {
      throw new Error("Select a saved or paused plan.");
    }
    this.active = plan;
    this.stopRequested = false;
    plan.status = "running";
    delete plan.notice;
    // Resolve the HTTP request as soon as the first Pi session is ready.
    return new Promise<void>(ready => { void this.pump(plan, ready); });
  }

  pause(id: string) {
    if (!this.active || id !== this.active.id) throw new Error("This queue is not running.");
    this.active.status = "pausing";
    this.save();
  }

  async stop(id: string) {
    this.pause(id);
    this.stopRequested = true;
    const live = this.deps.live;
    const snapshot = live.getSnapshot();
    if (snapshot.status === "running") {
      this.stopping ??= live.stopRun();
      await this.stopping;
    }
  }

  shutdown() {
    this.closed = true;
    if (this.active) this.pause(this.active.id);
  }

  private async pump(plan: Plan, ready: () => void) {
    try {
      this.save();
      // Check the whole remaining matrix before charging for a single hosted run.
      const remaining = distinctModels(plan.jobs.filter(j => !finished(j)));
      for (const [i, model] of remaining.entries()) await this.deps.resolveModel(model, i === 0 && !plan.interactive);
      if (this.deps.live.getSnapshot().sessionOpen) {
        const closed = await this.deps.live.closeSession();
        if (closed.cleanupWarning) throw new Error(closed.cleanupWarning);
      }
      for (const job of plan.jobs) {
        if (finished(job)) continue;
        if (plan.status !== "running") break;
        const task = plan.tasks[job.task];
        const profile = plan.profiles[job.profile];
        const context = task.contexts[job.profile];
        if (task.hash !== inputHash(task.benchmark)) throw new Error("Task inputs changed. Restore the original files or save a new plan.");
        const model = await this.deps.resolveModel(job.model);
        if (plan.status !== "running") break;
        const attempt: Attempt = { id: randomUUID(), startedAt: Date.now(), status: "running" };
        job.attempts.push(attempt);
        this.save();
        const stamp = { planId: plan.id, execution: (plan.history?.length ?? 0) + 1, attemptId: attempt.id, repeat: job.repeat, profile: profile.name,
          version: profile.version, contextHash: context.hash, inputHash: task.hash };
        const result = await this.runOne(attempt, {
          ...model, benchmark: task.benchmark, attemptId: attempt.id,
          experiment: plan.interactive ? undefined : { stamp, context: context.text },
        }, ready);
        attempt.endedAt = result.endedAt ?? Date.now();
        if (result.status === "settled") {
          attempt.status = result.hasHtml ? "completed" : "incomplete";
        } else {
          if (this.deps.live.getSnapshot().sessionOpen) await this.deps.live.closeSession({ markCancelled: result.status === "stopped" });
          attempt.status = result.status === "stopped" ? "interrupted" : "failed";
          plan.notice = result.status === "stopped" ? "Stopped. Resume retries this run." : "Pi failed. Inspect Live before retrying.";
          break;
        }
        const last = plan.jobs.at(-1) === job;
        if (this.deps.live.getSnapshot().sessionOpen && (!plan.interactive || !last || plan.status !== "running")) {
          await this.deps.live.closeSession();
        }
        const warning = this.deps.live.getSnapshot().cleanupWarning;
        if (warning) {
          plan.notice = warning;
          break;
        }
        this.save();
      }
    } catch (error) {
      for (const job of plan.jobs) {
        const a = job.attempts.at(-1);
        if (a?.status === "running") { a.status = "failed"; a.endedAt = Date.now(); }
      }
      plan.notice = error instanceof Error ? error.message : "Queue paused.";
    } finally {
      plan.status = plan.jobs.every(finished) ? "finished" : "paused";
      // Ordinary history already lives in Gallery. Only keep its unfinished work here.
      if (plan.interactive && plan.status === "finished") {
        this.library.plans = this.library.plans.filter(p => p !== plan);
      }
      this.active = undefined;
      ready();
      try { this.save(); } catch { plan.notice = "Could not persist the latest progress. Check disk space."; }
    }
  }

  private async runOne(attempt: Attempt, request: StartRunRequest, ready: () => void) {
    const live = this.deps.live;
    let resolve!: (state: LiveRunSnapshot) => void;
    const terminal = new Promise<LiveRunSnapshot>(done => { resolve = done; });
    const observe = (state: LiveRunSnapshot) => {
      if (state.run?.queueAttemptId !== attempt.id) return;
      if (["settled", "failed", "stopped"].includes(state.status)) resolve(state);
    };
    live.on("state", observe);
    try {
      const state = await live.startRun(request);
      attempt.runId = state.runId ?? undefined;
      ready();
      observe(state);
      if (this.stopRequested && state.status === "running") this.stopping ??= live.stopRun();
      return await terminal;
    } finally {
      live.off("state", observe);
      const stopping = this.stopping;
      this.stopping = undefined;
      await stopping;
    }
  }
}
