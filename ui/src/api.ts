import { keepPreviousData, QueryClient, useQuery } from "@tanstack/react-query";
import type { RunConfig } from "../../src/lib/run-config.ts";
import type { RunLibrary, Plan } from "../../server/run-queue.ts";
import type { Profile } from "../../server/profiles.ts";
import type { readRidgecrestReview } from "../../server/ridgecrest-review.ts";
import type { LiveRunSnapshot } from "../../server/pi-rpc-runner.ts";
import type { PublishResult, PublishStatus } from "../../server/publish.ts";
import type { BenchmarkRecord, RunMetadata } from "../../src/lib/types.ts";

export const IS_STATIC_MODE = import.meta.env.VITE_STATIC_MODE === "true";
const STATIC_MANIFEST_URL = "./export/manifest.json";

export interface EnrichedRun extends RunMetadata {
  relDir: string;
  review?: Awaited<ReturnType<typeof readRidgecrestReview>>;
  published: boolean;
  urls: {
    preview: string | null;
    html: string | null;
  };
}

export interface RunsResponse {
  runs: EnrichedRun[];
  unpublishedCount: number;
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

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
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
      .then((manifest: { benchmarks?: BenchmarkRecord[]; runs?: RunMetadata[] }) => {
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
                preview: r.assets?.preview ? `./${dir}/${r.assets.preview}` : null,
                html: r.assets?.html ? `./${dir}/${r.assets.html}` : null,
              },
            };
          });
        return { benchmarks, runs };
      });
  }
  return staticManifestPromise;
}

async function updateLibrary<T>(path: string, data: unknown, method: "POST" | "DELETE" = "POST") {
  const result = await call<T>(path, { method, body: JSON.stringify(data) });
  void queryClient.invalidateQueries({ queryKey: ["plans"] });
  return result;
}

export function usePlans(enabled = true) {
  return useQuery({
    queryKey: ["plans"], queryFn: () => call<RunLibrary>("/api/plans"),
    enabled: enabled && !IS_STATIC_MODE,
    refetchInterval: q => q.state.data?.plans.some(p => p.status === "running" || p.status === "pausing") ? 5000 : false,
  });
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
  refreshProviders: async () => queryClient.setQueryData(["providers"], await api.getProviders(true)),
  saveProfile: (profile: Omit<Profile, "id" | "version"> & Partial<Profile>) => updateLibrary<Profile>("/api/profiles", profile),
  savePlan: (data: RunConfig | { copy: string }) => updateLibrary<Plan>("/api/plans", data),
  deletePlan: (id: string) => updateLibrary(`/api/plans/${encodeURIComponent(id)}`, undefined, "DELETE"),
  pause: (id: string) => updateLibrary("/api/live/pause", { id }),
  startRun: async (data: RunConfig | { id: string; again?: number }) => {
    ensureEventsConnected();
    const result = await updateLibrary<{ live: LiveRunSnapshot; id: string }>("/api/live/start", data);
    queryClient.setQueryData(["live"], { live: result.live });
    return result;
  },
  continueRun: (data: { runDirectory: string; provider: string; modelId: string }) => {
    ensureEventsConnected();
    return call<{ live: LiveRunSnapshot }>("/api/live/continue", { method: "POST", body: JSON.stringify(data) });
  },
  sendLiveMessage: (message: string) => {
    ensureEventsConnected();
    return call<{ live: LiveRunSnapshot }>("/api/live/message", { method: "POST", body: JSON.stringify({ message }) });
  },
  stopLive: () => call<{ live: LiveRunSnapshot }>("/api/live/stop", { method: "POST", body: "{}" }),
  closeLive: () => call<{ live: LiveRunSnapshot }>("/api/live/close", { method: "POST", body: "{}" }),
  patchRun: (data: { runDirectory: string; backend?: string; modelId?: string }) =>
    call<{ run: RunMetadata }>("/api/runs", { method: "PATCH", body: JSON.stringify(data) }),
  deleteRun: (runDirectory: string) =>
    call<{ deleted: true }>("/api/runs", { method: "DELETE", body: JSON.stringify({ runDirectory }) }),
  captureRun: (runDirectory?: string, force = false) =>
    call<unknown>("/api/runs/capture", { method: "POST", body: JSON.stringify({ runDirectory, force }) }),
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
let eventsInitialized = false;
let hasConnectedOnce = false;
let lastBuildId: string | null = null;
let lastSseMessageAt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenCloseTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelayMs = 1_000;

function isSseHealthy(maxSilenceMs = 25_000): boolean {
  if (!eventSource || eventSource.readyState !== EventSource.OPEN) return false;
  if (lastSseMessageAt === 0) return false;
  return Date.now() - lastSseMessageAt < maxSilenceMs;
}

function closeEventSource(): void {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
}

function scheduleReconnect(): void {
  if (IS_STATIC_MODE || reconnectTimer || typeof EventSource === "undefined") return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 5_000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    openEventSource();
  }, delay);
}

