import { useMemo, useState } from "react";

import { useBenchmarks, useRuns } from "@/api";
import { backendName, previewFps, cn, experimentLabel, formatShortDate } from "@/lib/utils";
import { ScaledHtmlFrame } from "@/components/ScaledHtmlFrame";
import { Badge, Btn, ChoiceMenu, Empty, Page } from "@/components/shell";

export function ComparePage({
  compareDirs,
  linked,
  onSetCompareDirs,
  onToggleCompare,
}: {
  compareDirs: string[];
  linked: boolean;
  onSetCompareDirs: (dirs: string[]) => void;
  onToggleCompare: (dir: string) => void;
}) {
  const { data: runsData } = useRuns();
  const { data: benchData } = useBenchmarks();
  const runs = runsData?.runs ?? [];
  const benchmarks = benchData?.benchmarks ?? [];

  const [mode, setMode] = useState<"html" | "snapshot">("html");
  const [reloadKey, setReloadKey] = useState(0);

  // Resolve selected runs; default to 2 newest runs of the newest benchmark when empty
  const pickedRuns = useMemo(() => {
    const resolved = compareDirs
      .map((dir) => runs.find((r) => r.runDirectory === dir))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    if (linked || resolved.length > 0) return resolved;
    const firstBench = runs[0]?.benchmark.id;
    if (!firstBench) return [];
    return runs.filter((r) => r.benchmark.id === firstBench && (r.urls.html || r.urls.preview)).slice(0, 2);
  }, [compareDirs, linked, runs]);

  const activeBenchmarkId = pickedRuns[0]?.benchmark.id ?? benchmarks[0]?.id ?? "";
  const activeBenchmark = benchmarks.find((b) => b.id === activeBenchmarkId);
  const sameBenchRuns = useMemo(
    () => runs.filter((r) => r.benchmark.id === activeBenchmarkId && (r.urls.html || r.urls.preview)),
    [runs, activeBenchmarkId],
  );

  return (
    <Page
      title="Compare"
      subtitle={`Side-by-side sandboxed live HTML · ${activeBenchmark?.title ?? "Select runs"}`}
      actions={
        <>
          <div className="inline-flex rounded-lg bg-muted p-0.5">
            <button
              type="button"
              onClick={() => setMode("html")}
              className={cn(
                "rounded-md px-2.5 py-1 text-label font-medium",
                mode === "html" ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground",
              )}
            >
              Live HTML
            </button>
            <button
              type="button"
              onClick={() => setMode("snapshot")}
              className={cn(
                "rounded-md px-2.5 py-1 text-label font-medium",
                mode === "snapshot" ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground",
              )}
            >
              Snapshot
            </button>
          </div>
          {mode === "html" && (
            <Btn variant="outline" size="sm" onClick={() => setReloadKey((k) => k + 1)}>
              Reload all
            </Btn>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <ChoiceMenu label="Benchmark" className="field sm:w-60" value={activeBenchmarkId}
          options={benchmarks.map(b => ({ label: b.title, value: b.id }))}
          onChange={id => onSetCompareDirs(runs.filter(r => r.benchmark.id === id && (r.urls.html || r.urls.preview))
            .slice(0, 2).map(r => r.runDirectory))} />
        {pickedRuns.length < 4 && <ChoiceMenu label="Add run" className="field sm:w-52" value=""
          options={[{ value: "", label: `Add run (${pickedRuns.length}/4)` },
            ...sameBenchRuns.filter(r => !pickedRuns.includes(r)).map(r => ({
              value: r.runId, label: r.model.id,
              detail: [backendName(r), formatShortDate(r.createdAt),
                new Date(r.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }),
                r.status !== "completed" ? r.status : r.review?.state === "reviewed" ? `${r.review.total}/100` : "",
                r.experiment && experimentLabel(r.experiment)].filter(Boolean).join(" · "),
            }))]}
          onChange={id => {
            const match = sameBenchRuns.find(r => r.runId === id);
            if (match) onSetCompareDirs([...pickedRuns, match].map(r => r.runDirectory));
          }} />}
      </div>

      {pickedRuns.length === 0 ? (
        <div className="surface">
          <Empty>Pick 2–4 runs from Gallery or above to compare side by side.</Empty>
        </div>
      ) : (
        <div className={cn("grid grid-cols-1 gap-3.5 md:grid-cols-2", pickedRuns.length === 3 && "xl:grid-cols-3")}>
          {pickedRuns.map((run) => {
            const backend = backendName(run);
            const dashboard = run.benchmark.id === "ridgecrest";
            const liveDashboard = dashboard && mode === "html" && run.urls.html;
            const seconds = run.completedAt && Math.floor((Date.parse(run.completedAt) - Date.parse(run.createdAt)) / 1000);
            const fps = previewFps(run);
            return (
              <article key={run.runDirectory} className="surface flex flex-col overflow-hidden">
                <header className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div title={run.model.id} className="truncate text-body font-medium">{run.model.id}</div>
                    {run.experiment && <div className="truncate text-meta text-primary-text">{experimentLabel(run.experiment)}</div>}
                    <div className="mt-0.5 flex items-center gap-1.5 text-label text-muted-foreground">
                      <Badge tone="neutral">{backend}</Badge>
                      <span className="tnum">
                        {fps && !dashboard ? `${fps} fps · ` : ""}
                        {formatShortDate(run.createdAt)}
                      </span>
                    </div>
                  </div>
                  {dashboard && run.urls.html && (
                    <a href={run.urls.html} target="_blank" rel="noopener noreferrer" className="shrink-0 text-label text-primary hover:underline">
                      Open app ↗
                    </a>
                  )}
                  <Btn
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      if (compareDirs.length === 0) {
                        onSetCompareDirs(
                          pickedRuns.filter((p) => p.runDirectory !== run.runDirectory).map((p) => p.runDirectory),
                        );
                      } else {
                        onToggleCompare(run.runDirectory);
                      }
                    }}
                  >
                    Remove
                  </Btn>
                </header>

                {run.review?.state === "reviewed" && (
                  <details className="border-b px-3.5 py-2 text-label">
                    <summary className="cursor-pointer tnum">
                      {run.status !== "completed" ? "Incomplete" : run.review.disqualified ? "Disqualified" : `${run.review.total}/100`}
                      {typeof seconds === "number" && seconds >= 0 && ` · ${Math.floor(seconds / 60)}m ${seconds % 60}s`}
                      {" · Review"}
                    </summary>
                    <p className="mt-2 text-muted-foreground">{run.review.summary}</p>
                    {run.review.sections.map(({ name, points, max, evidence }) => (
                      <p key={name} className="mt-2"><strong>{name} {points}/{max}</strong> · {evidence}</p>
                    ))}
                  </details>
                )}
                <div className={cn("w-full bg-[#0b0d12]", liveDashboard ? "h-[clamp(480px,64vh,960px)]" : "aspect-video")}>
                  {liveDashboard ? (
                    <iframe
                      key={`${run.runDirectory}-${reloadKey}`}
                      sandbox="allow-scripts"
                      src={liveDashboard}
                      title={run.model.id}
                      className="size-full border-0"
                    />
                  ) : mode === "html" && run.urls.html ? (
                    <ScaledHtmlFrame
                      key={`${run.runDirectory}-${reloadKey}`}
                      src={run.urls.html}
                      title={run.model.id}
                      viewport={run.settings?.preview?.viewport}
                    />
                  ) : run.urls.preview ? (
                    <img src={run.urls.preview} alt={run.model.id} className="size-full object-cover" />
                  ) : (
                    <div className="grid size-full place-items-center text-meta text-faint">No preview available</div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </Page>
  );
}
