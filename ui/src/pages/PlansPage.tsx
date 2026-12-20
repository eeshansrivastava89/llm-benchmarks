import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight, ClipboardList, Copy, Play, RotateCcw, Trash2 } from "lucide-react";
import { api, useLive, usePlans, useProviders, useRuns } from "@/api";
import { Badge, Btn, Empty, ErrorNote, ModalSheet, Page, Panel } from "@/components/shell";
import { QueueView } from "@/components/QueueView";
import { PlanResults } from "@/components/PlanResults";
import { copyConfig, executions } from "@/lib/plan-report";
import { cn } from "@/lib/utils";
import { availableModel, type RunConfig } from "../../../src/lib/run-config.ts";
import type { Plan } from "../../../server/run-queue.ts";

type Props = {
  id?: string;
  onNew: (config?: RunConfig) => void;
  compareDirs: string[];
  onToggleCompare: (dir: string) => void;
  onClearCompare: () => void;
};
const active = (p: Plan) => p.status === "running" || p.status === "pausing";
const when = (time?: number) => time ? new Date(time).toLocaleString(undefined, {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
}) : "Not started";
const summary = (p: Plan) => {
  const n = new Set(p.jobs.map(j => JSON.stringify(j.model))).size;
  return `${n} model${n === 1 ? "" : "s"} · ${p.profiles.length} profile${p.profiles.length === 1 ? "" : "s"} · ${p.tasks.length} benchmark${p.tasks.length === 1 ? "" : "s"} · ${p.repeats}×`;
};

function PlanStatus({ plan }: { plan: Plan }) {
  return <Badge tone={active(plan) ? "accent" : plan.status === "finished" ? "good" : plan.status === "paused" ? "warn" : "neutral"}
    className="capitalize">{plan.status}</Badge>;
}

export function PlansPage(props: Props) {
  const library = usePlans();
  if (library.error) return <ErrorNote>{library.error.message}</ErrorNote>;
  if (!library.data) return <Page title="Plans">Loading plans…</Page>;
  const plans = library.data.plans;
  if (props.id) {
    const plan = plans.find(p => p.id === props.id);
    return plan ? <PlanDetail key={plan.id} {...props} plan={plan} busy={plans.some(active)} /> :
      <Page title="Plan unavailable"><Link to="/plans" className="text-primary-text">Back to Plans</Link></Page>;
  }
  const entries = plans.filter(p => !p.interactive || p.status !== "finished").map(plan => ({ plan, history: executions(plan) })).sort((a,b) =>
    Number(active(b.plan)) - Number(active(a.plan)) ||
    (b.history.at(-1)?.started ?? b.plan.createdAt) - (a.history.at(-1)?.started ?? a.plan.createdAt));
  return <Page title="Plans" subtitle="Saved configurations and execution history">
    {entries.length === 0 ? <div className="surface"><Empty>Choose models and benchmarks in New run, then select Save plan.</Empty></div> :
      <div className="surface divide-y overflow-hidden">
        <div className="hidden grid-cols-[minmax(0,1fr)_7rem_12rem_6rem_1rem] gap-4 px-5 py-3 text-label font-medium text-muted-foreground lg:grid">
          <span>Plan</span><span>Executions</span><span>Last started</span><span>Status</span>
        </div>
        {entries.map(({ plan, history }) => <Link key={plan.id} to="/plans" search={{ plan: plan.id }}
          className="grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-3 px-4 py-5 transition-colors hover:bg-muted/60 lg:grid-cols-[minmax(0,1fr)_7rem_12rem_6rem_1rem] lg:gap-4 lg:px-5">
          <div className="flex items-center gap-3">
            <span className="hidden size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-text sm:grid"><ClipboardList className="size-5" /></span>
            <div className="min-w-0">
              <p className="truncate font-medium">{plan.name}</p>
              <p className="mt-1 text-label text-muted-foreground">{plan.interactive ? "Interactive queue" : summary(plan)}</p>
              <p className="mt-1 text-label text-muted-foreground lg:hidden">{history.length} execution{history.length !== 1 && "s"} · {when(history.at(-1)?.started)}</p>
            </div>
          </div>
          <span className="hidden tnum lg:block">{history.length}</span>
          <span className="hidden text-meta text-ink-2 lg:block">{when(history.at(-1)?.started)}</span>
          <div><PlanStatus plan={plan} /></div><ChevronRight className="size-4 text-faint" />
        </Link>)}
      </div>}
  </Page>;
}

