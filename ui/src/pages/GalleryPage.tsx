import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";

import { IS_STATIC_MODE, useBenchmarks, useRuns, type EnrichedRun } from "@/api";
import { cn, formatShortDate } from "@/lib/utils";
import { RunDetail } from "@/components/RunDetail";
import { Badge, Btn, Count, Empty, ErrorNote, Key, Page, Status } from "@/components/shell";

export function GalleryPage({
  selectedBenchmark,
  onSelectBenchmark,
  compareDirs,
  onToggleCompare,
  onClearCompare,
}: {
  selectedBenchmark: string;
  onSelectBenchmark: (id: string) => void;
  compareDirs: string[];
  onToggleCompare: (dir: string) => void;
  onClearCompare: () => void;
}) {
  const navigate = useNavigate();
  const { data: runsData, isLoading, error, refetch } = useRuns();
  const { data: benchData } = useBenchmarks();
  const runs = runsData?.runs ?? [];
  const benchmarks = benchData?.benchmarks ?? [];
  const unpublished = runsData?.unpublishedCount ?? 0;

  const [backendFilter, setBackendFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"newest" | "model" | "fps">("newest");
  const [limit, setLimit] = useState(24);
  const [detailDir, setDetailDir] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const backends = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of runs) {
      const b = r.runner?.backendLabel ?? r.runner?.modelSource ?? "Unrecorded";
      counts.set(b, (counts.get(b) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  }, [runs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = runs.filter((r) => {
      if (selectedBenchmark !== "all" && r.benchmark.id !== selectedBenchmark) return false;
      const b = r.runner?.backendLabel ?? r.runner?.modelSource ?? "Unrecorded";
      if (backendFilter !== "all" && b !== backendFilter) return false;
      if (q) {
        const hay = `${r.model.id} ${b} ${r.benchmark.title}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (sort === "model") list = [...list].sort((a, b) => a.model.id.localeCompare(b.model.id));
    else if (sort === "fps") {
      list = [...list].sort(
        (a, b) =>
          (b.capture?.preview?.quality?.measuredFps ?? b.capture?.video?.quality?.measuredFps ?? -1) -
          (a.capture?.preview?.quality?.measuredFps ?? a.capture?.video?.quality?.measuredFps ?? -1),
      );
    }
    return list;
  }, [runs, selectedBenchmark, backendFilter, search, sort]);

  const shown = filtered.slice(0, limit);
  const remaining = Math.max(0, filtered.length - shown.length);
  const detailRun = useMemo(
    () => (detailDir ? runs.find((r) => r.runDirectory === detailDir) ?? null : null),
    [detailDir, runs],
  );

  const pageTitle =
    selectedBenchmark === "all"
      ? "Gallery"
      : benchmarks.find((b) => b.id === selectedBenchmark)?.title ?? "Gallery";

  return (
    <Page
      title={pageTitle}
      subtitle={
        <span className="tnum">
          {filtered.length} visual run{filtered.length === 1 ? "" : "s"}
          <span className="hidden md:inline"> · hover any card to preview motion</span>
        </span>
      }
      actions={
        <>
          {compareDirs.length >= 2 && (
            <div className="inline-flex items-center gap-2 rounded-lg border bg-card py-1 pr-1.5 pl-2.5 text-meta shadow-(--shadow-card)">
              <span className="size-1.5 rounded-full bg-primary" />
              <span className="tnum">
                <b>{compareDirs.length}</b> picked
              </span>
              <Btn variant="ghost" size="xs" onClick={onClearCompare}>Clear</Btn>
              <Btn variant="primary" size="xs" onClick={() => void navigate({ to: "/compare" })}>
                Compare <Key className="border-primary-foreground/40 bg-transparent text-primary-foreground/85">c</Key>
              </Btn>
            </div>
          )}
          {!IS_STATIC_MODE && unpublished > 0 && (
            <Btn
              variant="outline"
              size="sm"
              className="hidden md:inline-flex"
              onClick={() => void navigate({ to: "/settings" })}
            >
              <span className="size-1.5 rounded-full bg-warn" />
              <span className="tnum">{unpublished} unpublished</span>
            </Btn>
          )}
          {!IS_STATIC_MODE && unpublished === 0 && runs.length > 0 && (
            <span className="hidden md:inline-flex">
              <Status tone="good">Published</Status>
            </span>
          )}
        </>
      }
    >
      {error && <ErrorNote retry={() => void refetch()}>{error instanceof Error ? error.message : String(error)}</ErrorNote>}

      {/* Benchmark pills — horizontal scroll strip on phone */}
      <div className="no-scrollbar -mx-4 flex flex-nowrap gap-1 overflow-x-auto px-4 pb-0.5 md:mx-0 md:flex-wrap md:px-0">
        <button
          type="button"
          onClick={() => {
            onSelectBenchmark("all");
            setLimit(24);
          }}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-meta whitespace-nowrap transition-colors",
            selectedBenchmark === "all"
              ? "bg-card font-medium text-foreground shadow-(--shadow-card)"
              : "text-ink-2 hover:bg-muted hover:text-foreground",
          )}
        >
          All <span className="text-micro text-muted-foreground tnum">{runs.length}</span>
        </button>
        {benchmarks.map((b) => {
          const count = runs.filter((r) => r.benchmark.id === b.id).length;
          const active = selectedBenchmark === b.id;
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => {
                onSelectBenchmark(b.id);
                setLimit(24);
              }}
              className={cn(
                "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-meta whitespace-nowrap transition-colors",
                active
                  ? "bg-card font-medium text-foreground shadow-(--shadow-card)"
                  : "text-ink-2 hover:bg-muted hover:text-foreground",
              )}
            >
              {b.title} <span className="text-micro text-muted-foreground tnum">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Filter row */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1 sm:max-w-[300px]">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <input
            ref={searchRef}
            id="gallery-search"
            className="field pr-8 pl-8"
            placeholder="Filter model or backend…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setLimit(24);
            }}
          />
          <Key className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2">/</Key>
        </div>
        <div className="flex gap-2">
          <select
            className="field flex-1 sm:w-auto sm:min-w-[144px]"
            value={backendFilter}
            onChange={(e) => setBackendFilter(e.target.value)}
          >
            <option value="all">All backends</option>
            {backends.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
          <select
            className="field flex-1 sm:w-auto sm:min-w-[126px]"
            value={sort}
            onChange={(e) => setSort(e.target.value as "newest" | "model" | "fps")}
          >
            <option value="newest">Newest first</option>
            <option value="model">Model A–Z</option>
            <option value="fps">Highest FPS</option>
          </select>
        </div>
      </div>

      {isLoading && runs.length === 0 ? (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="surface aspect-video animate-pulse bg-muted/60" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="surface">
          <Empty>No visual runs match the current filter.</Empty>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {shown.map((run) => (
              <RunCard
                key={run.runDirectory}
                run={run}
                picked={compareDirs.includes(run.runDirectory)}
                onOpen={() => setDetailDir(run.runDirectory)}
                onTogglePick={() => onToggleCompare(run.runDirectory)}
              />
            ))}
          </div>
          {remaining > 0 && (
            <div className="flex justify-center pt-1">
              <Btn variant="outline" size="sm" onClick={() => setLimit((n) => n + 36)}>
                <Count>{remaining}</Count> more runs · Show more
              </Btn>
            </div>
          )}
        </>
      )}

      <RunDetail
        run={detailRun}
        inCompare={detailRun ? compareDirs.includes(detailRun.runDirectory) : false}
        onClose={() => setDetailDir(null)}
        onToggleCompare={onToggleCompare}
        onContinued={() => void navigate({ to: "/live" })}
      />
    </Page>
  );
}

function RunCard({
  run,
  picked,
  onOpen,
  onTogglePick,
}: {
  run: EnrichedRun;
  picked: boolean;
  onOpen: () => void;
  onTogglePick: () => void;
}) {
  const hoverTimerRef = useRef<number | null>(null);
  const [livePreview, setLivePreview] = useState(false);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const backend = run.runner?.backendLabel ?? run.runner?.modelSource ?? "Unrecorded";
  const fps = run.capture?.preview?.quality?.measuredFps ?? run.capture?.video?.quality?.measuredFps;

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const startHover = () => {
    if (!run.urls.html) return;
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      setLivePreview(true);
    }, 150);
  };

  const stopHover = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setLivePreview(false);
    setIframeLoaded(false);
  };

  return (
    <article
      onMouseEnter={startHover}
      onMouseLeave={stopHover}
      className={cn(
        "group surface flex flex-col overflow-hidden transition-shadow",
        picked ? "ring-2 ring-primary" : "hover:ring-1 hover:ring-primary/45",
      )}
    >
      <div className="relative aspect-video cursor-pointer overflow-hidden bg-well" onClick={onOpen}>
        {run.urls.preview ? (
          <img src={run.urls.preview} alt={run.model.id} loading="lazy" className="size-full object-cover" />
        ) : (
          <div className="grid size-full place-items-center text-label text-faint">No preview captured</div>
        )}
        {livePreview && run.urls.html && (
          <iframe
            sandbox="allow-scripts"
            src={run.urls.html}
            title={`${run.model.id} live preview`}
            onLoad={() => setIframeLoaded(true)}
            className={cn(
              "pointer-events-none absolute inset-0 size-full border-0 transition-opacity duration-150",
              iframeLoaded ? "opacity-100" : "opacity-0",
            )}
          />
        )}
        <div className="pointer-events-none absolute inset-x-2 top-2 flex items-center justify-between">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePick();
            }}
            title="Select for Compare"
            className={cn(
              "pointer-events-auto grid size-5.5 place-items-center rounded-md border text-label text-white transition-opacity",
              picked
                ? "border-primary bg-primary opacity-100"
                : "border-white/35 bg-black/55 opacity-100 md:opacity-0 md:group-hover:opacity-100",
            )}
          >
            {picked ? "✓" : "+"}
          </button>
          {fps && (
            <span className="rounded-md bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-white/95 tnum">
              {fps} fps
            </span>
          )}
        </div>
      </div>

      <div className="flex min-w-0 cursor-pointer flex-col gap-1 px-3 py-2.5" onClick={onOpen}>
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="truncate text-body font-medium" title={run.model.id}>
            {run.model.id}
          </span>
          {run.status === "failed" ? (
            <Badge tone="bad">Failed</Badge>
          ) : !IS_STATIC_MODE && !run.published ? (
            <span className="size-1.5 shrink-0 rounded-full bg-warn" title="Local only — not yet published" />
          ) : null}
        </div>
        <div className="flex min-w-0 items-center justify-between gap-2 text-label text-muted-foreground">
          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
            <Badge tone="neutral">{backend}</Badge>
            <span className="truncate">{run.benchmark.title}</span>
          </div>
          <span className="shrink-0 whitespace-nowrap tnum">{formatShortDate(run.createdAt)}</span>
        </div>
      </div>
    </article>
  );
}