function openEventSource(): void {
  if (IS_STATIC_MODE || typeof EventSource === "undefined") return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  if (eventSource && eventSource.readyState !== EventSource.CLOSED) return;

  closeEventSource();
  const es = new EventSource("/api/events");
  eventSource = es;

  const markAlive = () => {
    lastSseMessageAt = Date.now();
  };

  es.addEventListener("open", () => {
    if (eventSource !== es) return;
    markAlive();
    reconnectDelayMs = 1_000;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (hasConnectedOnce) {
      void queryClient.invalidateQueries({ queryKey: ["live"] });
      void queryClient.invalidateQueries({ queryKey: ["runs"] });
      void queryClient.invalidateQueries({ queryKey: ["plans"] });
    }
    hasConnectedOnce = true;
  });

  es.addEventListener("error", () => {
    if (eventSource !== es) return;
    if (es.readyState === EventSource.CLOSED) {
      closeEventSource();
      scheduleReconnect();
    }
  });

  es.addEventListener("build", (e) => {
    markAlive();
    const val = (e as MessageEvent).data;
    if (lastBuildId && lastBuildId !== val) location.reload();
    lastBuildId = val;
  });
  es.addEventListener("ping", () => {
    markAlive();
  });
  es.addEventListener("queue:changed", () => {
    markAlive();
    void queryClient.invalidateQueries({ queryKey: ["plans"] });
  });
  es.addEventListener("runs:changed", () => {
    markAlive();
    void queryClient.invalidateQueries({ queryKey: ["runs"] });
    void queryClient.invalidateQueries({ queryKey: ["publish"] });
    void queryClient.invalidateQueries({ queryKey: ["benchmarks"] });
  });
  es.addEventListener("publish:changed", () => {
    markAlive();
    void queryClient.invalidateQueries({ queryKey: ["publish"] });
    void queryClient.invalidateQueries({ queryKey: ["runs"] });
  });
  es.addEventListener("live:state", (e) => {
    markAlive();
    try {
      const live = JSON.parse((e as MessageEvent).data) as LiveRunSnapshot;
      queryClient.setQueryData(["live"], { live });
    } catch {
      // ignore malformed event
    }
  });
  es.addEventListener("live:preview", () => {
    markAlive();
    void queryClient.invalidateQueries({ queryKey: ["live"] });
  });
}

export function ensureEventsConnected(): void {
  if (IS_STATIC_MODE || typeof EventSource === "undefined") return;
  if (hiddenCloseTimer) {
    clearTimeout(hiddenCloseTimer);
    hiddenCloseTimer = null;
  }
  if (!eventSource || eventSource.readyState === EventSource.CLOSED) {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    openEventSource();
  }
}

export function connectEvents(): void {
  if (IS_STATIC_MODE || typeof EventSource === "undefined") return;
  ensureEventsConnected();
  if (eventsInitialized) return;
  eventsInitialized = true;

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        ensureEventsConnected();
        void queryClient.invalidateQueries({ queryKey: ["live"] });
      } else {
        // Release SSE socket after a brief grace period in background tabs so
        // multiple open tabs never exhaust the browser's HTTP/1.1 connection pool.
        if (!hiddenCloseTimer) {
          hiddenCloseTimer = setTimeout(() => {
            hiddenCloseTimer = null;
            if (document.visibilityState === "hidden") closeEventSource();
          }, 5_000);
        }
      }
    });
  }

  if (typeof window !== "undefined") {
    const resume = () => {
      ensureEventsConnected();
      if (!isSseHealthy(10_000)) {
        void queryClient.invalidateQueries({ queryKey: ["live"] });
      }
    };
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);

    // Watchdog: recycle half-open/stalled SSE connections that missed the 15s server ping.
    window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!eventSource || eventSource.readyState === EventSource.CLOSED) {
        openEventSource();
      } else if (lastSseMessageAt > 0 && Date.now() - lastSseMessageAt > 25_000) {
        closeEventSource();
        openEventSource();
        void queryClient.invalidateQueries({ queryKey: ["live"] });
      }
    }, 5_000);
  }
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
  return useQuery({
    queryKey: ["live"],
    queryFn: api.getLive,
    enabled: !IS_STATIC_MODE,
    staleTime: Infinity,
    refetchInterval: (query) => {
      const status = query.state.data?.live?.status;
      const active = status === "starting" || status === "running" || status === "capturing";
      if (!active) return false;
      if (!isSseHealthy(4_000)) {
        ensureEventsConnected();
        return 1_500;
      }
      return 10_000;
    },
  });
}
export function usePublishStatus() {
  return useQuery({ queryKey: ["publish"], queryFn: api.getPublishStatus, enabled: !IS_STATIC_MODE });
}
export function useSystem() {
  return useQuery({ queryKey: ["system"], queryFn: api.getSystem, enabled: !IS_STATIC_MODE });
}
