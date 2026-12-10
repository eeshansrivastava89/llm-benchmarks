import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";

import { api, queryClient, useBenchmarks, useProviders } from "@/api";
import { cn, formatContextWindow } from "@/lib/utils";
import { Btn, Count, ErrorNote, Key, ModalSheet, Status } from "./shell";

const LAST_PROVIDER_KEY = "visual-bench-last-provider";
const LAST_MODEL_KEY = "visual-bench-last-model";

export function RunComposer({
  open,
  onClose,
  onStarted,
}: {
  open: boolean;
  onClose: () => void;
  onStarted: () => void;
}) {
  const { data: providerData, isLoading: loadingProviders, error: providerErr } = useProviders();
  const { data: benchData } = useBenchmarks();
  const providers = providerData?.providers ?? [];
  const benchmarks = benchData?.benchmarks ?? [];

  const [selectedProvider, setSelectedProvider] = useState<string>(() => localStorage.getItem(LAST_PROVIDER_KEY) || "");
  const [selectedModel, setSelectedModel] = useState<string>(() => localStorage.getItem(LAST_MODEL_KEY) || "");
  const [modelFilter, setModelFilter] = useState("");
  const [selectedBenchmarks, setSelectedBenchmarks] = useState<Set<string>>(() => new Set(["sakura"]));
  const [starting, setStarting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pick a valid online provider when catalog loads
  useEffect(() => {
    if (!providers.length) return;
    const current = providers.find((p) => p.provider === selectedProvider && p.backend.status !== "offline" && p.models.length > 0);
    if (current) {
      if (!current.models.some((m) => m.id === selectedModel)) {
        setSelectedModel(current.models[0]?.id ?? "");
      }
      return;
    }
    const firstValid = providers.find((p) => p.backend.status !== "offline" && p.models.length > 0) ?? providers[0];
    if (firstValid) {
      setSelectedProvider(firstValid.provider);
      setSelectedModel(firstValid.models[0]?.id ?? "");
    }
  }, [providers, selectedProvider, selectedModel]);

  useEffect(() => {
    if (benchmarks.length && selectedBenchmarks.size === 0) {
      setSelectedBenchmarks(new Set([benchmarks[0].id]));
    }
  }, [benchmarks, selectedBenchmarks.size]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.provider === selectedProvider) ?? providers[0] ?? null,
    [providers, selectedProvider],
  );

  const visibleModels = useMemo(() => {
    const list = activeProvider?.models ?? [];
    const q = modelFilter.trim().toLowerCase();
    return q ? list.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)) : list;
  }, [activeProvider, modelFilter]);

  const activeModel = useMemo(
    () => (activeProvider?.models ?? []).find((m) => m.id === selectedModel) ?? visibleModels[0] ?? null,
    [activeProvider, selectedModel, visibleModels],
  );

  const canStart = Boolean(
    activeProvider &&
    activeModel &&
    !activeModel.unavailableReason &&
    selectedBenchmarks.size > 0 &&
    !starting,
  );

  const handleStart = async () => {
    if (!canStart || !activeProvider || !activeModel) return;
    setStarting(true);
    setError(null);
    try {
      localStorage.setItem(LAST_PROVIDER_KEY, activeProvider.provider);
      localStorage.setItem(LAST_MODEL_KEY, activeModel.id);
      const benchmarkIds = benchmarks.filter((b) => selectedBenchmarks.has(b.id)).map((b) => b.id);
      const res = await api.startRun({
        provider: activeProvider.provider,
        modelId: activeModel.id,
        benchmarkIds,
      });
      queryClient.setQueryData(["live"], res);
      onClose();
      onStarted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  // Cmd/Ctrl+Enter starts the run while composer is open
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canStart) {
        e.preventDefault();
        void handleStart();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await api.getProviders(true);
      queryClient.setQueryData(["providers"], fresh);
    } finally {
      setRefreshing(false);
    }
  };

  const toggleBenchmark = (id: string) => {
    setSelectedBenchmarks((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isLocal = activeProvider?.backend.location === "local";

  return (
    <ModalSheet open={open} onClose={onClose}>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3 md:px-5 md:py-3.5">
        <div className="min-w-0">
          <h2 className="truncate text-lead font-semibold">New benchmark run</h2>
          <p className="text-label text-muted-foreground">
            Confined Pi RPC · auto-captures 60fps media &amp; updates Gallery live
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Btn variant="ghost" size="sm" onClick={handleRefresh} disabled={refreshing} title="Refresh live providers">
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
            <span className="hidden sm:inline">Refresh</span>
          </Btn>
          <Btn variant="ghost" size="sm" onClick={onClose}>
            Close <Key>Esc</Key>
          </Btn>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-5">
        {(error || providerErr) && (
          <div className="mb-3">
            <ErrorNote>{error ?? (providerErr instanceof Error ? providerErr.message : String(providerErr))}</ErrorNote>
          </div>
        )}

        {loadingProviders && providers.length === 0 ? (
          <div className="py-10 text-center text-meta text-muted-foreground">Discovering Pi &amp; local providers…</div>
        ) : (
          <>
            {/* Desktop 2-column Provider + Model picker */}
            <div className="mb-4 hidden gap-3.5 md:grid md:grid-cols-[220px_1fr]">
              <div className="flex h-[268px] flex-col overflow-hidden rounded-xl border bg-card">
                <div className="flex items-center justify-between border-b bg-well px-3 py-1.5 text-label font-medium text-muted-foreground">
                  <span>1. Provider</span>
                  <span className="tnum">{providers.length}</span>
                </div>
                <ul className="flex-1 overflow-y-auto p-1.5">
                  {providers.map((p) => {
                    const offline = p.backend.status === "offline";
                    const selected = p.provider === activeProvider?.provider;
                    return (
                      <li key={p.provider}>
                        <button
                          type="button"
                          disabled={offline || p.models.length === 0}
                          onClick={() => {
                            setSelectedProvider(p.provider);
                            setModelFilter("");
                            setSelectedModel(p.models[0]?.id ?? "");
                          }}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-meta transition-colors disabled:opacity-45",
                            selected ? "bg-primary-soft font-medium text-primary-text" : "hover:bg-muted",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                p.backend.location === "local"
                                  ? offline ? "bg-faint" : "bg-good"
                                  : "bg-primary",
                              )}
                            />
                            <span className="truncate">{p.provider}</span>
                          </span>
                          <span className="text-label text-muted-foreground tnum">
                            {offline ? "offline" : p.models.length}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div className="flex h-[268px] flex-col overflow-hidden rounded-xl border bg-card">
                <div className="flex items-center justify-between gap-2 border-b bg-well px-3 py-1.5 text-label font-medium text-muted-foreground">
                  <span className="truncate">2. Model ({activeProvider?.provider ?? "—"})</span>
                  <input
                    className="field h-6.5 w-44 text-label"
                    placeholder="Filter models…"
                    value={modelFilter}
                    onChange={(e) => setModelFilter(e.target.value)}
                  />
                </div>
                <ul className="flex-1 overflow-y-auto p-1.5">
                  {visibleModels.map((m) => {
                    const selected = m.id === activeModel?.id;
                    return (
                      <li key={m.id}>
                        <button
                          type="button"
                          disabled={Boolean(m.unavailableReason)}
                          onClick={() => setSelectedModel(m.id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-meta transition-colors disabled:opacity-45",
                            selected ? "bg-primary-soft font-medium text-primary-text" : "hover:bg-muted",
                          )}
                        >
                          <span className="min-w-0">
                            <span className="block truncate">{m.id}</span>
                            <span className="mt-0.5 flex flex-wrap gap-2 text-micro font-normal text-muted-foreground">
                              <span>{m.input.includes("image") ? "text + image" : "text"}</span>
                              {m.reasoning && <span>reasoning</span>}
                              {m.localModelPolicy && (
                                <span>
                                  output: {m.localModelPolicy.output} · thinking: {m.localModelPolicy.thinking}
                                </span>
                              )}
                              {m.unavailableReason && <span className="text-bad-text">{m.unavailableReason}</span>}
                            </span>
                          </span>
                          <span className="shrink-0 text-label text-muted-foreground tnum">
                            {formatContextWindow(m.contextWindow)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>

            {/* Phone zero-nested-scroll dropdowns */}
            <div className="mb-4 flex flex-col gap-3 md:hidden">
              <div>
                <label className="mb-1 block text-label font-medium text-muted-foreground">1. Provider</label>
                <select
                  className="field"
                  value={activeProvider?.provider ?? ""}
                  onChange={(e) => {
                    const next = providers.find((p) => p.provider === e.target.value);
                    setSelectedProvider(e.target.value);
                    setSelectedModel(next?.models[0]?.id ?? "");
                  }}
                >
                  {providers.map((p) => (
                    <option key={p.provider} value={p.provider} disabled={p.backend.status === "offline" || p.models.length === 0}>
                      {p.provider} {p.backend.status === "offline" ? "(offline)" : `(${p.models.length})`}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-label font-medium text-muted-foreground">2. Model</label>
                <select
                  className="field"
                  value={activeModel?.id ?? ""}
                  onChange={(e) => setSelectedModel(e.target.value)}
                >
                  {(activeProvider?.models ?? []).map((m) => (
                    <option key={m.id} value={m.id} disabled={Boolean(m.unavailableReason)}>
                      {m.id} · {formatContextWindow(m.contextWindow)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mb-2 flex items-center justify-between">
              <span className="text-meta font-medium text-ink-2">3. Visual benchmark(s)</span>
              <div className="flex gap-1.5">
                <Btn variant="ghost" size="xs" onClick={() => setSelectedBenchmarks(new Set(benchmarks.map((b) => b.id)))}>
                  Select all {benchmarks.length}
                </Btn>
                <Btn variant="ghost" size="xs" onClick={() => setSelectedBenchmarks(new Set())}>
                  Clear
                </Btn>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              {benchmarks.map((b) => {
                const checked = selectedBenchmarks.has(b.id);
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => toggleBenchmark(b.id)}
                    className={cn(
                      "flex items-start gap-2.5 rounded-xl border p-2.5 text-left transition-colors",
                      checked ? "border-primary bg-primary-soft" : "bg-card hover:border-ink-4",
                    )}
                  >
                    <Count tone={checked ? "accent" : undefined} className="mt-0.5">
                      {checked ? "✓" : ""}
                    </Count>
                    <span className="min-w-0">
                      <span className="block text-meta font-medium text-foreground">{b.title}</span>
                      <span className="mt-0.5 block text-micro leading-snug text-muted-foreground">{b.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 rounded-xl bg-well px-3 py-2.5 text-label text-ink-2">
              <span><b>Isolation:</b> OS write confinement (sandbox-exec)</span>
              <span><b>Mode:</b> Pi RPC + follow-ups</span>
              <span>
                <b>Policy:</b>{" "}
                {isLocal && activeModel?.localModelPolicy
                  ? `output ${activeModel.localModelPolicy.output} · thinking ${activeModel.localModelPolicy.thinking} · auto-unload`
                  : "cloud provider"}
              </span>
              {selectedBenchmarks.size > 1 && (
                <span><b>Queue:</b> {isLocal ? "sequential (GPU-safe)" : "queued sweep"}</span>
              )}
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t bg-card px-4 py-3 md:flex-row md:items-center md:justify-between md:px-5">
        <div className="min-w-0 truncate">
          {canStart && activeProvider && activeModel ? (
            <Status tone="good">
              <span className="truncate">
                {activeProvider.provider}/{activeModel.id} · {selectedBenchmarks.size} benchmark
                {selectedBenchmarks.size === 1 ? "" : "s"}
              </span>
            </Status>
          ) : (
            <Status tone="warn">Choose an available model and at least one benchmark</Status>
          )}
        </div>
        <div className="flex gap-2">
          <Btn variant="outline" size="md" className="md:h-8 md:text-meta" onClick={onClose}>
            Cancel
          </Btn>
          <Btn
            variant="primary"
            size="md"
            className="flex-1 md:h-8 md:flex-none md:text-meta"
            disabled={!canStart}
            onClick={handleStart}
          >
            {starting ? "Starting…" : "Start run"} <Key className="border-primary-foreground/40 bg-transparent text-primary-foreground/85">⌘↵</Key>
          </Btn>
        </div>
      </div>
    </ModalSheet>
  );
}
