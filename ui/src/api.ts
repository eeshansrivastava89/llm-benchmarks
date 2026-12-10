import { keepPreviousData, QueryClient, useQuery } from "@tanstack/react-query";
import type { LiveRunSnapshot } from "../../server/pi-rpc-runner.ts";
import type { PublishResult, PublishStatus } from "../../server/r2-publish.ts";
import type { BenchmarkRecord, RunMetadata } from "../../src/lib/types.ts";

export const IS_STATIC_MODE = import.meta.env.VITE_STATIC_MODE === "true";
const STATIC_MANIFEST_URL =
  import.meta.env.VITE_PUBLIC_MANIFEST_URL ||
  (import.meta.env.VITE_PUBLIC_MEDIA_BASE_URL
    ? `${String(import.meta.env.VITE_PUBLIC_MEDIA_BASE_URL).replace(/\/+$/, "")}/manifest.json`
    : "./export/manifest.json");

export interface EnrichedRun extends RunMetadata {
  relDir: string;
  published: boolean;
  urls: {
    preview: string | null;
    video: string | null;
    html: string | null;
  };
}

export interface RunsResponse {
  runs: EnrichedRun[];
  unpublishedCount: number;
  captureSettings?: { videoDurationMs: number };
}

export interface ProviderModel {
  id: string;
  name: string;
  provider: string;
  contextWindow: number | null;
  input: string[];
  reasoning: boolean;
  localDiscovery: boolean;
  localModelPolicy: { output: "server" | "pi"; thinking: "server" | "pi" } | null;
  unavailableReason: string | null;
  backend: { location?: string; status?: string; endpoint?: string };
}

export interface ProviderEntry {
  provider: string;
  backend: { location?: string; status?: string; endpoint?: string };
  models: ProviderModel[];
}

export interface ProvidersResponse {
  providers: ProviderEntry[];
  diagnostics: string[];
  error?: string;
}

export interface SystemResponse {
  stats: {
    platform: string;
    cpuModel: string;
    memoryTotalGb: number;
    hostname?: string;
  };
  confinement: { available: boolean; runtime?: string; executable?: string; error?: string };
  dependencyNotice: string | null;
  dependencies: Array<{
    name: string;
    range: string;
    installed: string | null;
    latest: string;
    target: string;
    status: string;
  }> | null;
  paths: Array<{ id: string; label: string; path: string; description: string }>;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error?.message ?? body.error ?? `${res.status} ${res.statusText}`);
  }
  return body as T;
}

let staticManifestPromise: Promise<{
  benchmarks: BenchmarkRecord[];
  runs: EnrichedRun[];
}> | null = null;

async function loadStaticManifest() {
  if (!staticManifestPromise) {
    staticManifestPromise = fetch(STATIC_MANIFEST_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`Could not load manifest (${res.status})`);
        return res.json();
      })
      .then((manifest: { benchmarks?: BenchmarkRecord[]; runs?: RunMetadata[]; mediaBaseUrl?: string }) => {
        const base = (manifest.mediaBaseUrl || import.meta.env.VITE_PUBLIC_MEDIA_BASE_URL || ".").replace(/\/+$/, "");
        const benchmarks = (manifest.benchmarks ?? []).filter((b) => (b.kind ?? "visual") === "visual");
        const runs: EnrichedRun[] = (manifest.runs ?? [])
          .filter((r) => (r.kind ?? "visual") === "visual")
          .map((r) => {
            const dir = r.runDirectory.replace(/^\/+/, "");
            return {
              ...r,
              relDir: dir,
              published: true,
              urls: {
                preview: r.assets?.preview ? `${base}/${dir}/${r.assets.preview}` : null,
                video: r.assets?.videoMp4 ? `${base}/${dir}/${r.assets.videoMp4}` : null,
                html: null,
              },
            };
          });
        return { benchmarks, runs };
      });
  }
  return staticManifestPromise;
}

