import { useState } from "react";
import { Badge, Btn, ModalSheet } from "./shell";
import { profileName } from "../../../src/lib/run-config.ts";
import type { Plan } from "../../../server/run-queue.ts";
import type { EnrichedRun } from "@/api";
import type { executions } from "@/lib/plan-report";

export function QueueView({ plan, execution, runs = [] }: {
  plan: Plan; execution?: ReturnType<typeof executions>[number]; runs?: EnrichedRun[];
}) {
  const [index, setIndex] = useState<number>();
  const job = index == null ? undefined : plan.jobs[index];
  const task = job && plan.tasks[job.task];
  const context = job && task?.contexts[job.profile];
  function label(i: number) {
    const p = plan.profiles[i];
    return `${profileName(p.name, p.version)} v${p.version}`;
  }
  const byId = new Map(runs.map(r => [r.runId, r]));
  return <>
    <section className={execution ? "border-t" : "surface"}>
      {!execution && <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-4">
        <h3 className="flex items-center gap-2 font-medium">Run order <Badge>{plan.jobs.length}</Badge></h3>
        <p className="text-label text-muted-foreground">{plan.shuffle ? "Shuffled within each benchmark and repeat" : "In selection order"} · Select a profile to inspect instructions</p>
      </div>}
      <ol className="divide-y">
        {plan.jobs.map((j, i) => {
          const attempts = execution?.attempts[i] ?? [];
          const status = attempts.at(-1)?.status ?? "pending";
          return <li key={i} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-meta md:grid-cols-[2rem_minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,1fr)_6rem]">
            <span className="row-span-2 text-label text-muted-foreground tnum md:row-span-1">{i+1}</span>
            <div className="min-w-0">
              <p className="font-medium wrap-anywhere md:truncate" title={j.model.modelId}>{j.model.modelId}</p>
              <p className="truncate text-label text-muted-foreground">{j.model.provider}</p>
            </div>
            <button className="max-w-[9rem] text-right text-label text-primary-text hover:underline md:max-w-none md:text-left md:text-meta"
              onClick={() => setIndex(i)}>{label(j.profile)}</button>
            <span className="text-label text-ink-2">{plan.tasks[j.task].benchmark.title}</span>
            <span className="text-right text-label text-muted-foreground">{execution ?
              <Badge tone={status === "completed" ? "good" : status === "running" ? "accent" : status === "pending" ? "neutral" : "warn"}>{status}</Badge>
              : `Repeat ${j.repeat}`}</span>
            {attempts.map((a,k) => {
              const run = a.runId && byId.get(a.runId);
              const tokens = run ? run.runner?.tokenMetrics?.generatedTokens : undefined;
              return <div key={a.id} className="col-span-2 col-start-2 flex flex-wrap gap-x-2 text-label text-muted-foreground md:col-span-4 md:col-start-2">
                <span>Repeat {j.repeat} · Attempt {k+1} · {a.status}</span>
                {a.endedAt && <span>{((a.endedAt-a.startedAt)/1000).toFixed(1)}s</span>}
                {tokens != null && <span>{tokens.toLocaleString()} generated tokens</span>}
                {run && run.review?.state === "reviewed" && <span>{run.review.total}/100</span>}
                {run && run.urls.html && <a className="text-primary-text" href={run.urls.html} target="_blank" rel="noreferrer">Output ↗</a>}
              </div>;
            })}
          </li>;
        })}
      </ol>
    </section>
    {job && task && context && <ModalSheet open onClose={() => setIndex(undefined)} label="Frozen instructions">
      <div className="flex items-center justify-between gap-3 border-b p-4">
        <h2 className="font-medium">{label(job.profile)} · {task.benchmark.title}</h2>
        <Btn onClick={() => setIndex(undefined)}>Close</Btn>
      </div>
      <div className="space-y-3 overflow-y-auto p-4 text-meta">
        <h3 className="font-semibold">Added system instructions</h3>
        <p className="text-label break-all text-muted-foreground">SHA-256 · {context.hash}</p>
        <p className="break-words whitespace-pre-wrap">{context.text || "None. Pi uses the standard benchmark tools and write boundary."}</p>
        <h3 className="font-semibold">Task prompt</h3>
        <p className="text-label break-all text-muted-foreground">Input SHA-256 · {task.hash}</p>
        <p className="break-words whitespace-pre-wrap">{task.benchmark.prompt}</p>
      </div>
    </ModalSheet>}
  </>;
}
