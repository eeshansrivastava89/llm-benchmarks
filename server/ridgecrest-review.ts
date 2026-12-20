import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { RunMetadata } from "../src/lib/types.ts";

const group = (size: number) => z.object({
  checks: z.array(z.union([z.literal(0), z.literal(2), z.literal(5)])).length(size),
  evidence: z.string().trim().min(1),
});

const common = z.object({
  htmlSha256: z.string().regex(/^[a-f0-9]{64}$/),
  summary: z.string().trim().min(1),
  disqualified: z.boolean(),
});

const review = z.discriminatedUnion("rubricVersion", [
  common.extend({
    rubricVersion: z.literal(2),
    sections: z.object({
      Data: group(6),
      Research: group(5),
      Usability: group(4),
      Design: group(3),
      Efficiency: group(2),
    }),
  }),
  // Reviews written before the shorter task have no version field.
  common.extend({
    rubricVersion: z.literal(1).optional(),
    sections: z.object({
      Data: group(6),
      Research: group(4),
      Usability: group(4),
      Design: group(3),
      Reliability: group(3),
    }),
    followUp: z.string().optional(),
  }),
]);

// Keep the manual verdict outside the model's writable run. A continued run
// can change index.html, in which case the original score no longer applies.
export async function readRidgecrestReview(benchmarkDirectory: string, run: RunMetadata) {
  if (run.benchmark.id !== "ridgecrest" || !/^[\w-]+$/.test(run.runId)) return;
  const path = join(benchmarkDirectory, "ridgecrest", "evaluator", "reviews", run.runId + ".json");
  try {
    const data = review.parse(JSON.parse(await readFile(path, "utf8")));
    const html = await readFile(join(run.runDirectory, "index.html"));
    if (createHash("sha256").update(html).digest("hex") !== data.htmlSha256) {
      return { state: "changed" as const };
    }
    const sections = Object.entries(data.sections).map(([name, { checks, evidence }]) => ({
      name, evidence, max: checks.length * 5, points: checks.reduce<number>((n, x) => n + x, 0),
    }));
    return {
      state: "reviewed" as const, rubricVersion: data.rubricVersion, sections, total: sections.reduce((n, s) => n + s.points, 0),
      summary: data.summary, disqualified: data.disqualified, followUp: data.rubricVersion === 2 ? undefined : data.followUp,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { state: "invalid" as const };
  }
}
