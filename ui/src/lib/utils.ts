import { modelSourceLabel } from "../../../src/lib/backend-labels.ts";
import { profileName } from "../../../src/lib/run-config.ts";
import type { RunMetadata } from "../../../src/lib/types.ts";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function backendName(run: RunMetadata) {
  const { backendLabel, modelSource } = run.runner ?? {};
  if (backendLabel?.toLowerCase() === "cloud") return "Cloud";
  return backendLabel ?? (modelSource ? modelSourceLabel(modelSource) : "Unrecorded");
}

export function previewFps(run?: RunMetadata | null) {
  return run?.capture?.preview?.quality?.measuredFps ?? run?.capture?.video?.quality?.measuredFps;
}

export function experimentLabel(experiment: NonNullable<RunMetadata["experiment"]>, includeRepeat = true) {
  const { profile, version, repeat } = experiment;
  const label = `${profileName(profile, version)} v${version}`;
  return includeRepeat ? `${label} · Execution ${experiment.execution ?? 1} · Repeat ${repeat}` : label;
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatContextWindow(n?: number | null): string {
  if (!n || n <= 0) return "context unadvertised";
  if (n >= 1_000_000) {
    return n >= 1_040_000 ? "1M ctx" : `${(n / 1_000_000).toFixed(1)}M ctx`;
  }
  return `${Math.round(n / 1024)}K ctx`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
