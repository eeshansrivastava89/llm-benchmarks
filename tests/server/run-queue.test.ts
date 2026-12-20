import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp, type ServerDeps } from "../../server/app.ts";
import { RunQueue } from "../../server/run-queue.ts";
import { createEmptyLiveSnapshot, type LiveRunManager, type StartRunRequest } from "../../server/pi-rpc-runner.ts";
import { resolveContext, starters } from "../../server/profiles.ts";
import { combinations, profileName, runCount } from "../../src/lib/run-config.ts";
import { generateStaticExport } from "../../src/lib/export.ts";
import { prepareRun } from "../../src/lib/prompt-prep.ts";
import type { RunMetadata } from "../../src/lib/types.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const task = { id: "sakura", title: "Sakura", description: "Test", prompt: "Original task" };
const input = {
  name: "Pilot", models: [{ provider: "mock", modelId: "alpha" }],
  profiles: ["A", "B", "C"].map(id => ({ id, version: 1 })),
  benchmarks: ["sakura"], repeats: 1, shuffle: false,
};

class FakeLive extends EventEmitter {
  state = createEmptyLiveSnapshot();
  calls: StartRunRequest[] = [];
  closes = 0;
  isBusy() { return this.state.sessionOpen; }
  getSnapshot() { return this.state; }

  async startRun(request: StartRunRequest) {
    if (this.isBusy()) throw new Error("Overlapping sessions");
    this.calls.push(request);
    const runId = "run-" + this.calls.length;
    const run = { runId, queueAttemptId: request.attemptId, experiment: request.experiment?.stamp } as RunMetadata;
    this.state = { ...createEmptyLiveSnapshot(), status: "running", sessionOpen: true, runId, run };
    this.emit("state", this.state);
    return this.state;
  }
  settle(status: "settled" | "stopped" | "failed" = "settled", hasHtml = true) {
    this.state = { ...this.state, status, hasHtml };
    this.emit("state", this.state);
  }
  async stopRun() { this.settle("stopped"); return this.closeSession(); }
  async closeSession() {
    await new Promise(resolve => setTimeout(resolve, 2));
    this.closes++;
    this.state = { ...this.state, sessionOpen: false };
    this.emit("state", this.state);
    return this.state;
  }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "visual-experiments-"));
  dirs.push(root);
  const manager = new FakeLive();
  const live = manager as unknown as LiveRunManager;
  const deps = {
    live, benchmarks: async () => [task, { ...task, id: "ridgecrest" }],
    runs: async (): Promise<RunMetadata[]> => [],
    resolveModel: async ({ provider, modelId }: { provider: string; modelId: string }) => ({
      provider, model: { provider, id: modelId, hiddenCredential: "never-store-this" },
      modelRuntime: { getAuth: async () => null },
    }),
  };
  return { root, manager, deps, queue: new RunQueue(root, deps) };
}
const wait = (fn: () => boolean) => vi.waitFor(() => expect(fn()).toBe(true), { timeout: 2000, interval: 10 });

