import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { matchingSkills, skillsProfileName } from "../src/lib/run-config.ts";
import type { BenchmarkRecord } from "../src/lib/types.ts";

const guidelines = [
  "Identify the deliverable, scope and constraints before building. Work independently.",
  "Check your assumptions against the supplied material. Distinguish observations from inferences.",
  "Verify factual claims at their sources. State unresolved uncertainty instead of guessing.",
  "Exercise the finished result against the original request. Correct defects before handing it over.",
].join("\n");

export const skills = [
  { id: "data", name: "Audit data", task: "research",
    text: "Inspect the schema, units, categories, missing fields and duplicate identifiers. Define inclusion rules before aggregating. Reconcile totals independently. For example, a transit feed may include both scheduled and cancelled departures." },
  { id: "sources", name: "Verify sources", task: "research",
    text: "Open primary documentation. Match each citation to its page title and a passage that supports the claim. Check the scope and date of the evidence. Record retrieval details and distinguish unavailable evidence." },
  { id: "interaction", name: "Exercise controls", task: "research",
    text: "Trace a user action through every dependent view. Check combined filters, empty results, reset, focus order and narrow screens. For example, clearing a product search should restore both the count and the list." },
  { id: "motion", name: "Review motion", task: "animation",
    text: "Separate stable geometry from animated state. Choose persistent object identities and integrate motion by elapsed time. Inspect successive frames for discontinuities, clipping and drift, including loop boundaries." },
  { id: "layout", name: "Check layout", task: "all",
    text: "Identify the focal point and use consistent spacing, contrast and type. Inspect the largest and smallest target layouts. Check long text, edges, scaling and overlap. Distinguish checks you ran from visual assumptions." },
];

export const profileSchema = z.object({
  id: z.string().optional(), version: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(64),
  instructions: z.string().trim().max(16000),
  skills: z.array(z.string()).max(skills.length),
}).strict();

export type Profile = z.infer<typeof profileSchema> & { id: string; version: number };
export const starters: Profile[] = [
  { id: "A", name: "A · Baseline", version: 1, instructions: "", skills: [] },
  { id: "B", name: "B · Guidelines", version: 1, instructions: guidelines, skills: [] },
  { id: "C", name: skillsProfileName, version: 1, instructions: guidelines, skills: skills.map(s => s.id) },
];

export function revise(history: Profile[], raw: unknown): Profile {
  const input = profileSchema.parse(raw);
  const previous = history.findLast(p => p.id === input.id);
  if (input.id !== undefined && (!previous || previous.version !== input.version)) {
    throw new Error("Profile changed or missing. Reopen it before saving.");
  }
  if (previous?.id === "A") throw new Error("Baseline is locked. Save a copy instead.");
  if (history.some(p => p.id !== input.id && p.name.toLowerCase() === input.name.toLowerCase())) {
    throw new Error("Choose a unique profile name.");
  }
  const selected = skills.filter(s => input.skills.includes(s.id));
  if (selected.length !== input.skills.length) throw new Error("Unknown or duplicate skill.");
  return { ...input, skills: selected.map(s => s.id), id: previous?.id ?? randomUUID(), version: (previous?.version ?? 0) + 1 };
}

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export function resolveContext(profile: Profile, benchmarkId: string) {
  const selected = matchingSkills(skills, profile, benchmarkId);
  const text = [profile.instructions, ...selected.map(s => "## " + s.name + "\n" + s.text)].filter(Boolean).join("\n\n");
  return { text, hash: hash(text), skills: selected.map(s => s.id) };
}

export function inputHash(task: BenchmarkRecord) {
  const files: [string, string][] = [];
  if (task.id === "ridgecrest") {
    const dir = fileURLToPath(new URL("../benchmarks/ridgecrest/inputs/", import.meta.url));
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (file.isDirectory()) continue;
      if (!file.isFile()) throw new Error("Invalid benchmark input.");
      const path = join(file.parentPath, file.name);
      files.push([path.slice(dir.length), hash(readFileSync(path))]);
    }
  }
  return hash(JSON.stringify([task.id, task.prompt.trim(), files.sort()]));
}
