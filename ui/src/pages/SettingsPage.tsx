import { useState } from "react";
import { RefreshCw } from "lucide-react";

import { api, queryClient, useBenchmarks, useProviders, usePublishStatus, useRuns, useSystem } from "@/api";
import { cn, formatBytes } from "@/lib/utils";
import type { BenchmarkRecord } from "../../../src/lib/types.ts";
import { Profiles } from "@/components/Profiles";
import { Badge, Btn, Count, ErrorNote, Page, Panel, Status } from "@/components/shell";

type TopicId = "publishing" | "providers" | "benchmarks" | "profiles" | "system";

export function SettingsPage() {
  const [topic, setTopic] = useState<TopicId>("publishing");
  const { data: pubData, refetch: refetchPub } = usePublishStatus();
  const { data: provData } = useProviders();
  const { data: benchData } = useBenchmarks();
  const { data: runsData } = useRuns();
  const { data: sysData, refetch: refetchSys } = useSystem();

  const [publishing, setPublishing] = useState(false);
  const [pubResult, setPubResult] = useState<string | null>(null);
  const [pubError, setPubError] = useState<string | null>(null);
  const [refreshingProv, setRefreshingProv] = useState(false);
  const [checkingDeps, setCheckingDeps] = useState(false);

  // Inline benchmark editor state
  const [editingBench, setEditingBench] = useState<BenchmarkRecord | null>(null);
  const [savingBench, setSavingBench] = useState(false);
  const [benchError, setBenchError] = useState<string | null>(null);

  const pub = pubData?.publish;
  const providers = provData?.providers ?? [];
  const benchmarks = benchData?.benchmarks ?? [];
  const runs = runsData?.runs ?? [];

  const topics: Array<{ id: TopicId; label: string; badge?: number }> = [
    { id: "publishing", label: "Publishing", badge: pub?.unpublishedRuns || undefined },
    { id: "providers", label: "Providers & local" },
    { id: "benchmarks", label: "Benchmarks" },
    { id: "profiles", label: "Profiles" },
    { id: "system", label: "System & paths" },
  ];

  const handlePublish = async () => {
    setPublishing(true);
    setPubResult(null);
    setPubError(null);
    try {
      const { result } = await api.publish();
      setPubResult(
        `Exported ${result.totalRuns} runs (${result.exportedFiles} files, ${formatBytes(result.exportBytes)}) to public/export in ${(result.durationMs / 1000).toFixed(1)}s. Commit and push to update localai.eeshans.com.`,
      );
      await refetchPub();
      await queryClient.invalidateQueries({ queryKey: ["runs"] });
    } catch (e) {
      setPubError(e instanceof Error ? e.message : String(e));
    } finally {
      setPublishing(false);
    }
  };

  const handleRefreshProviders = async () => {
    setRefreshingProv(true);
    try {
      await api.refreshProviders();
    } finally {
      setRefreshingProv(false);
    }
  };

  const handleCheckDeps = async () => {
    setCheckingDeps(true);
    try {
      await api.checkDeps();
      await refetchSys();
    } finally {
      setCheckingDeps(false);
    }
  };

  const handleSaveBenchmark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBench) return;
    setSavingBench(true);
    setBenchError(null);
    try {
      await api.saveBenchmark({
        id: editingBench.id,
        title: editingBench.title,
        description: editingBench.description,
        prompt: editingBench.prompt,
      });
      await queryClient.invalidateQueries({ queryKey: ["benchmarks"] });
      setEditingBench(null);
    } catch (err) {
      setBenchError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingBench(false);
    }
  };

  return (
    <Page
      full={false}
      title="Settings"
      subtitle="Manage providers, benchmarks, profiles and publishing"
    >
      <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-[190px_1fr]">
        <ul className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:flex-col md:px-0">
          {topics.map((t) => (
            <li key={t.id} className="shrink-0">
              <button
                type="button"
                onClick={() => setTopic(t.id)}
                className={cn(
                  "flex w-auto items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-meta whitespace-nowrap transition-colors md:w-full",
                  topic === t.id
                    ? "bg-card font-medium text-foreground shadow-(--shadow-card)"
                    : "text-ink-2 hover:bg-muted hover:text-foreground",
                )}
              >
                <span>{t.label}</span>
                {t.badge ? <Badge tone="warn" className="tnum">{t.badge}</Badge> : null}
              </button>
            </li>
          ))}
        </ul>

        <div className="flex min-w-0 flex-col gap-4">
          {topic === "profiles" && <Profiles />}
          {topic === "publishing" && (
            <Panel
              title="Public gallery · localai.eeshans.com"
              actions={
                pub ? (
                  pub.unpublishedRuns > 0 ? (
                    <Badge tone="warn" className="tnum">{pub.unpublishedRuns} new runs</Badge>
                  ) : (
                    <Badge tone="good">Up to date</Badge>
                  )
                ) : null
              }
            >
              <ul className="divide-y">
                <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="text-body font-medium">Static gallery export (GitHub Pages)</div>
                    <p className="mt-0.5 text-label text-muted-foreground">
                      Writes compact 960px WebP thumbnails, CSP-hardened HTML, and manifest.json to <code className="font-mono">public/export/</code>. Commit and push <code className="font-mono">main</code> to publish.
                    </p>
                  </div>
                  <Btn
                    variant="primary"
                    size="sm"
                    className="w-full sm:w-auto"
                    disabled={publishing}
                    onClick={handlePublish}
                  >
                    {publishing
                      ? "Exporting…"
                      : pub && pub.unpublishedRuns > 0
                        ? `Export ${pub.unpublishedRuns} new runs`
                        : "Refresh public/export"}
                  </Btn>
                </li>
                {pubResult && (
                  <li className="bg-good-soft px-4 py-2.5 text-label font-medium text-good-text">{pubResult}</li>
                )}
                {pubError && (
                  <li className="px-4 py-3">
                    <ErrorNote>{pubError}</ErrorNote>
                  </li>
                )}
                <li className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-body font-medium">Privacy &amp; offline CSP audit</div>
                    <p className="mt-0.5 text-label text-muted-foreground">
                      Injects a strict offline Content-Security-Policy into every exported HTML file and strips prompts, logs, local paths, and credentials.
                    </p>
                  </div>
                  <Badge tone={pub?.privacyAuditPassed === false ? "bad" : "good"}>
                    {pub?.privacyAuditPassed === false ? "Blocked" : "Passed"}
                  </Badge>
                </li>
                <li className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-body font-medium">Current export size</div>
                    <p className="mt-0.5 text-label text-muted-foreground">
                      {pub ? `${pub.publishedRuns} of ${pub.totalRuns} visual runs exported` : "Calculating…"}
                    </p>
                  </div>
                  <span className="shrink-0 text-label text-ink-2 tnum">
                    {pub ? `${formatBytes(pub.exportBytes)} (${pub.exportFiles} files)` : "—"}
                  </span>
                </li>
              </ul>
            </Panel>
          )}

          {topic === "providers" && (
            <>
              <Panel
                title="Local servers"
                actions={
                  <Btn variant="outline" size="xs" disabled={refreshingProv} onClick={handleRefreshProviders}>
                    <RefreshCw className={cn("size-3", refreshingProv && "animate-spin")} /> Refresh
                  </Btn>
                }
              >
                <ul className="divide-y">
                  {providers
                    .filter((p) => p.backend.location === "local")
                    .map((p) => (
                      <li key={p.provider} className="flex items-center justify-between gap-4 px-4 py-3">
                        <div className="min-w-0">
                          <div className="text-body font-medium">
                            {p.provider}{" "}
                            {p.backend.endpoint && (
                              <span className="font-mono text-label font-normal text-muted-foreground">
                                {p.backend.endpoint}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-label text-muted-foreground">
                            {p.models.length > 0
                              ? p.models.map((m) => m.id).join(" · ")
                              : "Start server to discover installed models"}
                          </p>
                        </div>
                        <Status tone={p.backend.status === "online" ? "good" : "idle"}>
                          {p.backend.status ?? "unknown"}
                        </Status>
                      </li>
                    ))}
                </ul>
              </Panel>

              <Panel
                title="Cloud providers (via Pi auth)"
                count={providers.filter((p) => p.backend.location !== "local").length}
              >
                <ul className="divide-y">
                  {providers
                    .filter((p) => p.backend.location !== "local")
                    .map((p) => (
                      <li key={p.provider} className="flex items-center justify-between gap-4 px-4 py-3">
                        <div className="min-w-0">
                          <div className="text-body font-medium">{p.provider}</div>
                          <p className="mt-0.5 truncate text-label text-muted-foreground">
                            {p.models.slice(0, 4).map((m) => m.id).join(" · ")}
                          </p>
                        </div>
                        <Count>{p.models.length}</Count>
                      </li>
                    ))}
                </ul>
              </Panel>
            </>
          )}

          {topic === "benchmarks" && (
            <>
              <Panel
                title="Benchmark prompts"
                count={benchmarks.length}
                actions={
                  <Btn
                    variant="outline"
                    size="xs"
                    onClick={() => setEditingBench({ id: "", kind: "visual", title: "", description: "", prompt: "" })}
                  >
                    + New benchmark
                  </Btn>
                }
              >
                <ul className="divide-y">
                  {benchmarks.map((b) => {
                    const count = runs.filter((r) => r.benchmark.id === b.id).length;
                    return (
                      <li key={b.id} className="flex items-start justify-between gap-4 px-4 py-3">
                        <div className="min-w-0">
                          <div className="text-body font-medium">
                            {b.title}{" "}
                            <span className="font-mono text-micro font-normal text-faint">benchmarks/{b.id}.md</span>
                          </div>
                          <p className="mt-0.5 text-label text-muted-foreground">{b.description}</p>
                          {b.id === "ridgecrest" && b.sourcePath && (
                            <button
                              className="mt-1 text-label font-medium text-primary hover:underline"
                              onClick={() => void api.revealPath(b.sourcePath!.replace(/\.md$/, "/evaluator"))}
                            >
                              Grading files ↗
                            </button>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Count>{count}</Count>
                          <Btn variant="ghost" size="xs" onClick={() => setEditingBench({ ...b })}>
                            Edit
                          </Btn>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </Panel>

              {editingBench && (
                <Panel title={editingBench.id ? `Edit ${editingBench.id}` : "New visual benchmark"}>
                  <form onSubmit={handleSaveBenchmark} className="flex flex-col gap-3 p-4">
                    {benchError && <ErrorNote>{benchError}</ErrorNote>}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-label text-muted-foreground">ID (slug)</label>
                        <input
                          className="field font-mono"
                          placeholder="alpine-lake"
                          value={editingBench.id}
                          onChange={(e) => setEditingBench({ ...editingBench, id: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-label text-muted-foreground">Title</label>
                        <input
                          className="field"
                          placeholder="Alpine Lake"
                          value={editingBench.title}
                          onChange={(e) => setEditingBench({ ...editingBench, title: e.target.value })}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-label text-muted-foreground">Description</label>
                      <input
                        className="field"
                        value={editingBench.description}
                        onChange={(e) => setEditingBench({ ...editingBench, description: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-label text-muted-foreground">Prompt</label>
                      <textarea
                        rows={8}
                        className="field h-auto py-2 font-mono text-label leading-relaxed"
                        value={editingBench.prompt}
                        onChange={(e) => setEditingBench({ ...editingBench, prompt: e.target.value })}
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <Btn variant="outline" size="sm" onClick={() => setEditingBench(null)}>Cancel</Btn>
                      <Btn type="submit" variant="primary" size="sm" disabled={savingBench}>
                        {savingBench ? "Saving…" : "Save benchmark"}
                      </Btn>
                    </div>
                  </form>
                </Panel>
              )}
            </>
          )}

          {topic === "system" && (
            <>
              <Panel
                title="Runtime & dependencies"
                actions={
                  <Btn variant="outline" size="xs" disabled={checkingDeps} onClick={handleCheckDeps}>
                    {checkingDeps ? "Checking…" : "Check npm"}
                  </Btn>
                }
              >
                <ul className="divide-y">
                  <li className="flex items-center justify-between gap-4 px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-body font-medium">OS write confinement</div>
                      <p className="mt-0.5 text-label text-muted-foreground">
                        {sysData?.confinement.available
                          ? `${sysData.confinement.runtime} (${sysData.confinement.executable})`
                          : sysData?.confinement.error ?? "Checking…"}
                      </p>
                    </div>
                    <Badge tone={sysData?.confinement.available ? "good" : "bad"}>
                      {sysData?.confinement.available ? "Active" : "Unavailable"}
                    </Badge>
                  </li>
                  <li className="flex items-center justify-between gap-4 px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-body font-medium">Dependencies &amp; Pi SDK</div>
                      <p className="mt-0.5 text-label text-muted-foreground">
                        {sysData?.dependencyNotice ?? "All checked dependencies are current."}
                      </p>
                    </div>
                    <Badge tone={sysData?.dependencyNotice ? "warn" : "good"}>
                      {sysData?.dependencyNotice ? "Update available" : "Current"}
                    </Badge>
                  </li>
                  {sysData?.stats && (
                    <li className="flex items-center justify-between gap-4 px-4 py-3">
                      <div className="min-w-0">
                        <div className="text-body font-medium">Host machine</div>
                        <p className="mt-0.5 text-label text-muted-foreground">
                          {sysData.stats.cpuModel} · {sysData.stats.memoryTotalGb} GB RAM
                        </p>
                      </div>
                      <Badge tone="neutral">{sysData.stats.platform}</Badge>
                    </li>
                  )}
                </ul>
              </Panel>

              <Panel title="Paths">
                <ul className="divide-y">
                  {(sysData?.paths ?? []).map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-4 px-4 py-3">
                      <div className="min-w-0">
                        <div className="text-body font-medium">{p.label}</div>
                        <p className="mt-0.5 truncate font-mono text-label text-muted-foreground">{p.path}</p>
                      </div>
                      <Btn variant="outline" size="xs" onClick={() => void api.revealPath(p.path)}>
                        Finder
                      </Btn>
                    </li>
                  ))}
                </ul>
              </Panel>
            </>
          )}
        </div>
      </div>
    </Page>
  );
}
