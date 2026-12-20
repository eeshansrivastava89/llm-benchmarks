import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, Image as ImageIcon } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { api, queryClient, useLive } from "@/api";
import { previewFps, cn, experimentLabel } from "@/lib/utils";
import { planProgress } from "@/lib/plan-report";
import type { Plan } from "../../../server/run-queue.ts";
import type { LiveStep } from "../../../server/pi-rpc-runner.ts";
import { ScaledHtmlFrame } from "@/components/ScaledHtmlFrame";
import { Badge, Btn, Count, Empty, ErrorNote, Key, Page, Status } from "@/components/shell";

export function LivePage({ onOpenComposer, active, plans }: { onOpenComposer: () => void; active?: Plan; plans: Plan[] }) {
  const navigate = useNavigate();
  const { data, isLoading } = useLive();
  const live = data?.live;

  const [phonePane, setPhonePane] = useState<"trace" | "preview">("trace");
  const [previewTab, setPreviewTab] = useState<"html" | "image">("html");
  const [previewFit, setPreviewFit] = useState<"16:9" | "fill">("16:9");
  const [expandThinking, setExpandThinking] = useState(false);
  const [toolsMode, setToolsMode] = useState<"default" | "all" | "none">("default");
  const [stepOverrides, setStepOverrides] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement>(null);

  const expandTools = toolsMode === "all";
  const isRunning = live?.status === "running" || live?.status === "starting" || live?.status === "capturing";

  // Reset per-step manual overrides when switching to a different live session
  useEffect(() => {
    setStepOverrides({});
    setPreviewTab("html");
    setError(null);
  }, [live?.sessionId]);

  const handleToggleAllThinking = () => {
    const next = !expandThinking;
    setExpandThinking(next);
    setStepOverrides((prev) => {
      const nextMap = { ...prev };
      for (const s of live?.steps ?? []) {
        if (s.kind === "thinking") delete nextMap[s.id];
      }
      return nextMap;
    });
  };

  const handleToggleAllTools = () => {
    const nextMode = toolsMode === "all" ? "none" : "all";
    setToolsMode(nextMode);
    setStepOverrides((prev) => {
      const nextMap = { ...prev };
      for (const s of live?.steps ?? []) {
        if (s.kind === "tool") delete nextMap[s.id];
      }
      return nextMap;
    });
  };

  const handleToggleStep = (id: string, open: boolean) => {
    setStepOverrides((prev) => ({ ...prev, [id]: open }));
  };

  const isStepOpen = (step: LiveStep): boolean => {
    if (step.id in stepOverrides) return stepOverrides[step.id]!;
    if (step.kind === "thinking") return expandThinking;
    if (step.kind === "tool") {
      if (toolsMode === "all") return true;
      if (toolsMode === "none") return false;
      return step.writesHtml;
    }
    return false;
  };

  // Live elapsed seconds clock while active
  useEffect(() => {
    if (!isRunning) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isRunning]);

  // Auto-scroll trace as new steps or activity changes arrive
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [live?.steps.length, live?.activity, live?.status]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = message.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await api.sendLiveMessage(text);
      queryClient.setQueryData(["live"], res);
      setMessage("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleStop = async () => {
    setError(null);
    try {
      const res = await api.stopLive();
      queryClient.setQueryData(["live"], res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCloseSession = async () => {
    setError(null);
    try {
      const res = await api.closeLive();
      queryClient.setQueryData(["live"], res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const experiment = live?.run?.experiment;
  const plan = active ?? plans.find(p => p.id === experiment?.planId) ?? plans.find(p => p.status === "paused" &&
    (!live?.runId || p.jobs.some(job => job.attempts.at(-1)?.runId === live.runId)));
  const progress = plan && !plan.interactive ? planProgress(plan) : undefined;
  const queueControl = plan && (
    <Btn size="sm" variant={plan.status === "finished" ? "primary" : "outline"} onClick={() => void navigate({ to: "/plans", search: { plan: plan.id } })}>
      {plan.status === "finished" ? "View results" : plan.status === "paused" ? "Review paused plan" : plan.interactive ? "View queue" : "View plan"}
    </Btn>
  );

  if (isLoading && !live) {
    return (
      <Page title="Live">
        <div className="surface p-10 text-center text-meta text-muted-foreground">Loading live runner…</div>
      </Page>
    );
  }

  if (!live || (live.status === "idle" && live.steps.length === 0)) {
    const recent = !plan && plans.filter(p => p.status === "finished")
      .sort((a,b) => (b.jobs.at(-1)?.attempts.at(-1)?.endedAt ?? 0) - (a.jobs.at(-1)?.attempts.at(-1)?.endedAt ?? 0))[0];
    return (
      <Page
        title="Live"
        subtitle="Watch the current run and preview its output."
        actions={
          <>{queueControl}<Btn variant="primary" size="sm" onClick={onOpenComposer}>
            New run <Key className="border-primary-foreground/40 bg-transparent text-primary-foreground/85">n</Key>
          </Btn></>
        }
      >
        <div className="surface flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <p className="text-body font-medium">{active ? "Preparing the next run…" : plan ? "Plan paused" : "No active benchmark run"}</p>
          <p className="max-w-md text-meta text-muted-foreground">
            {plan ? plan.notice || plan.name : "Start a new run or open a saved plan from Plans."}
          </p>
          {recent && <Btn onClick={() => void navigate({ to: "/plans", search: { plan: recent.id } })} className="max-w-full">
            <span className="truncate">Latest plan results · {recent.name}</span><ChevronRight className="size-4 shrink-0" />
          </Btn>}
        </div>
      </Page>
    );
  }

  const elapsedSec = live.startedAt
    ? Math.max(0, Math.round(((live.endedAt ?? now) - live.startedAt) / 1000))
    : 0;
  const idleSec =
    isRunning && live.lastEventAt
      ? Math.max(0, Math.floor((now - live.lastEventAt) / 1000))
      : 0;
  const isLocalBufferingProvider = live.provider === "omlx" || live.provider === "ollama";
  const showActivityRow = isRunning && idleSec >= 8;

  const activity = live.status === "capturing" ? "Capturing snapshot…"
    : idleSec >= 8 ? `No new events for ${idleSec}s`
    : live.activity ?? "Waiting for model…";

  const relRunPath = live.runRelDir ? live.runRelDir.replace(/^runs\//, "") : null;
  const htmlUrl =
    relRunPath && live.hasHtml
      ? `/preview-html/${relRunPath.split("/").map(encodeURIComponent).join("/")}/index.html?rev=${live.previewRevision}`
      : null;
  const previewUrl =
    relRunPath && live.run?.assets?.preview
      ? `/media/${relRunPath.split("/").map(encodeURIComponent).join("/")}/${encodeURIComponent(live.run.assets.preview)}?rev=${live.previewRevision}`
      : null;
  const measuredFps = previewFps(live.run);

  const statusBadge =
    live.status === "running" || live.status === "starting" ? (
      <Badge tone="accent">
        <span className="size-1.5 animate-pulse rounded-full bg-primary" />
        Running · Turn {Math.max(1, live.turn)}
      </Badge>
    ) : live.status === "capturing" ? (
      <Badge tone="accent">
        <span className="size-1.5 animate-pulse rounded-full bg-primary" />
        Capturing…
      </Badge>
    ) : live.status === "failed" ? (
      <Badge tone="bad">Failed</Badge>
    ) : live.status === "stopped" ? (
      <Badge tone="warn">Stopped</Badge>
    ) : (
      live.hasHtml ? <Badge tone="good">Saved</Badge> : <Badge tone="warn">No HTML</Badge>
    );

  return (
    <Page
      fill
      title={live.modelId ?? "Live run"}
      beside={
        <>
          {live.provider && <Badge tone="neutral">{live.provider}</Badge>}
          {live.benchmarkTitle && <Badge tone="neutral">{live.benchmarkTitle}</Badge>}
          {statusBadge}
        </>
      }
      subtitle={
        <span className="tnum">
          {live.tokens.toLocaleString()} tokens in latest request
          {live.generatedTokens != null && ` · ${live.generatedTokens.toLocaleString()} output tokens in completed replies`} · {elapsedSec}s
        </span>
      }
      actions={
        <div className="flex w-full gap-2 sm:w-auto">
          {queueControl}
          {isRunning ? (
            <Btn variant="bad" size="sm" className="flex-1 sm:flex-none" disabled={live.status !== "running"} onClick={handleStop}>
              {active ? "Stop & pause" : "Stop"}
            </Btn>
          ) : active ? null : (
            <>
              <Btn variant="outline" size="sm" className="flex-1 sm:flex-none" onClick={onOpenComposer}>
                New run
              </Btn>
              {!plan && <Btn variant="good" size="sm" className="flex-1 sm:flex-none" onClick={() => void navigate({ to: "/" })}>
                Gallery
              </Btn>}
            </>
          )}
        </div>
      }
    >
      {error && <ErrorNote>{error}</ErrorNote>}

      {progress && <div role="status" className="surface flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3.5 py-2 text-meta">
        <span className="font-medium text-primary-text">{progress.title}</span>
        <span className="wrap-anywhere text-ink-2">{progress.detail}</span>
      </div>}

      {/* Phone clean switcher between Agent trace and Output preview */}
      <div className="flex rounded-lg bg-muted p-0.5 md:hidden">
        <button
          type="button"
          onClick={() => setPhonePane("trace")}
          className={cn(
            "flex-1 rounded-md py-1.5 text-label font-medium",
            phonePane === "trace" ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground",
          )}
        >
          Agent trace ({live.steps.length})
        </button>
        <button
          type="button"
          onClick={() => setPhonePane("preview")}
          className={cn(
            "flex-1 rounded-md py-1.5 text-label font-medium",
            phonePane === "preview" ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground",
          )}
        >
          Output preview
        </button>
      </div>

      {!progress && live.queue.length > 0 && (
        <div className="surface flex items-center gap-2 overflow-x-auto px-3 py-2 text-label">
          <span className="shrink-0 font-medium text-muted-foreground">Queued</span>
          {live.queue.map((q, i) => (
            <Badge key={q.id} tone="neutral">
              {i + 1}. {q.modelId} · {q.benchmarkTitle}
            </Badge>
          ))}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3.5 md:grid-cols-[minmax(360px,44%)_1fr]">
        {/* Left: Structured Pi RPC Trace */}
        <section
          className={cn(
            "surface flex min-h-0 flex-col overflow-hidden",
            phonePane !== "trace" && "hidden md:flex",
          )}
        >
          <header className="flex min-h-10.5 shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2">
            <div className="flex items-center gap-2 text-meta font-medium">
              <span>Agent trace</span>
              <Count>{live.steps.length}</Count>
            </div>
            <div className="flex items-center gap-1.5">
              <Btn
                variant={expandThinking ? "accent" : "outline"}
                size="xs"
                aria-pressed={expandThinking}
                title={expandThinking ? "Collapse all thinking blocks" : "Expand all thinking blocks"}
                onClick={handleToggleAllThinking}
              >
                {expandThinking ? <ChevronsDownUp className="size-3" /> : <ChevronsUpDown className="size-3" />}
                Thinking
              </Btn>
              <Btn
                variant={expandTools ? "accent" : "outline"}
                size="xs"
                aria-pressed={expandTools}
                title={expandTools ? "Collapse all tool blocks" : "Expand all tool blocks"}
                onClick={handleToggleAllTools}
              >
                {expandTools ? <ChevronsDownUp className="size-3" /> : <ChevronsUpDown className="size-3" />}
                Tools
              </Btn>
            </div>
            <Status tone={isRunning ? "accent" : live.sessionOpen ? "good" : "idle"} pulse={isRunning}>
              {isRunning ? activity : live.sessionOpen ? "Ready for follow-up" : "Session closed"}
            </Status>
          </header>

          <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3.5 py-3">
            {live.steps.length === 0 && !isRunning ? (
              <Empty>Waiting for Pi agent events…</Empty>
            ) : (
              live.steps.map((step) => (
                <TraceStep
                  key={step.id}
                  step={step}
                  open={isStepOpen(step)}
                  onToggle={(next) => handleToggleStep(step.id, next)}
                />
              ))
            )}
            {live.status === "capturing" ? (
              <div className="flex shrink-0 items-center gap-2 rounded-lg bg-primary-soft px-3 py-2 text-label font-medium text-primary-text">
                <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                Playwright capturing snapshot &amp; measuring FPS…
              </div>
            ) : showActivityRow ? (
              <div className="flex shrink-0 items-center justify-between gap-2 rounded-lg border bg-well px-3 py-2 text-label text-muted-foreground">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" />
                  <span className="truncate font-medium text-ink-2">
                    {live.activity ?? "Waiting for model…"}
                  </span>
                  <span className="hidden truncate text-faint sm:inline">
                    · {live.steps.at(-1)?.kind === "tool" ? "waiting for a tool update" :
                      isLocalBufferingProvider ? "local server may be buffering a tool call" : "waiting for model output"}
                  </span>
                </span>
              </div>
            ) : null}
          </div>

          {experiment ? (
            <div className="border-t px-3 py-2 text-label text-muted-foreground">
              {progress && plan && plan.status !== "finished" ? `${plan.name} · Execution ${experiment.execution ?? 1} · Repeat ${experiment.repeat}` : experimentLabel(experiment)}
            </div>
          ) : <form onSubmit={handleSend} className="flex shrink-0 flex-col gap-2 border-t bg-card px-3 py-2.5">
            <div className="flex items-center gap-2">
              <input
                className="field"
                disabled={!live.sessionOpen || sending || live.status === "capturing"}
                placeholder={
                  !live.sessionOpen
                    ? "Session closed — start a new run or open a run from Gallery"
                    : isRunning
                      ? "Steer Pi mid-run…"
                      : "Send a follow-up prompt (auto-recaptures on settle)…"
                }
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
              <Btn
                type="submit"
                variant="primary"
                size="sm"
                disabled={!live.sessionOpen || sending || !message.trim() || live.status === "capturing"}
              >
                {isRunning ? "Steer" : "Send"} <Key className="border-primary-foreground/40 bg-transparent text-primary-foreground/85">↵</Key>
              </Btn>
            </div>
            <div className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
              <span>Auto-recaptures after each settled follow-up.</span>
              {live.sessionOpen && !isRunning && (
                <Btn variant="ghost" size="xs" onClick={handleCloseSession}>
                  Finish &amp; close
                </Btn>
              )}
            </div>
          </form>}
        </section>

        {/* Right: Authentic 16:9 Sandboxed Output Preview */}
        <section
          className={cn(
            "surface flex min-h-0 flex-col overflow-hidden",
            phonePane !== "preview" && "hidden md:flex",
          )}
        >
          <header className="flex min-h-10.5 shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3.5 py-1.5">
            <div className="flex items-center gap-2 text-meta font-medium">
              <span>Output</span>
              <Badge tone={live.hasHtml ? "good" : "neutral"}>
                {live.hasHtml ? "index.html" : isRunning ? "Waiting…" : "No HTML"}
              </Badge>
            </div>
            <div className="flex items-center gap-1.5">
              {live.benchmarkId === "ridgecrest" && htmlUrl && live.hasHtml && (
                <a className="text-label font-medium text-primary hover:underline" href={htmlUrl} target="_blank" rel="noreferrer">
                  Open app ↗
                </a>
              )}
              <div className="inline-flex rounded-lg bg-muted p-0.5">
                <button
                  type="button"
                  onClick={() => setPreviewTab("html")}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-label font-medium",
                    previewTab === "html" ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground",
                  )}
                >
                  Live HTML
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewTab("image")}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-label font-medium",
                    previewTab === "image" ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground",
                  )}
                >
                  Snapshot
                </button>
              </div>
              <Btn
                variant="ghost"
                size="xs"
                className="hidden md:inline-flex"
                onClick={() => setPreviewFit((f) => (f === "16:9" ? "fill" : "16:9"))}
              >
                {previewFit === "16:9" ? "16:9" : "Fill"}
              </Btn>
            </div>
          </header>

          <div className="grid min-h-0 flex-1 place-items-center overflow-hidden bg-well p-3 md:p-4">
            {!live.hasHtml ? (
              <div className="space-y-1 text-center text-meta">
                {isRunning && <p className="font-medium md:hidden">{activity}</p>}
                <p className="text-muted-foreground">{isRunning ? "The preview will appear when the model writes index.html." : "This run ended without an HTML file."}</p>
              </div>
            ) : (
              <div
                className={cn(
                  "overflow-hidden bg-[#0b0d12] shadow-(--shadow-float)",
                  previewFit === "fill" ? "size-full rounded-lg" : "aspect-video max-h-full w-full rounded-xl",
                )}
              >
                {previewTab === "html" && htmlUrl ? (
                  previewFit === "16:9" ? (
                    <ScaledHtmlFrame
                      key={htmlUrl}
                      src={htmlUrl}
                      title="Sandboxed live HTML preview"
                      viewport={live.run?.settings?.preview?.viewport}
                    />
                  ) : (
                    <iframe
                      key={htmlUrl}
                      sandbox="allow-scripts"
                      src={htmlUrl}
                      title="Sandboxed live HTML preview"
                      className="size-full border-0"
                    />
                  )
                ) : previewUrl ? (
                  <img src={previewUrl} alt="Captured preview" className="size-full object-contain" />
                ) : (
                  <div className="grid size-full place-items-center text-meta text-faint">
                    Snapshot available after Playwright capture
                  </div>
                )}
              </div>
            )}
          </div>

          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-card px-3.5 py-2 text-label text-muted-foreground">
            <span>
              Sandboxed <code className="font-mono">allow-scripts</code> · opaque origin
            </span>
            <span className="tnum">
              {measuredFps ? `1600×900 · ${measuredFps} fps` : "Auto-capture on settle"}
            </span>
          </footer>
        </section>
      </div>
    </Page>
  );
}

function TraceStep({
  step,
  open,
  onToggle,
}: {
  step: LiveStep;
  open: boolean;
  onToggle: (next: boolean) => void;
}) {
  if (step.kind === "user") {
    return (
      <div className="shrink-0 self-end rounded-xl bg-primary-soft px-3 py-2 text-meta text-foreground">
        {step.body}
      </div>
    );
  }
  if (step.kind === "thinking") {
    return (
      <details open={open} className="group shrink-0 overflow-hidden rounded-lg border bg-well">
        <summary
          onClick={(e) => {
            e.preventDefault();
            onToggle(!open);
          }}
          className="flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-label text-muted-foreground select-none hover:bg-muted/50"
        >
          <ChevronRight className="size-3 shrink-0 transition-transform group-open:rotate-90" />
          <span className="shrink-0 font-medium text-ink-2">Thinking</span>
          <span className="min-w-0 flex-1 truncate">{step.summary}</span>
          <span className="shrink-0 text-micro text-faint tnum">
            {step.streaming && "Streaming · "}{step.chars.toLocaleString()} chars
          </span>
        </summary>
        <div className="max-h-44 overflow-y-auto border-t px-3 py-2 text-label whitespace-pre-wrap text-ink-2">
          {step.body.trim() ? step.body : <span className="text-faint">No reasoning text emitted.</span>}
        </div>
      </details>
    );
  }
  if (step.kind === "text") {
    return (
      <div className="prose-sm shrink-0 px-0.5 text-meta leading-relaxed text-foreground">
        <Markdown remarkPlugins={[remarkGfm]}>{step.body}</Markdown>
      </div>
    );
  }
  if (step.kind === "tool") {
    const images = step.images ?? [];
    return (
      <details open={open} className="group shrink-0 overflow-hidden rounded-lg border bg-card">
        <summary
          onClick={(e) => {
            e.preventDefault();
            onToggle(!open);
          }}
          className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-label select-none hover:bg-muted/50"
        >
          <ChevronRight className="size-3 shrink-0 text-faint transition-transform group-open:rotate-90" />
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              step.status === "streaming" || step.status === "running"
                ? "animate-pulse bg-primary"
                : step.status === "error"
                  ? "bg-bad"
                  : "bg-good",
            )}
          />
          <span className="shrink-0 font-mono font-medium text-foreground">{step.label}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{step.detail}</span>
          {step.writesHtml && <Badge tone="accent">Preview</Badge>}
          {images.length > 0 && (
            <Badge tone="neutral">
              <ImageIcon className="size-2.5" />
              {images.length === 1 ? "image" : `${images.length} images`}
            </Badge>
          )}
          {step.status === "streaming" ? (
            <span className="shrink-0 font-mono text-[11px] text-primary-text tnum">generating…</span>
          ) : step.durationMs !== undefined ? (
            <span className="shrink-0 font-mono text-[11px] text-faint tnum">{step.durationMs}ms</span>
          ) : null}
        </summary>
        {(step.output || images.length > 0) && (
          <div className="border-t bg-well">
            {step.output && (
              <pre className="m-0 max-h-36 overflow-y-auto px-3 py-2 font-mono text-[11.5px] break-words whitespace-pre-wrap text-ink-2">
                {step.output}
              </pre>
            )}
            {images.length > 0 && (
              <div className={cn("flex flex-wrap gap-2 px-3 py-2.5", step.output && "border-t border-border/60")}>
                {images.map((img, i) => (
                  <a
                    key={img.url}
                    href={img.url}
                    target="_blank"
                    rel="noreferrer"
                    title="Open full-size image in new tab"
                    className="block overflow-hidden rounded-lg border bg-card transition-colors hover:border-primary/50"
                  >
                    <img
                      src={img.url}
                      alt={`${step.label} image ${i + 1}`}
                      loading="lazy"
                      className="block max-h-64 w-auto max-w-full object-contain"
                    />
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </details>
    );
  }
  const toneCls =
    step.tone === "bad"
      ? "bg-bad-soft text-bad-text"
      : step.tone === "warn"
        ? "bg-warn-soft text-warn-text"
        : step.tone === "accent"
          ? "bg-primary-soft text-primary-text"
          : "bg-good-soft text-good-text";
  return (
    <div className={cn("flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-label font-medium", toneCls)}>
      <span>{step.body}</span>
    </div>
  );
}
