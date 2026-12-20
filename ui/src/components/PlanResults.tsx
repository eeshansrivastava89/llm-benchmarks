import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, Download } from "lucide-react";
import type { EnrichedRun } from "@/api";
import type { Plan } from "../../../server/run-queue.ts";
import { executions, planReport, reportFile, type Report } from "@/lib/plan-report";
import { Badge, Btn, ChoiceMenu, Empty, Panel } from "./shell";
import { RunDetail } from "./RunDetail";

const format = (n?: number) => n == null ? "—" : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
const time = (ms?: number) => ms == null ? "—" : ms < 60000 ? `${format(ms/1000)}s` : `${Math.floor(ms/60000)}m ${Math.floor(ms/1000)%60}s`;
const labels = {
  score: "Score / 100", elapsedMs: "Time", generatedTokens: "Output tokens", inputTokens: "Input tokens",
  cacheReadTokens: "Cache read", cacheWriteTokens: "Cache write", firstHtmlMs: "First HTML",
  outputPerSecond: "Output tokens / elapsed second", fps: "Preview FPS",
};

function Statistics({ group }: { group: Report["groups"][number] }) {
  const { sample, stats } = group;
  return <div className="border-t bg-well/45 px-4 py-4">
    <p className="mb-2 break-words text-label text-ink-2">{sample.provider} / {sample.model} · {sample.profile} v{sample.version}
      {sample.rubric && ` · Rubric v${sample.rubric}`}{sample.quantization && ` · ${sample.quantization}`}
      {sample.contextWindow && ` · ${format(sample.contextWindow)} context`}
      {sample.reasoning != null && ` · Reasoning support ${sample.reasoning ? "yes" : "no"}`}{sample.output && ` · Output controlled by ${sample.output}`}{sample.harness && ` · Pi ${sample.harness}`}
      {sample.thinking && ` · Thinking controlled by ${sample.thinking}`} · {group.retries} retries</p>
    <table className="w-full max-w-2xl text-right text-label tnum">
      <thead className="text-muted-foreground"><tr><th className="text-left">Completed runs</th><th>n</th><th>Mean</th><th>Median</th><th title="Sample standard deviation">SD</th></tr></thead>
      <tbody>{(Object.keys(labels) as (keyof typeof labels)[]).map(key => {
        const m = stats[key];
        const display = key.endsWith("Ms") ? time : format;
        return m.n > 0 && <tr key={key} className="border-t"><td className="py-1.5 text-left">{labels[key]}</td>
          <td>{m.n}</td><td>{display(m.mean)}</td><td>{display(m.median)}</td><td>{display(m.sd)}</td></tr>;
      })}</tbody>
    </table>
  </div>;
}

