import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { isPathInside } from "../src/lib/asset-paths.ts";
import { loadBenchmarks, type BenchmarkDefinition } from "../src/lib/benchmarks.ts";

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;

export async function listVisualBenchmarks(benchmarkDirectory: string): Promise<BenchmarkDefinition[]> {
  const all = await loadBenchmarks(benchmarkDirectory);
  return all.filter((item) => item.kind === "visual");
}

export interface SaveBenchmarkInput {
  id: string;
  title: string;
  description: string;
  prompt: string;
}

export async function saveVisualBenchmark(
  benchmarkDirectory: string,
  input: SaveBenchmarkInput,
): Promise<BenchmarkDefinition> {
  const id = input.id.trim().toLowerCase();
  if (!ID_PATTERN.test(id)) {
    throw new Error("Benchmark id must be 2–64 lowercase letters, digits, or hyphens.");
  }
  const title = input.title.trim();
  const description = input.description.trim();
  const prompt = input.prompt.trim();
  if (!title) throw new Error("Benchmark title is required.");
  if (!description) throw new Error("Benchmark description is required.");
  if (!prompt) throw new Error("Benchmark prompt is required.");

  const dir = resolve(benchmarkDirectory);
  const filePath = resolve(dir, `${id}.md`);
  if (!isPathInside(filePath, dir)) {
    throw new Error("Benchmark file path escaped benchmarks directory.");
  }

  const content = [
    "---",
    `id: ${id}`,
    "kind: visual",
    `title: ${escapeYamlScalar(title)}`,
    `description: ${escapeYamlScalar(description)}`,
    "---",
    "",
    prompt,
    "",
  ].join("\n");

  await mkdir(dir, { recursive: true });
  await writeFile(filePath, content, "utf8");
  return {
    id,
    kind: "visual",
    title,
    description,
    prompt,
    sourcePath: filePath,
  };
}

function escapeYamlScalar(value: string): string {
  const clean = value.replace(/\r?\n/g, " ").trim();
  if (/[:#[\]{}&*!|>'"%@`]/u.test(clean)) {
    return JSON.stringify(clean);
  }
  return clean;
}
