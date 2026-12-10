import { useMemo, useRef, useState } from "react";

import { api, IS_STATIC_MODE, useBenchmarks, useRuns } from "@/api";
import { cn, formatShortDate } from "@/lib/utils";
import { Badge, Btn, Empty, ErrorNote, Page } from "@/components/shell";

export function ComparePage({
  compareDirs,
  onSetCompareDirs,
  onToggleCompare,
}: {
  compareDirs: string[];
  onSetCompareDirs: (dirs: string[]) => void;
  onToggleCompare: (dir: string) => void;
}) {
  const { data: runsData } = useRuns();
  const { data: benchData } = useBenchmarks();
  const runs = runsData?.runs ?? [];
  const benchmarks = benchData?.benchmarks ?? [];

  const [mode, setMode] = useState<"video" | "html">("video");
  const [playing, setPlaying] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const videoRefs = useRef<Array<HTMLVideoElement | null>>([]);

  // Resolve selected runs; default to 2 newest runs of the newest benchmark when empty
  const pickedRuns = useMemo(() => {
    const resolved = compareDirs
      .map((dir) => runs.find((r) => r.runDirectory === dir))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    if (resolved.length > 0) return resolved;
    const firstBench = runs[0]?.benchmark.id;
    if (!firstBench) return [];
    return runs.filter((r) => r.benchmark.id === firstBench && r.urls.video).slice(0, 2);
  }, [compareDirs, runs]);

  const activeBenchmarkId = pickedRuns[0]?.benchmark.id ?? benchmarks[0]?.id ?? "";
  const activeBenchmark = benchmarks.find((b) => b.id === activeBenchmarkId);
  const sameBenchRuns = useMemo(
    () => runs.filter((r) => r.benchmark.id === activeBenchmarkId && (r.urls.video || r.urls.html)),
    [runs, activeBenchmarkId],
  );

  const togglePlayback = () => {
    const next = !playing;
    setPlaying(next);
    for (const v of videoRefs.current) {
      if (!v) continue;
      if (next) void v.play().catch(() => {});
      else v.pause();
    }
  };

  const restartAll = () => {
    setPlaying(true);
    for (const v of videoRefs.current) {
      if (!v) continue;
      v.currentTime = 0;
      void v.play().catch(() => {});
    }
  };

  const handleExport = async () => {
    if (pickedRuns.length < 2) return;
    setExporting(true);
    setError(null);
    setExportMessage(null);
    try {
      const res = await api.exportCompare(pickedRuns.map((r) => r.runDirectory));
      setExportMessage(`Exported ${res.runCount}-up comparison video (${res.layout}) to ${res.path}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <Page
      title="Compare"
      subtitle={`Synchronized side-by-side playback · ${activeBenchmark?.title ?? "Select runs"}`}
      actions={
        <>
          {!IS_STATIC_MODE && (
            <div className="inline-flex rounded-lg bg-muted p-0.5">
              <button
                type="button"
                onClick={() => setMode("video")}
                className={cn(
                  "rounded-md px-2.5 py-1 text-label font-medium",
                  mode === "video" ? "bg-card text-foreground shadow-(--shadow-card)" : "text-muted-foreground",
                )}
              >
                Video
              </button>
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
            </div>
          )}
          {mode === "video" && (
            <>
              <Btn variant="outline" size="sm" onClick={togglePlayback}>
                {playing ? "Pause all" : "Play all"}
              </Btn>
              <Btn variant="outline" size="sm" onClick={restartAll}>
                Restart
              </Btn>
            </>
          )}
          {!IS_STATIC_MODE && (
            <Btn
              variant="primary"
              size="sm"
              disabled={exporting || pickedRuns.length < 2}
              onClick={handleExport}
            >
              {exporting ? "Exporting…" : "Export MP4"}
            </Btn>
          )}
        </>
      }
    >
      {error && <ErrorNote>{error}</ErrorNote>}
      {exportMessage && (
        <div className="rounded-xl bg-good-soft px-4 py-2.5 text-meta font-medium text-good-text">
          {exportMessage}
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <select
          className="field sm:w-auto sm:min-w-[220px]"
          value={activeBenchmarkId}
          onChange={(e) => {
            const nextBench = e.target.value;
            const defaults = runs
              .filter((r) => r.benchmark.id === nextBench && r.urls.video)
              .slice(0, 2)
              .map((r) => r.runDirectory);
            onSetCompareDirs(defaults);
          }}
        >
          {benchmarks.map((b) => (
            <option key={b.id} value={b.id}>
              {b.title}
            </option>
          ))}
        </select>

        <select
          className="field sm:max-w-[320px]"
          value=""
          onChange={(e) => {
            const dir = e.target.value;
            if (!dir) return;
            const base = pickedRuns.map((r) => r.runDirectory);
            if (!base.includes(dir) && base.length < 4) {
              onSetCompareDirs([...base, dir]);
            }
          }}
        >
          <option value="">+ Add run ({pickedRuns.length}/4)…</option>
          {sameBenchRuns
            .filter((r) => !pickedRuns.some((p) => p.runDirectory === r.runDirectory))
            .slice(0, 40)
            .map((r) => (
              <option key={r.runDirectory} value={r.runDirectory}>
                {r.model.id} · {r.runner?.backendLabel ?? r.runner?.modelSource ?? "Unrecorded"} ({formatShortDate(r.createdAt)})
              </option>
            ))}
        </select>
      </div>

      {pickedRuns.length === 0 ? (
        <div className="surface">
          <Empty>Pick 2–4 visual runs from Gallery or above to compare side by side.</Empty>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {pickedRuns.map((run, idx) => {
            const backend = run.runner?.backendLabel ?? run.runner?.modelSource ?? "Unrecorded";
            const fps = run.capture?.video?.quality?.measuredFps;
            return (
              <article key={run.runDirectory} className="surface flex flex-col overflow-hidden">
                <header className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-body font-medium">{run.model.id}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-label text-muted-foreground">
                      <Badge tone="neutral">{backend}</Badge>
                      <span className="tnum">
                        {fps ? `${fps} fps · ` : ""}
                        {formatShortDate(run.createdAt)}
                      </span>
                    </div>
                  </div>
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

                <div className="aspect-video w-full bg-[#0b0d12]">
                  {mode === "html" && run.urls.html ? (
                    <iframe
                      sandbox="allow-scripts"
                      src={run.urls.html}
                      title={run.model.id}
                      className="size-full border-0"
                    />
                  ) : run.urls.video ? (
                    <video
                      ref={(el) => {
                        videoRefs.current[idx] = el;
                      }}
                      src={run.urls.video}
                      poster={run.urls.preview ?? undefined}
                      autoPlay
                      muted
                      loop
                      playsInline
                      controls
                      className="size-full object-cover"
                    />
                  ) : (
                    <div className="grid size-full place-items-center text-meta text-faint">No captured video</div>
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