function PlanDetail({ plan, busy, onNew, ...compare }: Props & { plan: Plan; busy: boolean }) {
  const navigate = useNavigate();
  const live = useLive().data?.live;
  const providers = useProviders();
  const runs = useRuns();
  const history = executions(plan);
  const last = plan.jobs.some(j => j.attempts.length) ? history.at(-1) : undefined;
  const finished = plan.status === "finished";
  const running = active(plan);
  const [tab, setTab] = useState<"Results" | "History" | "Configuration">(
    finished ? "Results" : last ? "History" : "Configuration");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const other = !running && (busy || (live?.sessionOpen && live.status !== "settled"));
  const unavailable = plan.jobs.find(j => {
    const status = j.attempts.at(-1)?.status;
    if (!finished && (status === "completed" || status === "incomplete")) return false;
    return !availableModel(providers.data?.providers ?? [], j.model);
  })?.model;
  const count = finished ? plan.jobs.length : last?.remaining ?? plan.jobs.length;
  async function action(name: "start" | "stop" | "pause" | "refresh" | "delete") {
    setWaiting(true);
    setError("");
    try {
      if (name === "delete") {
        await api.deletePlan(plan.id);
        await navigate({ to: "/plans", replace: true });
      }
      if (name === "refresh") await api.refreshProviders();
      if (name === "pause") await api.pause(plan.id);
      if (name === "stop") await api.stopLive();
      if (name === "start") {
        await api.startRun({ id: plan.id, again: finished ? history.length : undefined });
        await navigate({ to: "/live" });
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setWaiting(false); }
  }
  return <div className="mx-auto max-w-6xl">
    <Link to="/plans" className="mb-3 inline-flex items-center gap-1.5 text-meta text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" />Plans</Link>
    <Page title={<span className="wrap-anywhere">{plan.name}</span>} beside={<PlanStatus plan={plan} />} subtitle={summary(plan)} actions={<>
      {!running && <Btn variant="ghost" disabled={waiting} aria-label="Delete plan" title="Delete plan"
        className="hover:bg-bad-soft hover:text-bad-text" onClick={() => { setError(""); setConfirmDelete(true); }}>
        <Trash2 className="size-4" />
      </Btn>}
      {!plan.interactive && <Btn onClick={() => onNew(copyConfig(plan))}><Copy className="size-3.5" />Duplicate</Btn>}
      {running ? <>
        <Btn disabled={waiting || plan.status === "pausing"} onClick={() => action("pause")}>{plan.status === "pausing" ? "Pausing…" : "Pause after run"}</Btn>
        <Btn variant="bad" disabled={waiting || live?.status !== "running"} onClick={() => action("stop")}>Stop & pause</Btn>
        <Btn variant="primary" onClick={() => void navigate({ to: "/live" })}>View live</Btn>
      </> : <Btn variant="primary" disabled={waiting || !!other || !!unavailable || !count} onClick={() => action("start")}>
        {finished ? <RotateCcw className="size-3.5" /> : <Play className="size-3.5 fill-current" />}
        {finished ? "Run again ·" : plan.status === "ready" ? "Start" : "Resume"} {count} {count === 1 ? "run" : "runs"}
      </Btn>}
    </>}>
      {!confirmDelete && error && <ErrorNote>{error}</ErrorNote>}
      {other && <p>Finish the active queue in <Link to="/live" className="text-primary-text">Live</Link> first.</p>}
      {!running && unavailable && !providers.isLoading && <div className="flex flex-wrap items-center gap-2 text-meta text-warn-text">
        <span className="break-all">Unavailable · {unavailable.provider} / {unavailable.modelId}</span>
        <Btn onClick={() => action("refresh")}>Refresh models</Btn>
      </div>}
      {last && !finished && <div>
        <p className="mb-2 text-meta text-ink-2">Execution {last.number} · {last.completed} complete · {last.incomplete} incomplete · {last.remaining} remaining</p>
        <progress aria-label="Runs processed" value={last.completed + last.incomplete} max={plan.jobs.length} className="block h-1.5 w-full accent-primary" />
      </div>}
      {plan.notice && <p role="status">{plan.notice}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b">
        <div className="flex gap-5">
          {(["Results", "History", "Configuration"] as const).map(t => <button key={t} aria-pressed={t === tab}
            className={cn("-mb-px flex items-center gap-2 border-b-2 py-3 text-meta font-medium", tab === t ? "border-primary text-primary-text" : "border-transparent text-muted-foreground hover:text-foreground")}
            onClick={() => setTab(t)}>{t}{t === "History" && <Badge>{history.length}</Badge>}</button>)}
        </div>
        <span className="pb-2 text-label text-muted-foreground md:pb-0">{plan.interactive ? "Interactive queue" : "Private · excluded from public gallery"} · Hosted charges may apply</span>
      </div>
      {runs.error && <ErrorNote>{runs.error.message}</ErrorNote>}
      {tab === "Results" && <PlanResults plan={plan} runs={runs.data?.runs ?? []} {...compare} />}
      {tab === "Configuration" && <QueueView plan={plan} />}
      {tab === "History" && (!history.length ? <Empty>Execution history will appear after the first start.</Empty> :
        history.slice().reverse().map(e => <Panel key={e.number} title={`Execution ${e.number}`}
          actions={<Badge className="capitalize">{e.status}</Badge>}>
          <details open={e === last}>
            <summary className="cursor-pointer px-4 py-3 text-meta text-ink-2">
              {when(e.started)} · {e.completed} complete · {e.incomplete} incomplete · {e.remaining} remaining · {e.retries} retries
              {e.started && e.ended && !e.remaining && ` · ${Math.round((e.ended - e.started) / 1000)}s elapsed`}
            </summary>
            <QueueView plan={plan} execution={e} runs={runs.data?.runs} />
          </details>
        </Panel>))}
    </Page>
    <ModalSheet open={confirmDelete} label="Delete plan" className="md:max-w-md"
      onClose={() => { if (!waiting) setConfirmDelete(false); }}>
      <div className="space-y-3 overflow-y-auto p-5">
        <h2 className="wrap-anywhere text-lg font-semibold">Delete “{plan.name}”?</h2>
        <p className="text-meta text-ink-2">This permanently deletes the saved configuration{last && ", execution history and plan statistics"}{plan.status === "paused" && " and cancels the remaining jobs"}. You can’t undo this.</p>
        {last && <p className="text-meta text-ink-2">Individual runs, HTML and reviews stay in Gallery. Their privacy settings stay the same.</p>}
        {running && <ErrorNote>Pause this plan before deleting it.</ErrorNote>}
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex justify-end gap-2 pt-2">
          <Btn autoFocus size="md" disabled={waiting} onClick={() => setConfirmDelete(false)}>Cancel</Btn>
          <Btn size="md" variant="bad" disabled={waiting || running} onClick={() => action("delete")}>
            <Trash2 className="size-4" />{waiting ? "Deleting…" : "Delete plan"}
          </Btn>
        </div>
      </div>
    </ModalSheet>
  </div>;
}