export const api = {
  getRuns: async (): Promise<RunsResponse> => {
    if (IS_STATIC_MODE) {
      const m = await loadStaticManifest();
      return { runs: m.runs, unpublishedCount: 0 };
    }
    return call<RunsResponse>("/api/runs");
  },
  getBenchmarks: async (): Promise<{ benchmarks: BenchmarkRecord[] }> => {
    if (IS_STATIC_MODE) {
      const m = await loadStaticManifest();
      return { benchmarks: m.benchmarks };
    }
    return call<{ benchmarks: BenchmarkRecord[] }>("/api/benchmarks");
  },
  saveBenchmark: (data: { id: string; title: string; description: string; prompt: string }) =>
    call<{ benchmark: BenchmarkRecord }>(`/api/benchmarks/${encodeURIComponent(data.id)}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  getProviders: (refresh = false) =>
    call<ProvidersResponse>(`/api/providers${refresh ? "?refresh=1" : ""}`),
  getLive: () => call<{ live: LiveRunSnapshot }>("/api/live"),
  startRun: (data: { provider: string; modelId: string; benchmarkIds: string[] }) =>
    call<{ live: LiveRunSnapshot }>("/api/live/start", { method: "POST", body: JSON.stringify(data) }),
  continueRun: (data: { runDirectory: string; provider: string; modelId: string }) =>
    call<{ live: LiveRunSnapshot }>("/api/live/continue", { method: "POST", body: JSON.stringify(data) }),
  sendLiveMessage: (message: string) =>
    call<{ live: LiveRunSnapshot }>("/api/live/message", { method: "POST", body: JSON.stringify({ message }) }),
  stopLive: () => call<{ live: LiveRunSnapshot }>("/api/live/stop", { method: "POST", body: "{}" }),
  closeLive: () => call<{ live: LiveRunSnapshot }>("/api/live/close", { method: "POST", body: "{}" }),
  patchRun: (data: { runDirectory: string; backend?: string; modelId?: string }) =>
    call<{ run: RunMetadata }>("/api/runs", { method: "PATCH", body: JSON.stringify(data) }),
  deleteRun: (runDirectory: string) =>
    call<{ deleted: true }>("/api/runs", { method: "DELETE", body: JSON.stringify({ runDirectory }) }),
  captureRun: (runDirectory?: string, force = false) =>
    call<unknown>("/api/runs/capture", { method: "POST", body: JSON.stringify({ runDirectory, force }) }),
  exportCompare: (runDirectories: string[]) =>
    call<{ path: string; runCount: number; layout: string }>("/api/compare/export", {
      method: "POST",
      body: JSON.stringify({ runDirectories }),
    }),
  getPublishStatus: () => call<{ publish: PublishStatus }>("/api/publish/status"),
  publish: () => call<{ result: PublishResult }>("/api/publish", { method: "POST", body: "{}" }),
  getSystem: () => call<SystemResponse>("/api/system"),
  checkDeps: () => call<{ dependencies: SystemResponse["dependencies"] }>("/api/system/check-deps", { method: "POST", body: "{}" }),
  revealPath: (path: string) => call<{ opened: true }>("/api/reveal", { method: "POST", body: JSON.stringify({ path }) }),
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: !IS_STATIC_MODE,
    },
  },
});

let eventSource: EventSource | null = null;
export function connectEvents(): void {
  if (IS_STATIC_MODE || eventSource || typeof EventSource === "undefined") return;
  eventSource = new EventSource("/api/events");
  let build: string | null = null;

  eventSource.addEventListener("build", (e) => {
    const val = (e as MessageEvent).data;
    if (build && build !== val) location.reload();
    build = val;
  });
  eventSource.addEventListener("runs:changed", () => {
    void queryClient.invalidateQueries({ queryKey: ["runs"] });
    void queryClient.invalidateQueries({ queryKey: ["publish"] });
    void queryClient.invalidateQueries({ queryKey: ["benchmarks"] });
  });
  eventSource.addEventListener("publish:changed", () => {
    void queryClient.invalidateQueries({ queryKey: ["publish"] });
    void queryClient.invalidateQueries({ queryKey: ["runs"] });
  });
  eventSource.addEventListener("live:state", (e) => {
    try {
      const live = JSON.parse((e as MessageEvent).data) as LiveRunSnapshot;
      queryClient.setQueryData(["live"], { live });
    } catch {
      // ignore malformed event
    }
  });
  eventSource.addEventListener("live:preview", () => {
    void queryClient.invalidateQueries({ queryKey: ["live"] });
  });
}

export function useRuns() {
  return useQuery({ queryKey: ["runs"], queryFn: api.getRuns, placeholderData: keepPreviousData });
}
export function useBenchmarks() {
  return useQuery({ queryKey: ["benchmarks"], queryFn: api.getBenchmarks, placeholderData: keepPreviousData });
}
export function useProviders() {
  return useQuery({ queryKey: ["providers"], queryFn: () => api.getProviders(false), enabled: !IS_STATIC_MODE, staleTime: 30_000 });
}
export function useLive() {
  return useQuery({ queryKey: ["live"], queryFn: api.getLive, enabled: !IS_STATIC_MODE, staleTime: Infinity });
}
export function usePublishStatus() {
  return useQuery({ queryKey: ["publish"], queryFn: api.getPublishStatus, enabled: !IS_STATIC_MODE });
}
export function useSystem() {
  return useQuery({ queryKey: ["system"], queryFn: api.getSystem, enabled: !IS_STATIC_MODE });
}