export function PlanResults({ plan, runs, compareDirs, onToggleCompare, onClearCompare }: {
  plan: Plan; runs: EnrichedRun[]; compareDirs: string[]; onToggleCompare: (dir: string) => void; onClearCompare: () => void;
}) {
  const [filter, setFilter] = useState(0);
  const [expanded, setExpanded] = useState("");
  const [detail, setDetail] = useState<EnrichedRun | null>(null);
  const navigate = useNavigate();
  const history = executions(plan);
  const report = useMemo(() => planReport(plan, runs, filter), [plan, runs, filter]);
  const completed = report.groups.reduce((n,g) => n + g.completed, 0);
  const total = report.groups.reduce((n,g) => n + g.total, 0);
  function download(format: "csv" | "json") {
    const body = reportFile(report, format);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([body], { type: format === "csv" ? "text/csv;charset=utf-8" : "application/json" }));
    link.download = `plan-${plan.id}-${filter || "all"}.${format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  if (!report.rows.length && !filter) return <Empty>No results yet. Start the plan to collect the first execution.</Empty>;
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <ChoiceMenu className="field w-auto min-w-44" label="Execution" value={String(filter)} onChange={v => setFilter(Number(v))}
        options={[{ value: "0", label: "All executions" }, ...history.map(e => ({ value: String(e.number), label: `Execution ${e.number}` }))]} />
      <span className="mr-auto text-meta text-muted-foreground">{completed} completed · {total - completed} unsuccessful</span>
      {compareDirs.length > 0 && <>
        <Btn variant="ghost" onClick={onClearCompare}>Clear</Btn>
        <Btn variant="primary" disabled={compareDirs.length < 2} onClick={() => void navigate({ to: "/compare" })}>Compare {compareDirs.length}</Btn>
      </>}
      {(["csv", "json"] as const).map(f => <Btn key={f} disabled={!report.rows.length} onClick={() => download(f)}>
        <Download className="size-3.5" />{f.toUpperCase()}</Btn>)}
    </div>
    {report.mixed && <p className="rounded-lg bg-warn-soft p-3 text-meta text-warn-text">Recorded settings or rubric versions differ. Results are grouped separately, including missing reviews.</p>}
    {!report.rows.length && <Empty>No attempts recorded for this execution.</Empty>}
    {plan.tasks.map(({ benchmark }) => {
      const groups = report.groups.filter(g => g.sample.benchmark === benchmark.id);
      if (!groups.length) return null;
      const layout = "grid grid-cols-[minmax(0,1fr)_4rem_4rem] items-center gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_5rem_5rem_5rem_5rem]";
      return <Panel key={benchmark.id} title={plan.name === benchmark.title ? "Results by model and profile" : benchmark.title}>
        <div className={layout + " text-right text-label text-muted-foreground"}>
          <span className="text-left">Model / profile</span><span>Score</span><span>Time</span><span className="hidden sm:block">Tokens</span><span className="hidden sm:block">Success</span>
        </div>
        {groups.map(g => {
          const { sample: s, stats } = g;
          const open = expanded === g.key;
          return <div key={g.key} className="border-t">
            <button aria-expanded={open} className={layout + " w-full text-right text-meta tnum hover:bg-muted/50"}
              onClick={() => setExpanded(open ? "" : g.key)}>
              <span className="flex min-w-0 items-center gap-2 text-left">
                <ChevronRight className={`size-4 shrink-0 text-muted-foreground ${open ? "rotate-90" : ""}`} />
                <span className="min-w-0">
                  <span className="block font-medium wrap-anywhere md:truncate" title={s.model}>{s.model}</span>
                  <span className="block text-label text-muted-foreground">{s.provider} · {s.profile} v{s.version}
                    {s.rubric && ` · Rubric v${s.rubric}`}<span className="sm:hidden"> · {g.completed}/{g.total} complete</span></span>
                </span>
              </span>
              <span>{format(stats.score.mean)}</span><span>{time(stats.elapsedMs.mean)}</span>
              <span className="hidden sm:block">{format(stats.generatedTokens.mean)}</span>
              <span className="hidden sm:block">{g.completed}/{g.total}</span>
            </button>
            {open && <>
              <Statistics group={g} />
              {g.rows.map(({ data: a, run }) => <div key={a.attemptId} className="flex flex-wrap items-center gap-3 border-t px-4 py-3 text-label">
                {run && <input aria-label={`Compare execution ${a.execution} repeat ${a.repeat} attempt ${a.attempt}`} type="checkbox"
                  checked={compareDirs.includes(run.runDirectory)} className="accent-primary"
                  disabled={compareDirs.length >= 4 && !compareDirs.includes(run.runDirectory)} onChange={() => onToggleCompare(run.runDirectory)} />}
                <span>Execution {a.execution} · Repeat {a.repeat} · Attempt {a.attempt}</span>
                <Badge tone={a.status === "completed" ? "good" : a.status === "running" ? "accent" : "warn"}>{a.status}</Badge>
                <span>{time(a.elapsedMs)}</span>{a.score != null && <span>{a.score}/100</span>}
                {run ? <Btn size="xs" className="ml-auto" onClick={() => setDetail(run)}>View run</Btn> : <span>Run data unavailable</span>}
              </div>)}
            </>}
          </div>;
        })}
      </Panel>;
    })}
    {report.rows.some(r => r.data.benchmark === "ridgecrest" && r.data.status === "completed" && r.data.score == null) &&
      <p className="text-meta text-ink-2">Ridgecrest scores require a manual review. A completed run means the model produced HTML.</p>}
    <p className="text-label text-muted-foreground">Averages use completed runs. Retries count once for success. Expand a row for individual attempts and statistics.</p>
    <RunDetail run={detail} inCompare={!!detail && compareDirs.includes(detail.runDirectory)}
      onClose={() => setDetail(null)} onToggleCompare={onToggleCompare} onContinued={() => void navigate({ to: "/live" })} />
  </>;
}
