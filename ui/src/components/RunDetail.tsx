import { useState } from "react";

import { api, IS_STATIC_MODE, queryClient, useBenchmarks, usePlans, useProviders, type EnrichedRun } from "@/api";
import { backendName, previewFps, cn, experimentLabel, formatShortDate } from "@/lib/utils";
import { ScaledHtmlFrame } from "./ScaledHtmlFrame";
import { Badge, Btn, ErrorNote, Key, ModalSheet } from "./shell";

export function RunDetail({
  run,
  inCompare,
  onClose,
  onToggleCompare,
  onContinued,
}: {
  run: EnrichedRun | null;
  inCompare: boolean;
  onClose: () => void;
  onToggleCompare: (runDir: string) => void;
  onContinued: () => void;
}) {
  const [tab, setTab] = useState<"html" | "snapshot" | "prompt">("html");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const benchmarks = useBenchmarks().data?.benchmarks ?? [];
  const providers = useProviders().data?.providers ?? [];

  const library = usePlans(!!run?.experiment);

  if (!run) return null;

  const bench = benchmarks.find((b) => b.id === run.benchmark.id);
  const backend = backendName(run);
  const harness = run.runner?.actualRunner ?? run.runner?.intendedRunner ?? run.runner?.harnessLabel ?? "Pi";
  const fps = previewFps(run);
  const minFps = run.capture?.preview?.quality?.minFps ?? run.capture?.video?.quality?.minFps;

  const handleRecapture = async () => {
    setBusy("recapture");
    setError(null);
    try {
      await api.captureRun(run.runDirectory, true);
      await queryClient.invalidateQueries({ queryKey: ["runs"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    setBusy("delete");
    setError(null);
    try {
      await api.deleteRun(run.runDirectory);
      await queryClient.invalidateQueries({ queryKey: ["runs"] });
      setConfirmDelete(false);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleContinue = async () => {
    setBusy("continue");
    setError(null);
    try {
      // Match provider + model from live Pi catalog; fallback to matching model ID across providers.
      const lowerBackend = backend.toLowerCase();
      let matchedProvider = providers.find((p) => p.provider.toLowerCase() === lowerBackend && p.models.some((m) => m.id === run.model.id));
      if (!matchedProvider) {
        matchedProvider = providers.find((p) => p.models.some((m) => m.id === run.model.id));
      }
      if (!matchedProvider) {
        throw new Error(`Model "${run.model.id}" is not currently available in any online Pi provider.`);
      }
      const res = await api.continueRun({
        runDirectory: run.runDirectory,
        provider: matchedProvider.provider,
        modelId: run.model.id,
      });
      queryClient.setQueryData(["live"], res);
      onClose();
      onContinued();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const tabs: Array<{ id: "html" | "snapshot" | "prompt"; label: string; show: boolean }> = [
    { id: "html", label: "Live HTML", show: Boolean(run.urls.html) },
    { id: "snapshot", label: "Snapshot", show: Boolean(run.urls.preview) },
    { id: "prompt", label: "Prompt", show: true },
  ];

  return (
    <ModalSheet open={Boolean(run)} onClose={onClose} wide>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3 md:px-5 md:py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-lead font-semibold" title={run.model.id}>
              {run.model.id}
            </h2>
            <Badge tone="neutral">{backend}</Badge>
            {!IS_STATIC_MODE && (
              <Badge tone={run.published ? "good" : "warn"} className="hidden md:inline-flex">
                {run.published ? "Published" : "Local only"}
              </Badge>
            )}
          </div>
          <p className="truncate text-label text-muted-foreground">
            {run.benchmark.title} · {formatShortDate(run.createdAt)}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="hidden rounded-lg bg-muted p-0.5 md:inline-flex">
            {tabs.filter((t) => t.show).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-label font-medium transition-colors",
                  tab === t.id ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          <Btn variant="ghost" size="sm" onClick={onClose}>
            Close <Key>Esc</Key>
          </Btn>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-5">
        {error && (
          <div className="mb-3">
            <ErrorNote>{error}</ErrorNote>
          </div>
        )}

        {/* Phone mode switcher */}
        <div className="mb-3 flex rounded-lg bg-muted p-0.5 md:hidden">
          {tabs.filter((t) => t.show).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={cn(
                "flex-1 rounded-md py-1 text-label font-medium",
                tab === t.id ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-[minmax(0,1.65fr)_300px]">
          <div>
            {tab === "prompt" ? (
              <div className="max-h-[420px] overflow-y-auto rounded-xl bg-well p-4 text-meta leading-relaxed whitespace-pre-wrap text-ink-2">
                {run.promptText || run.benchmark.prompt || bench?.prompt || "Prompt unavailable."}
              </div>
            ) : (
              <div className="aspect-video w-full overflow-hidden rounded-xl bg-[#0b0d12] shadow-(--shadow-card)">
                {tab === "html" && run.urls.html ? (
                  <ScaledHtmlFrame
                    src={run.urls.html}
                    title={run.model.id}
                    viewport={run.settings?.preview?.viewport}
                  />
                ) : run.urls.preview ? (
                  <img src={run.urls.preview} alt={run.model.id} className="size-full object-contain" />
                ) : (
                  <div className="grid size-full place-items-center text-meta text-faint">No captured preview</div>
                )}
              </div>
            )}
            {run.review?.state === "reviewed" ? (
              <section className="mt-4 space-y-2 text-meta">
                <h3 className="text-body font-semibold">
                  {run.status === "cancelled" ? "Incomplete draft" : "Manual review"} · {run.review.total}/100{run.review.disqualified && " · Disqualified"}
                </h3>
                <p>{run.review.summary}</p>
                {run.review.sections.map(({ name, points, max, evidence }) => (
                  <p key={name} className="text-ink-2">
                    <strong className="text-foreground">{name} {points}/{max}</strong> · {evidence}
                  </p>
                ))}
                {run.review.followUp && <p><strong>Follow-up</strong> · {run.review.followUp}</p>}
              </section>
            ) : run.review && (
              <p className="mt-3 text-meta">{run.review.state === "changed"
                ? "The HTML changed after grading. Review it again before comparing scores."
                : "The review file could not be read."}</p>
            )}
          </div>

          <div className="flex flex-col gap-2.5">
            <RowKV label="Model" value={<span className="font-mono text-label">{run.model.id}</span>} />
            {run.experiment && <RowKV label="Run plan" value={
              library.data?.plans.some(p => p.id === run.experiment?.planId) ?
              <a className="text-primary-text hover:underline" href={`/plans?plan=${run.experiment.planId}`}>
                {experimentLabel(run.experiment)}
              </a> : <span>{experimentLabel(run.experiment)}{library.data && " · Plan deleted"}</span>
            } />}
            <RowKV label="Backend" value={backend} />
            <RowKV label="Harness" value={harness} />
            <RowKV label="Recorded" value={<span className="tnum">{new Date(run.createdAt).toLocaleString()}</span>} />
            <RowKV
              label="Frame rate"
              value={<span className="tnum">{fps ? `${fps} fps${minFps ? ` (min ${minFps})` : ""}` : "—"}</span>}
            />
            {run.runner?.tokenMetrics?.reported && run.runner.tokenMetrics.totalTokens && (
              <RowKV label={harness === "Pi" ? "Latest request" : "Tokens"} value={<span className="tnum">{run.runner.tokenMetrics.totalTokens.toLocaleString()}</span>} />
            )}
            {run.runner?.tokenMetrics?.generatedTokens != null && (
              <RowKV label="Generated tokens" value={<span className="tnum">{run.runner.tokenMetrics.generatedTokens.toLocaleString()}</span>} />
            )}
            {run.runner?.firstHtmlMs != null && <RowKV label="First HTML" value={`${(run.runner.firstHtmlMs / 1000).toFixed(1)}s`} />}
            <RowKV
              label="Status"
              value={<Badge tone={run.status === "failed" ? "bad" : run.status === "completed" ? "good" : "neutral"}>{run.status}</Badge>}
            />

            {run.benchmark.id === "ridgecrest" && run.urls.html && (
              <a href={run.urls.html} target="_blank" rel="noreferrer" className="text-meta font-medium text-primary hover:underline">
                Open app ↗
              </a>
            )}
            <div className="mt-2 flex flex-col gap-2">
              {!IS_STATIC_MODE && !run.experiment && (
                <Btn variant="primary" size="sm" disabled={busy !== null} onClick={handleContinue}>
                  {busy === "continue" ? "Opening Pi RPC…" : "Continue with follow-up"}
                </Btn>
              )}
              <div className="flex gap-2">
                <Btn
                  variant={inCompare ? "good" : "outline"}
                  size="sm"
                  className="flex-1"
                  onClick={() => onToggleCompare(run.runDirectory)}
                >
                  {inCompare ? "In Compare ✓" : "+ Compare"}
                </Btn>
                {!IS_STATIC_MODE && (
                  <Btn variant="outline" size="sm" className="flex-1" disabled={busy !== null} onClick={handleRecapture}>
                    {busy === "recapture" ? "Capturing…" : "Recapture"}
                  </Btn>
                )}
              </div>
              {!IS_STATIC_MODE && (
                <div className="flex gap-2">
                  <Btn
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => void api.revealPath(run.runDirectory)}
                  >
                    Show in Finder
                  </Btn>
                  {confirmDelete ? (
                    <Btn variant="bad" size="sm" className="flex-1" disabled={busy !== null} onClick={handleDelete}>
                      {busy === "delete" ? "Deleting…" : "Confirm delete"}
                    </Btn>
                  ) : (
                    <Btn variant="bad" size="sm" className="flex-1" onClick={() => setConfirmDelete(true)}>
                      Delete
                    </Btn>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </ModalSheet>
  );
}

function RowKV({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b pb-2 text-meta">
      <span className="shrink-0 text-label text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right">{value}</span>
    </div>
  );
}