describe("Unified run queue", () => {
  const ordinary = { ...input, profiles: input.profiles.slice(0, 1) };

  it("counts order choices per benchmark and repeat, including only models and profiles", async () => {
    const { queue } = await fixture();
    const sweep = { ...ordinary, benchmarks: ["sakura", "ridgecrest"], repeats: 3 };
    expect(runCount(sweep)).toBe(6);
    expect(combinations(sweep)).toBe(1);
    const models = [...input.models, { provider: "mock", modelId: "beta" }];
    expect(combinations({ ...sweep, models })).toBe(2);
    expect(combinations(input)).toBe(3);
    const comparison = { ...sweep, models, profiles: input.profiles };
    const plan = await queue.create(comparison);
    expect(plan.jobs.filter(j => j.task === 0 && j.repeat === 1)).toHaveLength(combinations(comparison));
    expect(plan.jobs).toHaveLength(runCount(comparison));
  });

  it("appends across models, serializes ordinary jobs and leaves the final session open for follow-ups", async () => {
    const { queue, manager } = await fixture();
    const plan = await queue.create({ ...ordinary, benchmarks: ["sakura", "ridgecrest"] }, "start");
    expect(plan.interactive).toBe(true);
    expect(queue.pending.map(j => j.benchmarkId)).toEqual(["ridgecrest"]);
    const second = await queue.create({ ...ordinary, models: [{ provider: "mock", modelId: "beta" }] }, "start");
    expect(second.id).toBe(plan.id);
    expect(queue.pending.map(j => j.modelId)).toEqual(["alpha", "beta"]);
    await expect(queue.create(input, "start")).rejects.toThrow("pause");
    for (let i = 1; i <= 3; i++) {
      await wait(() => manager.calls.length === i);
      expect(manager.closes).toBe(i - 1);
      expect(manager.calls[i - 1].experiment).toBeUndefined();
      manager.settle();
    }
    await wait(() => !queue.busy);
    expect(manager.state.sessionOpen).toBe(true);
    expect(queue.pending).toEqual([]);
    expect((await queue.read()).plans).toHaveLength(0);
    const study = await queue.create(input, "start");
    expect(manager.closes).toBe(3);
    expect(manager.calls[3].experiment?.stamp.profile).toBe(starters[0].name);
    await queue.stop(study.id);
    await wait(() => !queue.busy);
  });

  it("deletes only idle plans and persists the change through restart", async () => {
    const { root, deps, manager, queue } = await fixture();
    const keep = await queue.create(input);
    const done = await queue.create(ordinary);
    const draft = queue.duplicate(done.id);
    const profiles = (await queue.read()).profiles;
    await queue.start(done.id);
    expect(await queue.remove(done.id)).toBe("active");
    expect(await queue.remove(draft.id)).toBe("removed");
    queue.pause(done.id);
    expect(await queue.remove(done.id)).toBe("active");
    manager.settle();
    await wait(() => !queue.busy);
    expect(done.status).toBe("finished");
    expect(await queue.remove(done.id)).toBe("removed");
    const restored = new RunQueue(root, deps);
    expect(await restored.read()).toMatchObject({ plans: [keep], profiles });
    expect(() => restored.start(done.id)).toThrow("Unknown plan");
  });

  it("replays the frozen order under one plan, rejects stale clicks and resumes only the new execution", async () => {
    const { root, deps, manager, queue } = await fixture();
    const p = await queue.create(ordinary);
    await queue.start(p.id);
    manager.settle();
    await wait(() => !queue.busy);
    const first = p.jobs[0].attempts[0];
    expect(() => queue.start(p.id)).toThrow();
    expect(() => queue.start(p.id, 99)).toThrow();
    await queue.start(p.id, 1);
    expect(p.history?.[0].attempts[0][0]).toEqual(first);
    expect(manager.calls[1].experiment?.stamp.execution).toBe(2);
    expect(manager.calls[1].experiment?.stamp.contextHash).toBe(manager.calls[0].experiment?.stamp.contextHash);
    await queue.stop(p.id);
    await wait(() => !queue.busy);
    const restored = new RunQueue(root, deps);
    await restored.start(p.id);
    expect(manager.calls[2].experiment?.stamp.execution).toBe(2);
    manager.settle();
    await wait(() => !restored.busy);
    const saved = (await restored.read()).plans[0];
    expect(saved.history?.[0].attempts[0][0]).toEqual(first);
    expect(saved.jobs[0].attempts.map(a => a.status)).toEqual(["interrupted", "completed"]);
    expect(() => restored.start(p.id, 1)).toThrow();
    expect(restored.duplicate(p.id).history).toBeUndefined();
  });

  it("restores unfinished interactive work, skips completed jobs and pauses without spending", async () => {
    const { queue, manager, root, deps } = await fixture();
    const plan = await queue.create({ ...ordinary, benchmarks: ["sakura", "ridgecrest"] }, "start");
    const next = new FakeLive();
    const recovered = new RunQueue(root, { ...deps, live: next as unknown as LiveRunManager,
      runs: async () => [{ ...manager.state.run!, status: "completed" }] });
    expect((await recovered.read()).plans[0].status).toBe("paused");
    expect(next.calls).toHaveLength(0);
    await recovered.start(plan.id);
    expect(next.calls[0].benchmark.id).toBe("ridgecrest");
    expect(next.calls[0].experiment).toBeUndefined();
    next.settle();
    await wait(() => !recovered.busy);
    expect(next.state.sessionOpen).toBe(true);
  });

  it("does not allow a controlled run to become interactive when only the baseline is selected", async () => {
    const { queue, manager } = await fixture();
    const saved = await queue.create(ordinary);
    await queue.start(saved.id);
    expect(manager.calls[0].experiment?.stamp.planId).toBe(saved.id);
    expect(manager.calls[0].experiment?.context).toBe("");
    manager.settle();
    await wait(() => !queue.busy);
    expect(manager.state.sessionOpen).toBe(false);
    const repeated = await queue.create({ ...ordinary, repeats: 2 }, "start");
    expect(manager.calls[1].experiment?.stamp.planId).toBe(repeated.id);
    await queue.stop(repeated.id);
    await wait(() => !queue.busy);
  });

  it("shows the new skills label for frozen v1 runs without renaming custom revisions", () => {
    expect(profileName("C · Selected context", 1)).toBe(starters[2].name);
    expect(profileName("C · Selected context", 2)).toBe("C · Selected context");
    expect(profileName("Custom profile", 1)).toBe("Custom profile");
  });

  it("locks baseline, versions edits and resolves only applicable skills", async () => {
    const { queue, root } = await fixture();
    expect(resolveContext(starters[0], "ridgecrest").text).toBe("");
    expect(resolveContext(starters[2], "ridgecrest").skills).toEqual(["data", "sources", "interaction", "layout"]);
    expect(resolveContext(starters[2], "sakura").skills).toEqual(["motion", "layout"]);
    const plan = await queue.create(input);
    await expect(queue.edit(starters[0])).rejects.toThrow("locked");
    await expect(queue.edit({ ...starters[1], skills: ["../../secret"] })).rejects.toThrow("Unknown");
    const updated = await queue.edit({ ...starters[1], instructions: "Some new instructions" });
    expect(updated.version).toBe(2);
    await expect(queue.edit(starters[1])).rejects.toThrow("changed");
    expect(plan.tasks[0].contexts[1].text).toBe(starters[1].instructions);
    const saved = await readFile(join(root, ".bench-runtime/experiments/library.json"), "utf8");
    expect(saved).not.toContain("never-store-this");
    expect(saved).not.toContain("modelRuntime");
  });

  it("freezes a balanced randomized matrix without launching or duplicating a job", async () => {
    const { manager, queue } = await fixture();
    const plan = await queue.create({ ...input, models: [...input.models, { provider: "mock", modelId: "beta" }],
      benchmarks: ["ridgecrest", "sakura"], repeats: 2, shuffle: true });
    expect(plan.jobs).toHaveLength(24);
    for (let i = 0; i < 4; i++) {
      const block = plan.jobs.slice(i * 6, i * 6 + 6);
      expect(block.every(j => j.task === i % 2 && j.repeat === Math.floor(i / 2) + 1)).toBe(true);
      expect(new Set(block.map(j => j.model.modelId + j.profile)).size).toBe(6);
    }
    const copy = queue.duplicate(plan.id);
    expect(copy.jobs).toEqual(plan.jobs);
    expect(copy.id).not.toBe(plan.id);
    expect(manager.calls).toHaveLength(0);
    await expect(queue.create({ ...input, repeats: 1001 })).rejects.toThrow("Split");
    await expect(queue.create({ ...input, benchmarks: ["sakura", "sakura"] })).rejects.toThrow("duplicate");
    await expect(queue.create({ ...input, profiles: [{ id: "D", version: 1 }] })).rejects.toThrow("Unknown");
  });

  it("serializes sessions, pauses at boundaries, distinguishes missing HTML and retains stop attempts", async () => {
    const { manager, queue } = await fixture();
    const p = await queue.create(input);
    queue.start(p.id);
    expect(() => queue.start(p.id)).toThrow();
    await wait(() => manager.calls.length === 1);
    queue.pause(p.id);
    manager.settle();
    await wait(() => !queue.busy);
    expect(p.status).toBe("paused");
    expect(manager.closes).toBe(1);
    queue.start(p.id);
    await wait(() => manager.calls.length === 2);
    await queue.stop(p.id);
    await wait(() => !queue.busy);
    expect(manager.closes).toBe(2);
    expect(p.jobs[1].attempts[0].status).toBe("interrupted");
    queue.start(p.id);
    await wait(() => manager.calls.length === 3);
    manager.settle("settled", false);
    await wait(() => manager.calls.length === 4);
    manager.settle();
    await wait(() => !queue.busy);
    expect(p.status).toBe("finished");
    expect(manager.closes).toBe(4);
    expect(p.jobs[1].attempts.map(a => a.status)).toEqual(["interrupted", "incomplete"]);
    expect(manager.calls.map(c => c.experiment?.context)).toEqual(["", starters[1].instructions, starters[1].instructions, p.tasks[0].contexts[2].text]);
    expect(manager.calls.every(c => c.benchmark.prompt === task.prompt)).toBe(true);
    expect(manager.listenerCount("state")).toBe(0);
    expect(queue.duplicate(p.id).jobs.every(j => j.attempts.length === 0)).toBe(true);
  });

  it("pauses on failure or uncertain cleanup before allocating another model", async () => {
    const { manager, queue } = await fixture();
    const p = await queue.create(input);
    queue.start(p.id);
    await wait(() => manager.calls.length === 1);
    manager.settle("failed");
    await wait(() => !queue.busy);
    expect(p.jobs[0].attempts[0].status).toBe("failed");
    queue.start(p.id);
    await wait(() => manager.calls.length === 2);
    manager.state.cleanupWarning = "Check unload";
    manager.settle();
    await wait(() => !queue.busy);
    expect(p.notice).toBe("Check unload");
    expect(p.jobs[0].attempts[1].status).toBe("completed");
    expect(manager.calls).toHaveLength(2);
  });

  it.each([true, false])("recovers after a restart without auto-spending, completed on disk = %s", async completed => {
    const { manager, queue, root, deps } = await fixture();
    const plan = await queue.create(input);
    queue.start(plan.id);
    await wait(() => manager.calls.length === 1);
    manager.settle();
    await wait(() => manager.calls.length === 2);
    const previous = manager.state.run!;
    const next = new FakeLive();
    const recovered = new RunQueue(root, { ...deps, live: next as unknown as LiveRunManager,
      runs: async () => completed ? [{ ...previous, status: "completed" }] : [] });
    const p = (await recovered.read()).plans[0];
    expect(p.status).toBe("paused");
    expect(p.jobs[0].attempts[0].status).toBe("completed");
    expect(p.jobs[1].attempts[0].status).toBe(completed ? "completed" : "interrupted");
    expect(next.calls).toHaveLength(0);
    recovered.start(p.id);
    await wait(() => next.calls.length === 1);
    expect(next.calls[0].experiment?.stamp.profile).toBe(starters[completed ? 2 : 1].name);
    await recovered.stop(p.id);
    await wait(() => !recovered.busy);
  });

  it("can plan from local history but preflights every model before dispatching cloud work", async () => {
    const { root, manager, deps } = await fixture();
    const offline = { provider: "omlx", modelId: "previous-model" };
    const queue = new RunQueue(root, {
      ...deps,
      runs: async () => [{ status: "completed", model: { id: offline.modelId }, runner: {
        actualRunner: "Pi", modelSource: "omlx",
      } } as RunMetadata],
      resolveModel: async model => {
        if (model.provider === offline.provider) throw new Error("Offline");
        return deps.resolveModel(model);
      },
    });
    const p = await queue.create({ ...input, models: [...input.models, offline] });
    queue.start(p.id);
    await wait(() => !queue.busy);
    expect(manager.calls).toHaveLength(0);
    expect(p.status).toBe("paused");
    expect(p.notice).toBe("Offline");
    expect(p.jobs.every(j => j.attempts.length === 0)).toBe(true);
  });

  it("keeps experimental visual runs out of static exports and blocks conflicting Live requests", async () => {
    const { root, manager, deps } = await fixture();
    const benchmarkDirectory = join(root, "benchmarks");
    await mkdir(benchmarkDirectory);
    await writeFile(join(benchmarkDirectory, "sakura.md"), "---\nid: sakura\nkind: visual\ntitle: Sakura\ndescription: Test\n---\n\nOriginal task\n");
    const discoverModelsFn = (async () => ({
      providers: [{ provider: "mock", models: [{ provider: "mock", id: "alpha" }] }],
      modelRuntime: {}, diagnostics: [],
    })) as unknown as ServerDeps["discoverModelsFn"];
    const { app, queue } = createApp({ rootDir: root, liveManager: deps.live, discoverModelsFn });
    const post = (path: string, body: unknown) => app.request("/api/" + path, { method: "POST", body: JSON.stringify(body) });
    const initial = await post("live/start", { provider: "mock", modelId: "alpha", benchmarkIds: ["sakura"] });
    expect(initial.status).toBe(200);
    expect((await initial.json()).live.runId).toBe("run-1");
    expect(manager.calls[0].experiment).toBeUndefined();
    manager.settle();
    await wait(() => !queue.busy);
    const response = await post("plans", input);
    expect(response.status).toBe(200);
    const { id } = await response.json();
    expect((await post("live/start", { id })).status).toBe(200);
    await wait(() => manager.calls.length === 2);
    for (const route of ["start", "continue", "message", "close"]) {
      expect((await post("live/" + route, {})).status).toBe(409);
    }
    const runsRoot = join(root, "runs");
    const savedRun = await prepareRun({ benchmark: task, modelId: "alpha", runsRoot, experiment: manager.calls[1].experiment!.stamp });
    const remove = () => app.request("/api/plans/" + id, { method: "DELETE" });
    expect((await remove()).status).toBe(409);
    const manifest = await generateStaticExport({ runsRoot, benchmarkDirectory, publicExportDirectory: join(root, "out") });
    expect(manifest.runs).toEqual([]);
    expect((await post("live/stop", {})).status).toBe(200);
    await wait(() => !queue.busy);
    expect((await queue.read()).plans[0].status).toBe("paused");
    expect((await app.request("/api/plans/" + id, { method: "DELETE", headers: { Origin: "https://example.org" } })).status).toBe(403);
    expect((await remove()).status).toBe(200);
    expect((await remove()).status).toBe(404);
    expect((await queue.read()).plans).toHaveLength(0);
    expect(JSON.parse(await readFile(savedRun.paths.metadataPath, "utf8")).experiment.planId).toBe(id);
    const after = await generateStaticExport({ runsRoot, benchmarkDirectory, publicExportDirectory: join(root, "out2") });
    expect(after.runs).toEqual([]);
  });
});
