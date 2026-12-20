import type { RunMetadata } from "./types.ts";

export type ModelRef = { provider: string; modelId: string };
export type RunConfig = {
  name: string;
  models: ModelRef[];
  profiles: { id: string; version: number }[];
  benchmarks: string[];
  repeats: number;
  shuffle: boolean;
};

export const skillsProfileName = "C · Guidelines + Skills";

// Frozen plans and run metadata keep the original name.
export function profileName(name: string, version: number) {
  return name === "C · Selected context" && version === 1 ? skillsProfileName : name;
}

export const maxPlanJobs = 1000;
export const baseline = { id: "A", version: 1 };

// Order can only vary within a single benchmark and repeat.
export function combinations(config: Pick<RunConfig, "models" | "profiles">) {
  return config.models.length * config.profiles.length;
}

export function runCount(config: RunConfig) {
  return combinations(config) * config.benchmarks.length * config.repeats;
}

const animations = new Set(["macro-wildflower-meadow", "sakura", "snow-globe-village", "solar-system", "sunset-ocean-study"]);
export function matchingSkills<S extends { id: string; task: string }>(
  skills: S[], profile: { skills: string[] }, benchmarkId: string,
) {
  const task = benchmarkId === "ridgecrest" ? "research" : animations.has(benchmarkId) ? "animation" : "other";
  return skills.filter(s => profile.skills.includes(s.id) && (s.task === "all" || s.task === task));
}

export function isInteractive(config: RunConfig) {
  return config.models.length === 1 && config.profiles.length === 1 &&
    config.profiles[0].id === baseline.id && config.repeats === 1 && !config.shuffle;
}

export function availableModel<M extends { id: string; unavailableReason?: unknown }>(
  providers: { provider: string; backend?: { status?: string }; models: M[] }[], ref: ModelRef,
) {
  const entry = providers.find(p => p.provider === ref.provider);
  if (entry?.backend?.status === "offline") return;
  return entry?.models.find(m => m.id === ref.modelId && !m.unavailableReason);
}

// A past Pi run is enough to name a model in a draft. Only live discovery can authorize execution.
export function previousLocalModels(runs: RunMetadata[]) {
  const models = new Map<string, ModelRef>();
  for (const run of runs) {
    const provider = run.runner?.modelSource;
    if (run.status !== "completed" || run.runner?.actualRunner !== "Pi" || (provider !== "omlx" && provider !== "ollama")) continue;
    const modelId = run.model.id;
    models.set(JSON.stringify([provider, modelId]), { provider, modelId });
  }
  return [...models.values()];
}
