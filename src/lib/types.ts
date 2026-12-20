export type RunStatus =
  | "prepared"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export type RunKind = "visual" | "data-science";

export type RunnerMode =
  | "manual"
  | "openai-compatible"
  | "external";

export interface BenchmarkRecord {
  id: string;
  kind?: RunKind;
  title: string;
  description: string;
  prompt: string;
  sourcePath?: string;
}

export type ModelSourceId = "ollama" | "omlx" | "llama-cpp" | "llama-cpp-mtp" | "cloud";

export interface RunModelRecord {
  id: string;
  slug: string;
  displayName?: string;
}

export interface ViewportSettings {
  width: number;
  height: number;
}

export interface PreviewSettings {
  captureAtMs: number;
  viewport: ViewportSettings;
  video: boolean;
}

export interface CaptureSettings {
  preview: PreviewSettings;
}

export type DataScienceAssets = {
  notebook?: string;
  summary?: string;
  scorecard?: string;
  chartDistribution?: string;
  chartTreatmentEffect?: string;
  chartCompletionRates?: string;
};

export interface RunAssets {
  metadata: string;
  prompt?: string;
  rawResponse?: string;
  request?: string;
  stream?: string;
  response?: string;
  command?: string;
  html?: string;
  preview?: string;
  video?: string;
  videoMp4?: string;
  /** Data-science run assets (notebook, summary JSON, chart PNGs). */
  ds?: DataScienceAssets;
}

export interface RunError {
  message: string;
  stack?: string;
}

export type CaptureAssetStatus = "ready" | "failed" | "skipped";

export interface RunCaptureAsset {
  status: CaptureAssetStatus;
  path?: string;
  capturedAt?: string;
  reason?: string;
  error?: RunError;
  quality?: {
    measuredFps?: number;
    minFps?: number;
    sampleMs?: number;
    frames?: number;
    viewport?: ViewportSettings;
    launchArgs?: string[];
  };
}

export interface RunCaptureMetadata {
  preview?: RunCaptureAsset;
  video?: RunCaptureAsset;
}

export interface RunTokenMetrics {
  reported: boolean;
  estimated?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  /** Cumulative assistant output across completed Pi replies. */
  generatedTokens?: number;
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
}

export interface RunIsolationMetadata {
  mode: "os-write-confinement";
  runtime: "sandbox-exec" | "bubblewrap";
  platform: string;
  filesystem: "run-slot-and-temporary-write";
  reads: "host-readable";
  network: "host-access";
  diagnostics: "private-bench-runtime" | "discarded-after-run";
}

export interface RunRunnerMetadata {
  mode: RunnerMode;
  modelSource?: ModelSourceId;
  intendedRunner?: string;
  actualRunner?: string;
  harnessLabel?: string;
  harnessVersion?: string;
  backendLabel?: string;
  baseUrl?: string;
  model?: string;
  launchCommand?: string;
  isolation?: RunIsolationMetadata;
  firstHtmlMs?: number;
  modelConfig?: { contextWindow?: number; reasoning?: boolean; quantization?: string };
  settingsControl?: { output: "server" | "pi"; thinking: "server" | "pi" };
  requestAsset?: string;
  streamAsset?: string;
  responseAsset?: string;
  commandAsset?: string;
  metricSource?: string;
  retries?: number;
  fallbacksUsed?: string[];
  tokenMetrics?: RunTokenMetrics;
}

export interface DsScorecard {
  total: number;
  earned: number;
  pct: number;
  checks?: Record<string, { label: string; max: number; earned: number; pass: boolean; detail: string }>;
}

export interface DsSummary {
  status?: string;
  recommended_variant?: "A" | "B" | null;
  decision?: string;
  metrics?: Array<{ label: string; value?: string; delta?: string; delta_direction?: string; context?: string }>;
  warnings?: string[];
}

export interface ExperimentStamp {
  execution?: number;
  planId: string;
  attemptId: string;
  repeat: number;
  profile: string;
  version: number;
  contextHash: string;
  inputHash: string;
}

export interface RunMetadata {
  experiment?: ExperimentStamp;
  queueAttemptId?: string;
  schemaVersion?: number;
  kind?: RunKind;
  runId: string;
  benchmark: BenchmarkRecord;
  model: RunModelRecord;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  runDirectory: string;
  settings?: CaptureSettings;
  assets: RunAssets;
  promptText?: string;
  dsSummary?: DsSummary;
  dsScorecard?: DsScorecard;
  preparedAt?: string;
  tool?: "opencode" | "pi" | "hermes" | "generic";
  completedAt?: string;
  failedAt?: string;
  cancelledAt?: string;
  skippedAt?: string;
  error?: RunError;
  capture?: RunCaptureMetadata;
  runner?: RunRunnerMetadata;
  notes?: string;
}

export interface PreparedRun {
  run: RunMetadata;
  prompt: string;
  command?: string;
  paths: {
    runDirectory: string;
    promptPath: string;
    commandPath: string;
    htmlPath: string;
    metadataPath: string;
    previewPath: string;
    supabaseConfigPath: string;
  };
}
