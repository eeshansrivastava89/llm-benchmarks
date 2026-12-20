import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { chmod, copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { backendIdentity, isBackendKey } from "../src/lib/backend-labels.ts";
import { captureSingleRunMedia } from "../src/lib/capture-media.ts";
import { prepareRun } from "../src/lib/prompt-prep.ts";
import { markRunFailed, readRunMetadata, updateRunMetadata } from "../src/lib/runs.ts";
import type { BenchmarkRecord, RunIsolationMetadata, RunMetadata } from "../src/lib/types.ts";
import { prepareLocalModelLifecycle } from "../src/local-lifecycle.mjs";
import { inspectPiSessionOutcome } from "../src/pi-session-outcome.mjs";
import {
  assertWriteConfinementAvailable,
  createWriteConfinementLaunch,
  writeConfinementMetadata,
} from "../src/write-confinement.mjs";

const DIAGNOSTIC_STAGING_DIR = ".bench-session";
const MAX_THINKING_BODY_CHARS = 2400;
const WRITE_BOUNDARY_PROMPT =
  "Write durable benchmark outputs only in the current run directory. The operating-system policy blocks persistent writes elsewhere; host reads, installed tools, IPC, and network access remain available.";

export interface LiveToolImage {
  url: string;
  mimeType: string;
}

export type LiveStep =
  | { id: string; turn: number; kind: "user"; body: string; at: number }
  | { id: string; turn: number; kind: "thinking"; summary: string; body: string; chars: number; streaming?: boolean; at: number }
  | { id: string; turn: number; kind: "text"; body: string; streaming?: boolean; at: number }
  | {
      id: string;
      turn: number;
      kind: "tool";
      toolCallId: string;
      tool: string;
      label: string;
      detail: string;
      output: string;
      images?: LiveToolImage[];
      status: "streaming" | "running" | "done" | "error";
      writesHtml: boolean;
      argChars?: number;
      durationMs?: number;
      at: number;
    }
  | { id: string; turn: number; kind: "system"; tone: "good" | "accent" | "warn" | "bad"; body: string; at: number };

export type LiveRunStatus = "idle" | "starting" | "running" | "capturing" | "settled" | "stopped" | "failed";

export interface QueuedRunJob {
  id: string;
  provider: string;
  modelId: string;
  benchmarkId: string;
  benchmarkTitle: string;
}

export interface LiveRunSnapshot {
  cleanupWarning?: string;
  sessionId: string | null;
  status: LiveRunStatus;
  sessionOpen: boolean;
  provider: string | null;
  modelId: string | null;
  benchmarkId: string | null;
  benchmarkTitle: string | null;
  runId: string | null;
  runRelDir: string | null;
  hasHtml: boolean;
  previewRevision: number;
  turn: number;
  tokens: number;
  generatedTokens?: number;
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  firstHtmlMs?: number;
  startedAt: number | null;
  endedAt: number | null;
  lastEventAt: number | null;
  activity: string | null;
  error: string | null;
  steps: LiveStep[];
  queue: QueuedRunJob[];
  run: RunMetadata | null;
}

export interface StartRunRequest {
  provider: string;
  model: {
    provider: string;
    id: string;
    name?: string;
    api?: string;
    baseUrl?: string;
    contextWindow?: number;
    input?: string[];
    reasoning?: boolean;
    localDiscovery?: boolean;
    localModelPolicy?: { output: "server" | "pi"; thinking: "server" | "pi" };
    backend?: { location?: string; status?: string };
    [key: string]: unknown;
  };
  modelRuntime: {
    extensionProviders?: Set<string>;
    getAuth: (model: unknown, opts?: { signal?: AbortSignal }) => Promise<{ auth?: { apiKey?: string; baseUrl?: string }; env?: Record<string, string> } | null>;
  };
  benchmark: BenchmarkRecord;
  attemptId: string;
  experiment?: { stamp: NonNullable<RunMetadata["experiment"]>; context: string };
}

export interface LiveRunnerOptions {
  rootDir: string;
  runsRoot: string;
  env?: NodeJS.ProcessEnv;
  piCliPath?: string;
  captureSingleRun?: typeof captureSingleRunMedia;
  onRunsChanged?: () => void;
}

interface ActiveProcessContext {
  child: ChildProcess;
  confinementCleanup: () => Promise<void>;
  lifecycleCleanup: () => Promise<unknown>;
  stagingDirectory: string;
  destinationDirectory: string;
  runDirectory: string;
  paths: {
    runDirectory: string;
    promptPath: string;
    commandPath: string;
    htmlPath: string;
    metadataPath: string;
    previewPath: string;
    supabaseConfigPath: string;
  };
  htmlMtime?: number;
  reqSeq: number;
  closed: boolean;
}

/**
 * Strict LF-only JSONL byte-stream parser (per Pi docs/rpc.md: never use
 * Node's readline, which splits on U+2028/U+2029 inside JSON strings).
 */
export function createLfLineSplitter(onLine: (line: string) => void): (chunk: Buffer) => void {
  let buffer: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    let offset = 0;
    for (let i = 0; i < buffer.length; i++) {
      if (buffer[i] === 0x0a) {
        let end = i;
        if (end > offset && buffer[end - 1] === 0x0d) end--;
        const line = buffer.subarray(offset, end).toString("utf8");
        if (line.length > 0) onLine(line);
        offset = i + 1;
      }
    }
    buffer = offset === 0 ? buffer : Buffer.from(buffer.subarray(offset));
  };
}

export class LiveRunManager extends EventEmitter {
  private readonly rootDir: string;
  private readonly runsRoot: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly piCliPath: string;
  private readonly captureSingleRun: typeof captureSingleRunMedia;
  private readonly onRunsChanged?: () => void;

  private active: ActiveProcessContext | null = null;
  private snapshot: LiveRunSnapshot;
  private trace = new LiveTraceTracker();
  private pendingImageWrites = new Set<Promise<void>>();
  private lastDeltaEmit = 0;
  private settling = false;
  private launching = false;

  constructor(options: LiveRunnerOptions) {
    super();
    this.rootDir = resolve(options.rootDir);
    this.runsRoot = resolve(options.runsRoot);
    this.env = options.env ?? process.env;
    this.piCliPath =
      options.piCliPath ??
      resolve(this.rootDir, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
    this.captureSingleRun = options.captureSingleRun ?? captureSingleRunMedia;
    this.onRunsChanged = options.onRunsChanged;
    this.snapshot = createEmptyLiveSnapshot();
  }

  getSnapshot(): LiveRunSnapshot {
    return {
      ...this.snapshot,
      steps: [...this.snapshot.steps],
    };
  }

  isBusy() {
    return this.launching || this.settling || !!this.active || this.snapshot.sessionOpen ||
      ["starting", "running", "capturing"].includes(this.snapshot.status);
  }

  // The queue owns ordering, persistence and handoff. This process runs exactly one job.
  async startRun(request: StartRunRequest): Promise<LiveRunSnapshot> {
    if (this.isBusy()) throw new Error("The previous Pi session has not closed.");
    this.launching = true;
    try {
      await this.launchJob(request);
      return this.getSnapshot();
    } finally {
      this.launching = false;
    }
  }

  async continueRun(input: {
    runDirectory: string;
    model: StartRunRequest["model"];
    modelRuntime: StartRunRequest["modelRuntime"];
  }): Promise<LiveRunSnapshot> {
    if (this.snapshot.status === "running" || this.snapshot.status === "capturing" || this.snapshot.status === "starting") {
      throw new Error("Wait for or stop the currently running benchmark before opening another session.");
    }
    if (this.active) {
      await this.closeSession();
    }
    const runDir = resolve(input.runDirectory);
    const meta = JSON.parse(await readFile(join(runDir, "metadata.json"), "utf8")) as RunMetadata;
    if (meta.experiment) throw new Error("Plan outputs are frozen. Use Run again in Plans.");
    const htmlExists = await fileExists(join(runDir, "index.html"));
    await this.spawnRpcForDirectory({
      model: input.model,
      modelRuntime: input.modelRuntime,
      benchmark: meta.benchmark,
      run: meta,
      paths: {
        runDirectory: runDir,
        promptPath: join(runDir, "prompt.md"),
        commandPath: join(runDir, "command.txt"),
        htmlPath: join(runDir, "index.html"),
        metadataPath: join(runDir, "metadata.json"),
        previewPath: join(runDir, "preview.png"),
        supabaseConfigPath: join(runDir, "supabase.json"),
      },
      initialPrompt: null,
      hasHtml: htmlExists,
    });
    return this.getSnapshot();
  }

  async sendMessage(message: string): Promise<LiveRunSnapshot> {
    const trimmed = message.trim();
    if (!trimmed) throw new Error("Message cannot be empty.");
    if (!this.active || this.active.closed) {
      throw new Error("No active Pi RPC session is open. Start a run or open a completed run with 'Continue with follow-up'.");
    }

    this.pushStep({
      id: `user-${Date.now()}`,
      turn: this.snapshot.turn + 1,
      kind: "user",
      body: trimmed,
      at: Date.now(),
    });

    if (this.snapshot.status === "running") {
      this.snapshot.lastEventAt = Date.now();
      this.sendRpcCommand({ type: "steer", message: trimmed });
    } else {
      this.snapshot.status = "running";
      this.snapshot.error = null;
      this.snapshot.lastEventAt = Date.now();
      this.snapshot.activity = "Waiting for model…";
      this.trace.clearAssistantOutcome();
      this.sendRpcCommand({ type: "prompt", message: trimmed });
    }
    this.emitState();
    return this.getSnapshot();
  }

  async stopRun(): Promise<LiveRunSnapshot> {
    if (!this.active || this.active.closed) {
      this.snapshot.status = "stopped";
      this.emitState();
      return this.getSnapshot();
    }
    try {
      this.sendRpcCommand({ type: "abort" });
    } catch {
      // ignore broken pipe
    }
    this.trace.finalizeStreaming(this.snapshot, { aborted: true });
    this.pushStep({
      id: `sys-stop-${Date.now()}`,
      turn: this.snapshot.turn,
      kind: "system",
      tone: "warn",
      body: "Stop requested — aborting Pi session.",
      at: Date.now(),
    });
    this.snapshot.status = "stopped";
    this.snapshot.endedAt = Date.now();
    this.snapshot.activity = null;
    this.emitState();

    await this.closeSession({ markCancelled: true });
    return this.getSnapshot();
  }

  async closeSession(options: { markCancelled?: boolean } = {}): Promise<LiveRunSnapshot> {
    const ctx = this.active;
    if (!ctx) {
      this.snapshot.sessionOpen = false;
      this.emitState();
      return this.getSnapshot();
    }
    this.active = null;
    ctx.closed = true;

    await shutdownChild(ctx.child);
    await retainDiagnostics(ctx.stagingDirectory, ctx.destinationDirectory).catch(() => {});
    await ctx.confinementCleanup().catch(() => {});
    const cleanup = await ctx.lifecycleCleanup().catch(() => ({ status: "failed" }));
    const unsafe = cleanup && typeof cleanup === "object" && "status" in cleanup &&
      (cleanup.status === "failed" || cleanup.status === "skipped");
    if (unsafe) this.snapshot.cleanupWarning = "Local unload could not be verified. Check memory before resuming.";

    if (options.markCancelled) {
      const ts = new Date().toISOString();
      await updateRunMetadata(ctx.paths as Parameters<typeof updateRunMetadata>[0], {
        status: "cancelled",
        updatedAt: ts,
        cancelledAt: ts,
        runner: recordedRunner(this.snapshot),
      }).catch(() => {});
      this.onRunsChanged?.();
    }

    this.snapshot.sessionOpen = false;
    this.snapshot.activity = null;
    this.pushStep({
      id: `sys-close-${Date.now()}`,
      turn: this.snapshot.turn,
      kind: "system",
      tone: unsafe ? "warn" : "good",
      body: this.snapshot.cleanupWarning ?? "Closed Pi RPC session and released local runtime resources.",
      at: Date.now(),
    });
    this.emitState();
    await this.persistTrace().catch(() => {});
    return this.getSnapshot();
  }

  async dispose(): Promise<void> {
    if (this.active) {
      await this.closeSession();
    }
  }

  private async launchJob(job: StartRunRequest): Promise<void> {
    const modelMeta = modelMetadataFor(job.model);
    const prepared = await prepareRun({
      runsRoot: this.runsRoot,
      benchmark: job.benchmark,
      kind: "visual",
      modelId: job.model.id,
      baseUrl: job.model.baseUrl,
      ...modelMeta,
      experiment: job.experiment?.stamp,
      queueAttemptId: job.attemptId,
    });
    this.onRunsChanged?.();

    await this.spawnRpcForDirectory({
      model: job.model,
      modelRuntime: job.modelRuntime,
      benchmark: job.benchmark,
      run: prepared.run,
      paths: prepared.paths,
      initialPrompt: prepared.prompt,
      context: job.experiment?.context,
      hasHtml: false,
    });
  }

  private async spawnRpcForDirectory(input: {
    model: StartRunRequest["model"];
    modelRuntime: StartRunRequest["modelRuntime"];
    benchmark: BenchmarkRecord;
    run: RunMetadata;
    paths: ActiveProcessContext["paths"];
    initialPrompt: string | null;
    context?: string;
    hasHtml: boolean;
  }): Promise<void> {
    this.trace.reset();
    this.settling = false;

    const now = Date.now();
    const runRelDir = relative(this.rootDir, input.paths.runDirectory).split(sep).join("/");
    this.snapshot = {
      sessionId: `${input.run.benchmark.id}/${input.run.runId}`,
      status: input.initialPrompt ? "starting" : "settled",
      sessionOpen: true,
      provider: input.model.provider,
      modelId: input.model.id,
      benchmarkId: input.benchmark.id,
      benchmarkTitle: input.benchmark.title,
      runId: input.run.runId,
      runRelDir,
      hasHtml: input.hasHtml,
      previewRevision: input.hasHtml ? 1 : 0,
      turn: 0,
      tokens: input.run.runner?.tokenMetrics?.totalTokens ?? 0,
      generatedTokens: input.run.runner?.tokenMetrics?.generatedTokens,
      inputTokens: input.run.runner?.tokenMetrics?.inputTokens,
      cacheReadTokens: input.run.runner?.tokenMetrics?.cacheReadTokens,
      cacheWriteTokens: input.run.runner?.tokenMetrics?.cacheWriteTokens,
      firstHtmlMs: input.run.runner?.firstHtmlMs,
      startedAt: now,
      endedAt: input.initialPrompt ? null : now,
      lastEventAt: now,
      activity: input.initialPrompt ? "Starting Pi RPC…" : null,
      error: null,
      steps: [],
      queue: [],
      run: input.run,
    };
    this.emitState();

    let confinementCleanup: () => Promise<void> = async () => {};
    let lifecycleCleanup: () => Promise<unknown> = async () => {};

    try {
      const confinementRuntime = await assertWriteConfinementAvailable({
        repositoryRoot: this.rootDir,
        env: this.env,
      });
      const connection = await resolveConnection(input.modelRuntime, input.model);
      const lifecycle = await prepareLocalModelLifecycle(input.model, connection, {});
      if (lifecycle) {
        lifecycleCleanup = () => lifecycle.cleanup();
        if (input.run.experiment && lifecycle.warning) {
          throw new Error("Could not check local model status before launch. Check the provider and retry.");
        }
      }

      const stagingDirectory = join(input.paths.runDirectory, DIAGNOSTIC_STAGING_DIR);
      const destinationDirectory = join(
        this.rootDir,
        ".bench-runtime",
        "interactive-sessions",
        input.run.benchmark.id,
        input.run.model.slug,
        input.run.runId,
      );
      await mkdir(stagingDirectory, { recursive: true, mode: 0o700 });

      const localExtensionPath = fileURLToPath(new URL("../src/pi-extensions/local-models.mjs", import.meta.url));
      // Pi accepts a prompt file. Keep user instructions out of process listings.
      const contextPath = join(stagingDirectory, "context.md");
      if (input.context) await writeFile(contextPath, input.context, { mode: 0o600, flag: "wx" });
      const piArgs = [
        this.piCliPath,
        "--mode",
        "rpc",
        "--no-extensions",
        ...(input.model.localDiscovery ? ["--extension", localExtensionPath] : []),
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-approve",
        "--tools",
        "read,bash,edit,write",
        "--session-dir",
        stagingDirectory,
        "--append-system-prompt",
        WRITE_BOUNDARY_PROMPT,
        ...(input.context ? ["--append-system-prompt", contextPath] : []),
        "--provider",
        input.model.provider,
        "--model",
        input.model.id,
        "--name",
        `Bench: ${input.benchmark.title}`,
      ];

      const isExt = input.modelRuntime?.extensionProviders?.has(input.model.provider) === true;
      const launch = await createWriteConfinementLaunch(process.execPath, piArgs, {
        runDirectory: input.paths.runDirectory,
        hiddenDirectories: [
          ...(input.run.experiment ? [join(this.rootDir, ".bench-runtime")] : []),
          ...(input.benchmark.id === "ridgecrest"
          ? [
              fileURLToPath(new URL("../benchmarks/ridgecrest/evaluator", import.meta.url)),
              // Mask the original standalone answer key on the Mac as well.
              ...(process.platform === "darwin" ? [join(homedir(), "Downloads", "Ridgecrest-Benchmark", "evaluator")] : []),
            ]
          : []),
        ],
        env: { ...this.env, ...connection?.env },
        localModel: input.model.localDiscovery || isExt
          ? { model: input.model, auth: connection?.auth }
          : undefined,
        platform: confinementRuntime.platform,
        runtime: confinementRuntime.runtime,
        executable: confinementRuntime.executable,
      });
      confinementCleanup = launch.cleanup;

      this.snapshot.run = await updateRunMetadata(input.paths as Parameters<typeof updateRunMetadata>[0], {
        runner: {
          ...input.run.runner,
          mode: "external",
          actualRunner: "Pi",
          ...(input.run.experiment && { modelConfig: {
            contextWindow: input.model.contextWindow,
            reasoning: input.model.reasoning,
            quantization: typeof input.model.quantization === "string" ? input.model.quantization : undefined,
          } }),
          ...(input.model.localModelPolicy ? { settingsControl: input.model.localModelPolicy } : {}),
          isolation: writeConfinementMetadata(launch.runtime, "private-bench-runtime") as RunIsolationMetadata,
        },
      });

      const child = spawn(launch.command, launch.args, {
        cwd: launch.runDirectory,
        env: launch.env,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const ctx: ActiveProcessContext = {
        child,
        confinementCleanup,
        lifecycleCleanup,
        stagingDirectory,
        destinationDirectory,
        runDirectory: input.paths.runDirectory,
        paths: input.paths,
        reqSeq: 0,
        closed: false,
      };
      this.active = ctx;

      const stderrChunks: string[] = [];
      child.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        if (stderrChunks.length < 30) stderrChunks.push(text);
      });

      const onLine = createLfLineSplitter((line) => this.handleRpcLine(ctx, line));
      child.stdout?.on("data", onLine);

      child.once("error", async (err) => {
        if (ctx.closed) return;
        await this.failActiveRun(ctx, `Failed to start Pi RPC: ${err.message}`);
      });

      child.once("close", async (code) => {
        if (ctx.closed) return;
        const stderr = stderrChunks.join("").trim();
        if (this.snapshot.status === "running" || this.snapshot.status === "starting") {
          await this.failActiveRun(
            ctx,
            stderr
              ? `Pi exited unexpectedly (code ${code ?? "null"}): ${stderr.slice(0, 300)}`
              : `Pi exited unexpectedly with status ${code ?? "null"}.`,
          );
        }
      });

      if (input.initialPrompt) {
        this.snapshot.status = "running";
        this.snapshot.lastEventAt = Date.now();
        this.snapshot.activity = "Waiting for model…";
        this.sendRpcCommand({ type: "prompt", message: input.initialPrompt });
      } else {
        this.pushStep({
          id: `sys-ready-${Date.now()}`,
          turn: 0,
          kind: "system",
          tone: "good",
          body: `Loaded ${input.run.model.id} (${input.run.runId}) — ready for follow-up prompt.`,
          at: Date.now(),
        });
      }
      this.emitState();
    } catch (error) {
      await confinementCleanup().catch(() => {});
      await lifecycleCleanup().catch(() => {});
      const message = error instanceof Error ? error.message : String(error);
      this.snapshot.status = "failed";
      this.snapshot.sessionOpen = false;
      this.snapshot.activity = null;
      this.snapshot.error = message;
      this.snapshot.endedAt = Date.now();
      this.pushStep({
        id: `sys-err-${Date.now()}`,
        turn: this.snapshot.turn,
        kind: "system",
        tone: "bad",
        body: message,
        at: Date.now(),
      });
      await markRunFailed(input.paths as Parameters<typeof markRunFailed>[0], error).catch(() => {});
      this.onRunsChanged?.();
      this.emitState();
    }
  }

  private sendRpcCommand(payload: Record<string, unknown>): void {
    if (!this.active || this.active.closed || !this.active.child.stdin?.writable) {
      throw new Error("Pi RPC stdin is not writable.");
    }
    const id = `req-${++this.active.reqSeq}`;
    const line = `${JSON.stringify({ id, ...payload })}\n`;
    this.active.child.stdin.write(line, "utf8");
  }

  private handleRpcLine(ctx: ActiveProcessContext, rawLine: string): void {
    if (ctx.closed) return;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(rawLine) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(record.type ?? "");

    if (type === "extension_ui_request") {
      // Never stall headless RPC on extension UI prompts.
      const id = record.id;
      if (typeof id === "string" && ctx.child.stdin?.writable) {
        ctx.child.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id, cancelled: true })}\n`);
      }
      return;
    }

    if (type === "response") {
      if (record.success === false) {
        const err = String(record.error ?? "Pi RPC command failed");
        this.pushStep({
          id: `sys-rpc-err-${Date.now()}`,
          turn: this.snapshot.turn,
          kind: "system",
          tone: "bad",
          body: err,
          at: Date.now(),
        });
        if (record.command === "prompt") {
          void this.failActiveRun(ctx, err);
        } else {
          this.emitState();
        }
      }
      return;
    }

    if (type === "agent_settled") {
      this.snapshot.lastEventAt = Date.now();
      const aborted = Boolean(record.aborted);
      void this.handleAgentSettled(ctx, aborted).catch(error => {
        if (!ctx.closed) return this.failActiveRun(ctx, error instanceof Error ? error.message : "Pi settlement failed.");
      });
      return;
    }

    const result = this.trace.applyEvent(this.snapshot, record);
    // Agents often assemble the self-contained app with a shell script.
    // Check only at tool boundaries and preserve iframe state across unrelated calls.
    if (type === "tool_execution_end" && (this.snapshot.benchmarkId === "ridgecrest" || this.snapshot.run?.experiment)) {
      const html = lstatSync(ctx.paths.htmlPath, { throwIfNoEntry: false });
      if (html?.isFile() && html.size && html.mtimeMs !== ctx.htmlMtime) {
        ctx.htmlMtime = html.mtimeMs;
        if (!result.previewUpdated) {
          this.snapshot.hasHtml = true;
          this.snapshot.previewRevision++;
          result.previewUpdated = true;
          result.emit = "immediate";
        }
      }
    }
    if (result.previewUpdated) {
      if (this.snapshot.startedAt && ctx.htmlMtime) this.snapshot.firstHtmlMs ??= Math.max(0, Date.now() - this.snapshot.startedAt);
      this.emit("preview", { revision: this.snapshot.previewRevision });
    }
    if (result.toolImages && result.toolImages.images.length > 0) {
      const { toolCallId, step, images } = result.toolImages;
      const runTag = this.snapshot.runId ?? this.snapshot.sessionId ?? "live";
      const writeJob = persistToolImages(this.rootDir, `${runTag}-${toolCallId}`, images)
        .then((saved) => {
          if (saved.length > 0) {
            step.images = saved;
            this.emitState();
          }
        })
        .catch(() => {})
        .finally(() => {
          this.pendingImageWrites.delete(writeJob);
        });
      this.pendingImageWrites.add(writeJob);
    }
    if (result.emit === "immediate") {
      this.emitState();
    } else if (result.emit === "throttled") {
      this.emitThrottledState();
    }
  }

  private async handleAgentSettled(ctx: ActiveProcessContext, aborted: boolean): Promise<void> {
    if (ctx.closed || this.settling) return;
    this.settling = true;

    try {
      if (aborted) {
        this.trace.finalizeStreaming(this.snapshot, { aborted: true });
        this.snapshot.status = "stopped";
        this.snapshot.endedAt = Date.now();
        this.snapshot.activity = null;
        this.emitState();
        return;
      }

      // Check session outcome truthfully (never trust exit code / settled alone if model errored).
      const outcome = await inspectPiSessionOutcome(ctx.stagingDirectory);
      if (this.trace.lastAssistantStopReason === "error" || outcome.status === "failed") {
        const outcomeReason = "reason" in outcome ? outcome.reason : undefined;
        const reason = this.trace.lastAssistantError || outcomeReason || "Model returned an error.";
        await this.failActiveRun(ctx, reason);
        return;
      }

      if (ctx.closed) return;
      const htmlExists = await fileExists(ctx.paths.htmlPath);
      this.snapshot.hasHtml = htmlExists;
      if (htmlExists) {
        this.snapshot.previewRevision++;
        this.emit("preview", { revision: this.snapshot.previewRevision });
      }

      const nowIso = new Date().toISOString();
      const updated = await updateRunMetadata(ctx.paths as Parameters<typeof updateRunMetadata>[0], {
        status: htmlExists ? "completed" : "prepared",
        updatedAt: nowIso,
        ...(htmlExists ? { completedAt: nowIso } : {}),
        runner: recordedRunner(this.snapshot),
      });
      this.snapshot.run = updated;

      if (htmlExists) {
        this.snapshot.status = "capturing";
        this.snapshot.activity = "Capturing snapshot & measuring FPS…";
        this.emitState();
        try {
          const captureResult = await this.captureSingleRun({
            runsRoot: this.runsRoot,
            runDirectory: ctx.runDirectory,
            force: true,
          });
          this.snapshot.run = captureResult.runs.find((r) => resolve(r.runDirectory) === resolve(ctx.runDirectory)) ?? updated;
          const fps =
            this.snapshot.run?.capture?.preview?.quality?.measuredFps ??
            this.snapshot.run?.capture?.video?.quality?.measuredFps;
          this.pushStep({
            id: `cap-ok-${Date.now()}`,
            turn: this.snapshot.turn,
            kind: "system",
            tone: "good",
            body: `Captured preview.png${fps ? ` (${fps} fps)` : ""} · Gallery updated live.`,
            at: Date.now(),
          });
        } catch (error) {
          this.pushStep({
            id: `cap-err-${Date.now()}`,
            turn: this.snapshot.turn,
            kind: "system",
            tone: "warn",
            body: `Media capture warning: ${error instanceof Error ? error.message : String(error)}`,
            at: Date.now(),
          });
        }
      }

      if (ctx.closed) return;
      this.snapshot.status = "settled";
      this.snapshot.endedAt = Date.now();
      this.snapshot.activity = null;
      if (this.pendingImageWrites.size > 0) {
        await Promise.allSettled([...this.pendingImageWrites]);
      }
      this.onRunsChanged?.();
      await this.persistTrace().catch(() => {});
      this.emitState();

    } finally {
      this.settling = false;
    }
  }

  private async failActiveRun(ctx: ActiveProcessContext, reason: string): Promise<void> {
    this.trace.finalizeStreaming(this.snapshot, { aborted: true });
    this.snapshot.status = "failed";
    this.snapshot.error = reason;
    this.snapshot.endedAt = Date.now();
    this.snapshot.activity = null;
    this.pushStep({
      id: `fail-${Date.now()}`,
      turn: this.snapshot.turn,
      kind: "system",
      tone: "bad",
      body: reason,
      at: Date.now(),
    });
    await updateRunMetadata(ctx.paths as Parameters<typeof updateRunMetadata>[0], {
      runner: recordedRunner(this.snapshot),
    }).catch(() => {});
    await markRunFailed(ctx.paths as Parameters<typeof markRunFailed>[0], new Error(reason)).catch(() => {});
    this.onRunsChanged?.();
    await this.closeSession();
  }

  private pushStep(step: LiveStep): void {
    pushSnapshotStep(this.snapshot, step);
  }

  private emitThrottledState(): void {
    const now = Date.now();
    if (now - this.lastDeltaEmit < 90) return;
    this.lastDeltaEmit = now;
    this.emitState();
  }

  private emitState(): void {
    this.emit("state", this.getSnapshot());
  }

  private async persistTrace(): Promise<void> {
    if (!this.snapshot.runId || !this.snapshot.benchmarkId) return;
    const dir = join(this.rootDir, ".bench-runtime", "live-runs");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `${this.snapshot.benchmarkId}__${this.snapshot.runId}.json`);
    await writeFile(file, `${JSON.stringify(this.getSnapshot(), null, 2)}\n`, { mode: 0o600 });
  }
}

export interface TraceEventResult {
  emit: "none" | "throttled" | "immediate";
  previewUpdated?: boolean;
  toolImages?: {
    toolCallId: string;
    step: Extract<LiveStep, { kind: "tool" }>;
    images: ExtractedToolImage[];
  };
}

interface PartialToolCallShape {
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}

export class LiveTraceTracker {
  private streamBlocks = new Map<number, LiveStep>();
  private pendingThinking = new Map<number, Extract<LiveStep, { kind: "thinking" }>>();
  private toolByCallId = new Map<string, Extract<LiveStep, { kind: "tool" }>>();
  lastAssistantStopReason: string | null = null;
  lastAssistantError: string | null = null;

  reset(): void {
    this.streamBlocks.clear();
    this.pendingThinking.clear();
    this.toolByCallId.clear();
    this.clearAssistantOutcome();
  }

  clearAssistantOutcome(): void {
    this.lastAssistantStopReason = null;
    this.lastAssistantError = null;
  }

  finalizeStreaming(snapshot: LiveRunSnapshot, options: { aborted?: boolean } = {}): boolean {
    let changed = false;
    for (const step of snapshot.steps) {
      if ((step.kind === "thinking" || step.kind === "text") && step.streaming) {
        step.streaming = false;
        changed = true;
      } else if (step.kind === "tool" && (step.status === "streaming" || step.status === "running")) {
        step.status = options.aborted ? "error" : "done";
        changed = true;
      }
    }
    this.pendingThinking.clear();
    return changed;
  }

  applyEvent(snapshot: LiveRunSnapshot, record: Record<string, unknown>, now = Date.now()): TraceEventResult {
    const type = String(record.type ?? "");

    if (type === "turn_start") {
      snapshot.turn++;
      snapshot.lastEventAt = now;
      snapshot.activity = "Waiting for model…";
      this.streamBlocks.clear();
      this.pendingThinking.clear();
      return { emit: "immediate" };
    }

    if (type === "message_start") {
      const msg = record.message as { role?: string } | undefined;
      if (msg?.role === "assistant") {
        snapshot.lastEventAt = now;
        snapshot.activity = "Waiting for model…";
        return { emit: "immediate" };
      }
      return { emit: "none" };
    }

    if (type === "message_update") {
      snapshot.lastEventAt = now;
      const usage = extractUsage(record);
      const usageUpdated = updateSnapshotTokens(snapshot, usage);

      const ev = record.assistantMessageEvent as Record<string, unknown> | undefined;
      if (!ev) return { emit: usageUpdated ? "throttled" : "none" };
      const evType = String(ev.type ?? "");
      const idx = Number(ev.contentIndex ?? 0);

      if (evType === "thinking_start") {
        // Defer adding to snapshot.steps until non-whitespace tokens arrive so
        // empty "<think>\n</think>" stubs (e.g. Qwen with thinking off) never
        // leave a blank streaming card on screen.
        const step: Extract<LiveStep, { kind: "thinking" }> = {
          id: `think-${snapshot.turn}-${idx}-${now}`,
          turn: snapshot.turn,
          kind: "thinking",
          summary: "Thinking…",
          body: "",
          chars: 0,
          streaming: true,
          at: now,
        };
        this.pendingThinking.set(idx, step);
        const activityChanged = !snapshot.activity;
        if (activityChanged) snapshot.activity = "Waiting for model…";
        return { emit: activityChanged || usageUpdated ? "immediate" : "none" };
      }

      if (evType === "thinking_delta") {
        const delta = String(ev.delta ?? "");
        const pending = this.pendingThinking.get(idx);
        if (pending) {
          pending.chars += delta.length;
          if (pending.body.length < MAX_THINKING_BODY_CHARS) {
            pending.body += delta.slice(0, MAX_THINKING_BODY_CHARS - pending.body.length);
          }
          if (pending.body.trim().length > 0) {
            this.pendingThinking.delete(idx);
            const firstLine = pending.body.trim().split("\n")[0]?.slice(0, 110);
            if (firstLine) pending.summary = firstLine;
            this.streamBlocks.set(idx, pending);
            pushSnapshotStep(snapshot, pending);
            snapshot.activity = "Thinking…";
            return { emit: "immediate" };
          }
          return { emit: usageUpdated ? "throttled" : "none" };
        }

        let step = this.streamBlocks.get(idx);
        if (!step || step.kind !== "thinking") {
          const fresh: Extract<LiveStep, { kind: "thinking" }> = {
            id: `think-${snapshot.turn}-${idx}-${now}`,
            turn: snapshot.turn,
            kind: "thinking",
            summary: "Thinking…",
            body: delta.slice(0, MAX_THINKING_BODY_CHARS),
            chars: delta.length,
            streaming: true,
            at: now,
          };
          if (fresh.body.trim().length === 0) {
            this.pendingThinking.set(idx, fresh);
            return { emit: usageUpdated ? "throttled" : "none" };
          }
          const firstLine = fresh.body.trim().split("\n")[0]?.slice(0, 110);
          if (firstLine) fresh.summary = firstLine;
          this.streamBlocks.set(idx, fresh);
          pushSnapshotStep(snapshot, fresh);
          snapshot.activity = "Thinking…";
          return { emit: "immediate" };
        }

        step.chars += delta.length;
        if (step.body.length < MAX_THINKING_BODY_CHARS) {
          step.body += delta.slice(0, MAX_THINKING_BODY_CHARS - step.body.length);
        }
        if (step.summary === "Thinking…" || step.body.length <= 140) {
          const firstLine = step.body.trim().split("\n")[0]?.slice(0, 110);
          if (firstLine) step.summary = firstLine;
        }
        snapshot.activity = "Thinking…";
        return { emit: "throttled" };
      }

      if (evType === "thinking_end") {
        const pending = this.pendingThinking.get(idx);
        if (pending) {
          this.pendingThinking.delete(idx);
          const content = String(ev.content ?? pending.body);
          if (content.trim().length === 0) {
            return { emit: usageUpdated ? "throttled" : "none" };
          }
          pending.body = content.slice(0, MAX_THINKING_BODY_CHARS);
          pending.chars = Math.max(content.length, pending.chars);
          pending.summary = content.trim().split("\n")[0]?.slice(0, 110) || "Thought";
          pending.streaming = false;
          this.streamBlocks.set(idx, pending);
          pushSnapshotStep(snapshot, pending);
          return { emit: "immediate" };
        }

        const step = this.streamBlocks.get(idx);
        if (step && step.kind === "thinking") {
          const content = String(ev.content ?? step.body);
          if (content.trim().length === 0) {
            removeSnapshotStep(snapshot, step.id);
            return { emit: "immediate" };
          }
          step.body = content.slice(0, MAX_THINKING_BODY_CHARS);
          step.chars = Math.max(content.length, step.chars);
          step.summary = content.trim().split("\n")[0]?.slice(0, 110) || "Thought";
          step.streaming = false;
          return { emit: "immediate" };
        }
        return { emit: usageUpdated ? "throttled" : "none" };
      }

      if (evType === "text_start") {
        const step: Extract<LiveStep, { kind: "text" }> = {
          id: `text-${snapshot.turn}-${idx}-${now}`,
          turn: snapshot.turn,
          kind: "text",
          body: "",
          streaming: true,
          at: now,
        };
        this.streamBlocks.set(idx, step);
        pushSnapshotStep(snapshot, step);
        snapshot.activity = "Writing response…";
        return { emit: "immediate" };
      }

      if (evType === "text_delta") {
        const delta = String(ev.delta ?? "");
        let step = this.streamBlocks.get(idx);
        if (!step || step.kind !== "text") {
          step = {
            id: `text-${snapshot.turn}-${idx}-${now}`,
            turn: snapshot.turn,
            kind: "text",
            body: "",
            streaming: true,
            at: now,
          };
          this.streamBlocks.set(idx, step);
          pushSnapshotStep(snapshot, step);
        }
        step.body += delta;
        snapshot.activity = "Writing response…";
        return { emit: "throttled" };
      }

      if (evType === "text_end") {
        const step = this.streamBlocks.get(idx);
        if (step && step.kind === "text") {
          const content = String(ev.content ?? step.body);
          if (content.trim().length === 0) {
            removeSnapshotStep(snapshot, step.id);
          } else {
            step.body = content;
            step.streaming = false;
          }
          return { emit: "immediate" };
        }
        return { emit: usageUpdated ? "throttled" : "none" };
      }

      if (evType === "toolcall_start") {
        const tc = extractPartialToolCall(ev, idx);
        const tool = tc?.name || "tool";
        const toolCallId = tc?.id || `stream-${snapshot.turn}-${idx}`;
        const { label, detail, writesHtml } = describeStreamingToolCall(tool, tc?.arguments ?? {}, 0);
        const step: Extract<LiveStep, { kind: "tool" }> = {
          id: `tool-${toolCallId}`,
          turn: snapshot.turn,
          kind: "tool",
          toolCallId,
          tool,
          label,
          detail,
          output: "",
          status: "streaming",
          writesHtml,
          argChars: 0,
          at: now,
        };
        this.streamBlocks.set(idx, step);
        if (tc?.id) this.toolByCallId.set(tc.id, step);
        pushSnapshotStep(snapshot, step);
        snapshot.activity = `Generating ${label}…`;
        return { emit: "immediate" };
      }

      if (evType === "toolcall_delta") {
        const delta = String(ev.delta ?? "");
        const tc = extractPartialToolCall(ev, idx);
        let step = this.streamBlocks.get(idx);
        if (!step || step.kind !== "tool") {
          const tool = tc?.name || "tool";
          const toolCallId = tc?.id || `stream-${snapshot.turn}-${idx}`;
          const { label, detail, writesHtml } = describeStreamingToolCall(tool, tc?.arguments ?? {}, delta.length);
          step = {
            id: `tool-${toolCallId}`,
            turn: snapshot.turn,
            kind: "tool",
            toolCallId,
            tool,
            label,
            detail,
            output: "",
            status: "streaming",
            writesHtml,
            argChars: delta.length,
            at: now,
          };
          this.streamBlocks.set(idx, step);
          if (tc?.id) this.toolByCallId.set(tc.id, step);
          pushSnapshotStep(snapshot, step);
          snapshot.activity = `Generating ${label}…`;
          return { emit: "immediate" };
        }

        if (tc?.id && tc.id !== step.toolCallId) {
          step.toolCallId = tc.id;
          this.toolByCallId.set(tc.id, step);
        }
        if (tc?.name) step.tool = tc.name;
        step.argChars = (step.argChars ?? 0) + delta.length;
        const { label, detail, writesHtml } = describeStreamingToolCall(step.tool, tc?.arguments ?? {}, step.argChars);
        step.label = label;
        step.detail = detail;
        step.writesHtml = writesHtml;
        snapshot.activity = `Generating ${label}…`;
        return { emit: "throttled" };
      }

      if (evType === "toolcall_end") {
        const tc = (ev.toolCall as PartialToolCallShape | undefined) ?? extractPartialToolCall(ev, idx);
        let step = this.streamBlocks.get(idx);
        const tool = tc?.name || (step?.kind === "tool" ? step.tool : "tool");
        const toolCallId = tc?.id || (step?.kind === "tool" ? step.toolCallId : `stream-${snapshot.turn}-${idx}`);
        const { label, detail, writesHtml } = describeToolCall(tool, (tc?.arguments ?? {}) as Record<string, unknown>);
        if (!step || step.kind !== "tool") {
          step = {
            id: `tool-${toolCallId}`,
            turn: snapshot.turn,
            kind: "tool",
            toolCallId,
            tool,
            label,
            detail,
            output: "",
            status: "streaming",
            writesHtml,
            at: now,
          };
          this.streamBlocks.set(idx, step);
          pushSnapshotStep(snapshot, step);
        } else {
          step.toolCallId = toolCallId;
          step.tool = tool;
          step.label = label;
          step.detail = detail;
          step.writesHtml = writesHtml;
        }
        this.toolByCallId.set(toolCallId, step);
        snapshot.activity = `Preparing ${label}…`;
        return { emit: "immediate" };
      }

      return { emit: usageUpdated ? "throttled" : "none" };
    }

    if (type === "message_end") {
      const msg = record.message as { role?: string; stopReason?: string; errorMessage?: string; usage?: { totalTokens?: number; output?: number; input?: number; cacheRead?: number; cacheWrite?: number } } | undefined;
      if (msg?.role === "assistant") {
        snapshot.lastEventAt = now;
        let usageUpdated = updateSnapshotTokens(snapshot, msg.usage);
        // Pi reports input (including cache) + output per request. Count output
        // once per completed response, never from streaming partials.
        for (const [field, value] of [
          ["inputTokens", msg.usage?.input], ["cacheReadTokens", msg.usage?.cacheRead], ["cacheWriteTokens", msg.usage?.cacheWrite],
        ] as const) {
          if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
            snapshot[field] = (snapshot[field] ?? 0) + value;
        }
        const output = msg.usage?.output;
        if (typeof output === "number" && Number.isSafeInteger(output) && output > 0) {
          snapshot.generatedTokens = (snapshot.generatedTokens ?? 0) + output;
          usageUpdated = true;
        }
        this.lastAssistantStopReason = msg.stopReason ?? null;
        this.lastAssistantError = msg.errorMessage ?? null;
        let finalized = false;
        for (const step of this.streamBlocks.values()) {
          if ((step.kind === "thinking" || step.kind === "text") && step.streaming) {
            step.streaming = false;
            finalized = true;
          }
        }
        this.pendingThinking.clear();
        return { emit: usageUpdated || finalized ? "immediate" : "none" };
      }
      return { emit: "none" };
    }

    if (type === "tool_execution_start") {
      snapshot.lastEventAt = now;
      const toolCallId = String(record.toolCallId ?? `tc-${now}`);
      const tool = String(record.toolName ?? "tool");
      const args = (record.args ?? {}) as Record<string, unknown>;
      const { label, detail, writesHtml } = describeToolCall(tool, args);
      const existing = this.toolByCallId.get(toolCallId);
      if (existing) {
        existing.tool = tool;
        existing.label = label;
        existing.detail = detail;
        existing.writesHtml = writesHtml;
        existing.status = "running";
        existing.output = "";
        snapshot.activity = `Running ${label}…`;
        return { emit: "immediate" };
      }
      const step: Extract<LiveStep, { kind: "tool" }> = {
        id: `tool-${toolCallId}`,
        turn: snapshot.turn,
        kind: "tool",
        toolCallId,
        tool,
        label,
        detail,
        output: "",
        status: "running",
        writesHtml,
        at: now,
      };
      this.toolByCallId.set(toolCallId, step);
      pushSnapshotStep(snapshot, step);
      snapshot.activity = `Running ${label}…`;
      return { emit: "immediate" };
    }

    if (type === "tool_execution_update") {
      snapshot.lastEventAt = now;
      const toolCallId = String(record.toolCallId ?? "");
      const step = this.toolByCallId.get(toolCallId);
      if (step) {
        step.output = extractToolText(record.partialResult).slice(0, 1200);
        return { emit: "throttled" };
      }
      return { emit: "none" };
    }

    if (type === "tool_execution_end") {
      snapshot.lastEventAt = now;
      const toolCallId = String(record.toolCallId ?? "");
      const step = this.toolByCallId.get(toolCallId);
      if (step) {
        const extracted = extractToolResult(record.result);
        step.output = extracted.text.slice(0, 1200);
        step.status = record.isError ? "error" : "done";
        if (typeof record.durationMs === "number") step.durationMs = Math.round(record.durationMs);
        let previewUpdated = false;
        if (step.writesHtml && !record.isError) {
          snapshot.hasHtml = true;
          snapshot.previewRevision++;
          previewUpdated = true;
        }
        snapshot.activity = "Waiting for model…";
        return {
          emit: "immediate",
          previewUpdated,
          ...(extracted.images.length > 0 ? { toolImages: { toolCallId, step, images: extracted.images } } : {}),
        };
      }
      return { emit: "none" };
    }

    if (type === "auto_retry_start") {
      snapshot.lastEventAt = now;
      snapshot.activity = `Retrying (${record.attempt}/${record.maxAttempts})…`;
      pushSnapshotStep(snapshot, {
        id: `retry-${now}`,
        turn: snapshot.turn,
        kind: "system",
        tone: "warn",
        body: `Retrying (${record.attempt}/${record.maxAttempts}): ${record.errorMessage ?? "provider transient error"}`,
        at: now,
      });
      return { emit: "immediate" };
    }

    return { emit: "none" };
  }
}

function pushSnapshotStep(snapshot: LiveRunSnapshot, step: LiveStep): void {
  snapshot.steps.push(step);
  if (snapshot.steps.length > 400) {
    snapshot.steps.shift();
  }
}

function removeSnapshotStep(snapshot: LiveRunSnapshot, id: string): void {
  const idx = snapshot.steps.findIndex((s) => s.id === id);
  if (idx >= 0) snapshot.steps.splice(idx, 1);
}

function extractUsage(record: Record<string, unknown>): { totalTokens?: number } | undefined {
  const msgUsage = (record.message as { usage?: { totalTokens?: number } } | undefined)?.usage;
  if (msgUsage && typeof msgUsage.totalTokens === "number") return msgUsage;
  const topUsage = record.usage as { totalTokens?: number } | undefined;
  if (topUsage && typeof topUsage.totalTokens === "number") return topUsage;
  const ev = record.assistantMessageEvent as { partial?: { usage?: { totalTokens?: number } } } | undefined;
  return ev?.partial?.usage;
}

function recordedRunner(snapshot: LiveRunSnapshot): RunMetadata["runner"] {
  const runner = snapshot.run?.runner ?? { mode: "external" };
  return {
    ...runner,
    actualRunner: "Pi",
    firstHtmlMs: snapshot.firstHtmlMs ?? runner.firstHtmlMs,
    tokenMetrics: snapshot.tokens > 0 || snapshot.generatedTokens != null ? {
      reported: true,
      totalTokens: snapshot.tokens || undefined,
      inputTokens: snapshot.inputTokens,
      cacheReadTokens: snapshot.cacheReadTokens,
      cacheWriteTokens: snapshot.cacheWriteTokens,
      generatedTokens: snapshot.generatedTokens,
    } : runner.tokenMetrics,
  };
}

function updateSnapshotTokens(snapshot: LiveRunSnapshot, usage: { totalTokens?: number } | undefined): boolean {
  if (typeof usage?.totalTokens === "number" && usage.totalTokens > 0 && usage.totalTokens !== snapshot.tokens) {
    snapshot.tokens = usage.totalTokens;
    return true;
  }
  return false;
}

function extractPartialToolCall(ev: Record<string, unknown>, idx: number): PartialToolCallShape | undefined {
  const partial = ev.partial as { content?: Array<Record<string, unknown>> } | undefined;
  const block = Array.isArray(partial?.content) ? partial.content[idx] : undefined;
  if (!block || typeof block !== "object") return undefined;
  return {
    id: typeof block.id === "string" && block.id ? block.id : undefined,
    name: typeof block.name === "string" && block.name ? block.name : undefined,
    arguments:
      block.arguments && typeof block.arguments === "object"
        ? (block.arguments as Record<string, unknown>)
        : undefined,
  };
}

function describeStreamingToolCall(tool: string, args: Record<string, unknown>, argChars: number) {
  const pathArg = typeof args.path === "string" && args.path.trim() ? args.path.trim() : null;
  let label = tool || "tool";
  let writesHtml = false;
  if ((tool === "write" || tool === "edit" || tool === "read") && pathArg) {
    label = `${tool} ${pathArg}`;
    writesHtml = (tool === "write" || tool === "edit") && pathArg.endsWith("index.html");
  }
  const sizeText = argChars >= 1000 ? `${(argChars / 1000).toFixed(1)}k chars` : `${argChars} chars`;
  const detail = argChars > 0 ? `generating · ${sizeText}` : "generating arguments…";
  return { label, detail, writesHtml };
}

export function createEmptyLiveSnapshot(): LiveRunSnapshot {
  return {
    sessionId: null,
    status: "idle",
    sessionOpen: false,
    provider: null,
    modelId: null,
    benchmarkId: null,
    benchmarkTitle: null,
    runId: null,
    runRelDir: null,
    hasHtml: false,
    previewRevision: 0,
    turn: 0,
    tokens: 0,
    startedAt: null,
    endedAt: null,
    lastEventAt: null,
    activity: null,
    error: null,
    steps: [],
    queue: [],
    run: null,
  };
}

function modelMetadataFor(model: StartRunRequest["model"]) {
  if (model.backend?.location !== "local") {
    return { modelSource: "cloud" as const, backendLabel: model.provider };
  }
  const provider = model.provider.toLowerCase();
  if (isBackendKey(provider)) {
    const identity = backendIdentity(provider);
    return { modelSource: identity.modelSource, backendLabel: identity.label };
  }
  if (provider.includes("mtp")) {
    return { modelSource: "llama-cpp-mtp" as const, backendLabel: backendIdentity("llama-cpp-mtp").label };
  }
  return { modelSource: "llama-cpp" as const, backendLabel: model.provider };
}

async function resolveConnection(
  modelRuntime: StartRunRequest["modelRuntime"],
  model: StartRunRequest["model"],
): Promise<{
  baseUrl?: string;
  apiKey?: string;
  auth?: { apiKey?: string; baseUrl?: string };
  env?: Record<string, string>;
} | null> {
  const isExt = modelRuntime?.extensionProviders?.has(model.provider) === true;
  if (model.backend?.location !== "local" && !isExt) return null;
  const requiresAuth = model.provider === "omlx" || model.localDiscovery || isExt;
  if (!requiresAuth) return { baseUrl: model.baseUrl };
  const res = await modelRuntime.getAuth(model, { signal: AbortSignal.timeout(15_000) });
  return {
    baseUrl: res?.auth?.baseUrl ?? model.baseUrl,
    apiKey: res?.auth?.apiKey,
    ...(model.localDiscovery || isExt ? { auth: res?.auth, env: res?.env } : {}),
  };
}

function describeToolCall(tool: string, args: Record<string, unknown>) {
  if (tool === "write") {
    const p = String(args.path ?? "file");
    const content = String(args.content ?? "");
    return {
      label: `write ${p}`,
      detail: `${content.split("\n").length} lines · ${content.length.toLocaleString()} chars`,
      writesHtml: p.endsWith("index.html"),
    };
  }
  if (tool === "edit") {
    const p = String(args.path ?? "file");
    const edits = Array.isArray(args.edits) ? args.edits.length : 1;
    return {
      label: `edit ${p}`,
      detail: `${edits} replacement${edits === 1 ? "" : "s"}`,
      writesHtml: p.endsWith("index.html"),
    };
  }
  if (tool === "read") {
    const p = String(args.path ?? "file");
    return { label: `read ${p}`, detail: "", writesHtml: false };
  }
  if (tool === "bash") {
    const cmd = String(args.command ?? "").trim();
    const first = cmd.split("\n")[0]?.slice(0, 72) ?? "";
    return {
      label: "bash",
      detail: first + (cmd.includes("\n") ? " …" : ""),
      writesHtml: false,
    };
  }
  return { label: tool, detail: JSON.stringify(args).slice(0, 80), writesHtml: false };
}

export interface ExtractedToolImage {
  data: Buffer;
  mimeType: string;
  ext: string;
}

const MAX_TOOL_IMAGE_BYTES = 20 * 1024 * 1024;

function imageExtensionForMime(mimeType: string): string | null {
  switch (mimeType.toLowerCase().trim()) {
    case "image/png":
      return ".png";
    case "image/jpeg":
    case "image/jpg":
      return ".jpg";
    case "image/webp":
      return ".webp";
    case "image/gif":
      return ".gif";
    default:
      return null;
  }
}

export function extractToolResult(result: unknown): { text: string; images: ExtractedToolImage[] } {
  if (!result || typeof result !== "object") return { text: "", images: [] };
  const content = (result as { content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }> }).content;
  if (!Array.isArray(content)) return { text: "", images: [] };

  const textParts: string[] = [];
  const images: ExtractedToolImage[] = [];

  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "text" && typeof item.text === "string" && item.text.length > 0) {
      textParts.push(item.text);
      continue;
    }
    if (item.type === "image") {
      const mimeType = typeof item.mimeType === "string" ? item.mimeType.toLowerCase().trim() : "";
      const ext = imageExtensionForMime(mimeType);
      const rawData = typeof item.data === "string" ? item.data.replace(/^data:[^;]+;base64,/i, "").trim() : "";
      if (ext && rawData.length > 0) {
        const buf = Buffer.from(rawData, "base64");
        if (buf.length > 0 && buf.length <= MAX_TOOL_IMAGE_BYTES) {
          images.push({ data: buf, mimeType: mimeType === "image/jpg" ? "image/jpeg" : mimeType, ext });
          continue;
        }
      }
      textParts.push("[image attached]");
    }
  }

  return { text: textParts.join("\n"), images };
}

function extractToolText(result: unknown): string {
  return extractToolResult(result).text;
}

export async function persistToolImages(
  rootDir: string,
  token: string,
  images: ExtractedToolImage[],
): Promise<LiveToolImage[]> {
  if (images.length === 0) return [];
  const dir = join(rootDir, ".bench-runtime", "live-images");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const safePrefix = token.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "img";
  const saved: LiveToolImage[] = [];
  for (let i = 0; i < images.length; i++) {
    const img = images[i]!;
    const fileName = `${safePrefix}-${i}${img.ext}`;
    const filePath = join(dir, fileName);
    await writeFile(filePath, img.data, { mode: 0o600 });
    saved.push({
      url: `/api/live/image/${encodeURIComponent(fileName)}`,
      mimeType: img.mimeType,
    });
  }
  return saved;
}

async function shutdownChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((done) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done();
    };
    child.once("close", finish);
    try {
      child.stdin?.end();
    } catch {
      // ignore
    }
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          finish();
        }, 1500);
      } else {
        finish();
      }
    }, 2500);
  });
}

async function retainDiagnostics(stagingDirectory: string, destinationDirectory: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(stagingDirectory, { withFileTypes: true });
  } catch {
    return;
  }
  const files = entries.filter((e) => e.isFile() && e.name.endsWith(".jsonl"));
  if (files.length > 0) {
    await mkdir(destinationDirectory, { recursive: true, mode: 0o700 });
    for (const file of files) {
      const dest = join(destinationDirectory, file.name);
      await copyFile(join(stagingDirectory, file.name), dest);
      await chmod(dest, 0o600);
    }
  }
  await rm(stagingDirectory, { recursive: true, force: true });
}

async function fileExists(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

export async function readLatestLiveTrace(rootDir: string): Promise<LiveRunSnapshot | null> {
  const dir = join(rootDir, ".bench-runtime", "live-runs");
  try {
    const names = (await readdir(dir)).filter((n) => n.endsWith(".json"));
    if (!names.length) return null;
    const entries = await Promise.all(
      names.map(async (name) => {
        const fullPath = join(dir, name);
        const info = await stat(fullPath);
        const sepIdx = name.indexOf("__");
        const runKey = sepIdx >= 0 ? name.slice(sepIdx + 2, -5) : name;
        return { fullPath, mtimeMs: info.mtimeMs, runKey };
      }),
    );
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.runKey.localeCompare(a.runKey));
    const raw = await readFile(entries[0]!.fullPath, "utf8");
    const parsed = JSON.parse(raw) as LiveRunSnapshot;
    return {
      ...parsed,
      sessionOpen: false,
      lastEventAt: parsed.lastEventAt ?? parsed.endedAt ?? parsed.startedAt ?? null,
      activity: null,
    };
  } catch {
    return null;
  }
}
