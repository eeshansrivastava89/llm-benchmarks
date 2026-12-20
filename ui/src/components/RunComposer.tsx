import { useEffect, useState } from "react";
import {
  Check, ChevronDown, Image, ListOrdered, Pencil, Play, Plus, Shuffle, SlidersHorizontal, X,
} from "lucide-react";
import { Tooltip } from "radix-ui";
import { api, useBenchmarks, usePlans, useProviders, useRuns } from "@/api";
import { cn } from "@/lib/utils";
import {
  availableModel, baseline, combinations, isInteractive, maxPlanJobs, runCount, type ModelRef, type RunConfig,
} from "../../../src/lib/run-config.ts";
import { modelKey, ModelLabel, ModelPicker } from "./ModelPicker";
import { Hint, orderHelp, profileHelp, SettingHelp } from "./RunHelp";
import { profileVersions } from "./Profiles";
import { Badge, Btn, ChoiceMenu, ErrorNote, Key, ModalSheet } from "./shell";

const LAST_PROVIDER_KEY = "visual-bench-last-provider";
const LAST_MODEL_KEY = "visual-bench-last-model";

const profileLabel = (name: string) => name.replace(/^[ABC] · /, "");
const repeatPresets = ["1", "2", "3", "5"];
const option = "flex h-8 min-w-9 items-center justify-center gap-1.5 rounded-lg px-3 text-meta font-medium text-ink-2 transition-colors hover:bg-muted aria-pressed:bg-primary-soft aria-pressed:text-primary-text";
const setting = "grid items-center gap-1.5 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3";

function finishEdit(e: React.KeyboardEvent<HTMLInputElement>) {
  if (!e.nativeEvent.isComposing && (e.key === "Enter" || e.key === "Escape")) {
    e.preventDefault();
    e.currentTarget.blur();
  }
}

function BenchmarkArt({ url }: { url?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (url && !failed) return <img src={url} alt="" onError={() => setFailed(true)}
    className="size-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.035]" />;
  return <span className="grid size-full place-items-center bg-well text-faint"><Image className="size-6" /></span>;
}

export function RunComposer({ initial, onClose, onStarted }: { initial?: RunConfig; onClose: () => void; onStarted: (plan?: string) => void }) {
  const providers = useProviders();
  const library = usePlans();
  const benchmarks = useBenchmarks().data?.benchmarks ?? [];
  const runs = useRuns().data?.runs ?? [];
  const [picker, setPicker] = useState<number | "add" | null>(null);
  const [models, setModels] = useState<ModelRef[]>(initial?.models ?? []);
  const [tasks, setTasks] = useState(initial?.benchmarks ?? ["sakura"]);
  const [naming, setNaming] = useState(false);
  const [customRepeat, setCustomRepeat] = useState(false);
  const [name, setName] = useState(initial?.name ?? "");
  const [profiles, setProfiles] = useState<RunConfig["profiles"]>(initial?.profiles ?? [baseline]);
  const [repeats, setRepeats] = useState(String(initial?.repeats ?? 1));
  const [randomize, setRandomize] = useState(initial?.shuffle ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Resolve the initial selection once. Refreshing must never replace a selected model.
  useEffect(() => {
    if (models.length || !providers.data) return;
    const online = providers.data.providers.filter(p => p.backend.status !== "offline" && p.models.some(m => !m.unavailableReason));
    const first = online.find(p => p.provider === localStorage.getItem(LAST_PROVIDER_KEY)) ?? online[0];
    if (!first) return;
    const last = localStorage.getItem(LAST_MODEL_KEY);
    const model = first.models.find(m => m.id === last && !m.unavailableReason) ?? first.models.find(m => !m.unavailableReason)!;
    setModels([{ provider: first.provider, modelId: model.id }]);
  }, [providers.data, models.length]);

  const catalog = providers.data?.providers ?? [];
  const selected = benchmarks.filter(b => tasks.includes(b.id));
  const defaultName = selected.length === 1 ? selected[0].title : `${selected.length} benchmarks`;
  const pairs = combinations({ models, profiles });
  const canOrder = pairs > 1 && selected.length > 0 && Number(repeats) > 0;
  const shuffle = canOrder && randomize;
  useEffect(() => { if (!canOrder) setRandomize(false); }, [canOrder]);
  const config: RunConfig = {
    name: name.trim() || defaultName,
    models, profiles, benchmarks: selected.map(b => b.id), repeats: Number(repeats), shuffle,
  };
  const count = runCount(config);
  const isCustom = !repeatPresets.includes(repeats);
  const controlled = !isInteractive(config);
  const valid = !busy && picker === null && Number.isInteger(config.repeats) && count > 0 && count <= maxPlanJobs;
  const offline = models.some(m => !availableModel(catalog, m));
  const canStart = valid && !offline;
  const all = selected.length === benchmarks.length;
  const choices = profileVersions(library.data?.profiles ?? []).map(versions => {
    const ref = profiles.find(r => r.id === versions[0].id);
    const profile = versions.find(p => p.version === ref?.version) ?? versions[0];
    return { versions, ref, profile, label: profileLabel(profile.name),
      help: profileHelp(profile, library.data?.skills ?? [], selected) };
  });
  const orderReason = !selected.length ? "Select a benchmark first." : !pairs ? "Select a model and a profile." : !config.repeats ? "Enter at least one repeat." :
    "Add another model or profile to shuffle.";

  function showPlan(id: string) {
    onClose();
    onStarted(id);
  }

  async function submit(save = false) {
    if (!valid || (!save && !canStart)) return;
    setBusy(true);
    setError("");
    try {
      if (save) return showPlan((await api.savePlan(config)).id);
      await api.startRun(config);
      if (models.length === 1) {
        localStorage.setItem(LAST_PROVIDER_KEY, models[0].provider);
        localStorage.setItem(LAST_MODEL_KEY, models[0].modelId);
      }
      onClose();
      onStarted();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || naming || !canStart) return;
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void submit();
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  const back = () => { setPicker(null); };
  const title = initial ? "Duplicate plan" : "New run";
  return <Tooltip.Provider delayDuration={230}><ModalSheet open label={picker !== null ? "Choose models" : title}
    className="md:max-w-[744px] md:rounded-2xl"
    onClose={picker !== null ? back : onClose}>
    {picker !== null ? <ModelPicker models={models} index={picker} onBack={back}
      onDone={next => { setModels(next); back(); }} /> : <>
      <header className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-4 sm:px-6 sm:pt-5">
        <h2 className="flex-1 text-[20px] font-semibold tracking-tight">{title}</h2>
        <Btn variant="ghost" aria-label="Close" className="-mr-2" onClick={onClose}><X className="size-4" /></Btn>
      </header>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6">
          {initial && <p className="mb-3 text-meta text-muted-foreground">This copy uses current benchmark prompts and the selected profile revisions. The original stays unchanged.</p>}
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-meta font-medium">{models.length > 1 ? `Models (${models.length})` : "Model"}</h3>
            <Btn variant="ghost" size="xs" className="-mr-2 text-primary-text" onClick={() => setPicker("add")}>
              <Plus className="size-3.5" /> Add model
            </Btn>
          </div>
          <div className="divide-y overflow-clip rounded-xl border border-input">
            {!models.length && <button className="w-full p-4 text-left text-meta" onClick={() => setPicker("add")}>
              {providers.isFetching ? "Checking providers…" : "Choose a model"}
            </button>}
            {models.map((model, i) => <div className="flex items-center" key={modelKey(model)}>
              <button className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted"
                aria-label={`Change model ${model.modelId}`} onClick={() => setPicker(i)}>
                <ModelLabel model={model} info={availableModel(catalog, model)} />
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
              </button>
              {models.length > 1 && <Btn variant="ghost" className="mr-1" aria-label={`Remove ${model.modelId}`}
                onClick={() => setModels(models.filter((_, j) => j !== i))}><X className="size-4" /></Btn>}
            </div>)}
          </div>
          <div className="mt-5 mb-2.5 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-meta font-medium">Benchmarks <Badge>{selected.length} of {benchmarks.length}</Badge></h3>
            <Btn variant="ghost" size="xs" className="-mr-2 text-primary-text" onClick={() => setTasks(all ? [] : benchmarks.map(b => b.id))}>
              {all ? "Clear all" : "Select all"}
            </Btn>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3">
            {benchmarks.map(b => {
              const checked = tasks.includes(b.id);
              const preview = runs.find(r => r.benchmark.id === b.id && r.status === "completed" &&
                r.capture?.preview?.status === "ready" && r.urls.preview)?.urls.preview;
              return <button key={b.id} type="button" aria-pressed={checked} aria-label={b.title}
                title={b.description} aria-description={b.description}
                onClick={() => setTasks(checked ? tasks.filter(id => id !== b.id) : [...tasks, b.id])}
                className={cn("group relative min-w-0 overflow-hidden rounded-[11px] border text-left transition-colors",
                  checked ? "border-primary bg-primary-soft ring-1 ring-primary" : "border-input hover:border-faint")}>
                <span className="block aspect-[2.6] overflow-hidden bg-well sm:aspect-[2.25] sm:[@media(max-height:880px)]:aspect-[3.15]">
                  <BenchmarkArt url={preview} />
                </span>
                <span className={cn("absolute top-2 right-2 grid size-5 place-items-center rounded-full shadow-sm",
                  checked ? "bg-primary text-primary-foreground ring-1 ring-white/80" : "border border-white/80 bg-black/35")}>
                  {checked && <Check className="size-3.5" strokeWidth={3} />}
                </span>
                <span className={cn("block truncate px-2.5 py-2 text-label font-medium sm:px-3 sm:text-meta", checked && "text-primary-text")}>{b.title}</span>
              </button>;
            })}
          </div>
          <div className="mt-3 flex min-h-12 items-center gap-2">
            <h3 className="flex flex-1 items-center gap-2 text-meta font-medium text-ink-2">
              <SlidersHorizontal className="size-4" /> Advanced
            </h3>
            {naming ?
              <input autoFocus className="field h-8 max-w-[54%] text-meta" aria-label="Plan name" maxLength={100}
                value={name} placeholder={defaultName} onChange={e => setName(e.target.value)}
                onBlur={() => setNaming(false)} onKeyDown={finishEdit} /> :
              <button className="flex h-8 max-w-[54%] items-center gap-1.5 text-label text-muted-foreground hover:text-primary-text"
                onClick={() => setNaming(true)}><Pencil className="size-3 shrink-0" />
                <span className="truncate">{name.trim() || "Name plan"}</span>
              </button>}
          </div>
          <div className="divide-y border-t pb-1 text-meta">
            <div className={setting} role="group" aria-label="Context engineering">
              <SettingHelp label="Context engineering">
                <p>Each profile runs separately with the same benchmark prompt. Select more than one to compare results.</p>
                {choices.map(({ profile, label, help }) => <div key={profile.id}>
                  <p className="font-medium text-foreground">{label} · v{profile.version}</p>
                  <div className="wrap-anywhere">{help}</div>
                </div>)}
              </SettingHelp>
              <div className="flex flex-wrap gap-1">
                {choices.map(({ profile, versions, ref, label, help }) =>
                  <div key={profile.id} className="flex min-w-0 items-center">
                    <Hint text={<><p className="mb-1 font-medium text-foreground">{label} · v{profile.version}</p>
                      <div className="line-clamp-10 wrap-anywhere">{help}</div>
                      <p className="mt-2 border-t pt-2 text-label text-muted-foreground">Each selected profile runs separately.</p></>}>
                      <button aria-pressed={!!ref}
                        className={cn(option, "min-w-0 px-2 text-label sm:px-3 sm:text-meta", ref && versions.length > 1 && "rounded-r-none pr-1")}
                        onClick={() => setProfiles(ref ? profiles.filter(p => p.id !== ref.id) :
                          [...profiles, { id: profile.id, version: profile.version }])}>
                        {ref ? <Check className="size-3.5 shrink-0" strokeWidth={2.5} /> : <Plus className="size-3.5 shrink-0 text-muted-foreground" />}
                        <span className="truncate">{label}</span>
                      </button>
                    </Hint>
                    {ref && versions.length > 1 && <ChoiceMenu label={profile.name + " revision"} value={String(profile.version)}
                      className="h-8 gap-1 rounded-l-none bg-primary-soft px-2 text-label text-primary-text"
                      options={versions.map(p => ({ value: String(p.version), label: `v${p.version}` }))}
                      onChange={v => setProfiles(profiles.map(p => p.id === profile.id ? { ...p, version: Number(v) } : p))} />}
                  </div>)}
              </div>
            </div>
            <div className={setting} role="group" aria-label="Repeats">
              <SettingHelp label="Repeats">
                Run every model, profile and benchmark combination this many times in fresh sessions. Repeats help you see how consistent the results are.
              </SettingHelp>
              <div className="flex flex-wrap items-center gap-1 tnum">
                {repeatPresets.map(n => <button key={n} className={option} aria-pressed={!customRepeat && repeats === n}
                  onClick={() => { setRepeats(n); setCustomRepeat(false); }}>{n}×</button>)}
                {customRepeat ?
                  <input autoFocus aria-label="Custom repeats" className="field h-8 w-20 text-center" inputMode="numeric"
                    onFocus={e => e.target.select()} value={repeats} onChange={e => setRepeats(e.target.value.replace(/\D/g, ""))}
                    onKeyDown={finishEdit}
                    onBlur={() => setCustomRepeat(false)} /> :
                  <button className={option} aria-pressed={isCustom} onClick={() => setCustomRepeat(true)}>
                    {isCustom && repeats ? <>{config.repeats}× <Pencil className="size-3" /></> : "Custom"}
                  </button>}
              </div>
            </div>
            <div className={setting} role="group" aria-label="Run order">
              <SettingHelp label="Run order">
                {!canOrder && <p>{orderReason}</p>}
                <p><strong className="font-medium text-foreground">In order. </strong>{orderHelp.ordered}</p>
                <p><strong className="font-medium text-foreground">Shuffled. </strong>{orderHelp.shuffled}</p>
              </SettingHelp>
              <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
                {[{ label: "In order", Icon: ListOrdered, random: false, help: orderHelp.ordered },
                  { label: "Shuffled", Icon: Shuffle, random: true, help: orderHelp.shuffled }].map(({ label, Icon, random, help }) =>
                  <Hint key={label} text={<>{help}{!canOrder && <p className="mt-1.5 font-medium">{orderReason}</p>}</>}>
                    <button className={cn(option, !canOrder && "cursor-default opacity-50 hover:bg-transparent")}
                      aria-disabled={!canOrder} aria-pressed={canOrder && shuffle === random}
                      onClick={canOrder ? () => setRandomize(random) : undefined}>
                      <Icon className="size-3.5" />{label}
                    </button>
                  </Hint>)}
                {!canOrder && <span className="text-label text-muted-foreground sm:ml-1">{orderReason}</span>}
              </div>
            </div>
          </div>
      </div>
      {(error || library.error || providers.error) && <ErrorNote>{error || library.error?.message || providers.error?.message}</ErrorNote>}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t bg-card px-4 py-3 sm:px-6 sm:py-4">
        <div className="min-w-0 text-label text-muted-foreground" aria-live="polite">
          <p className="font-medium text-foreground tnum">
            {models.length} model{models.length !== 1 && "s"} · {selected.length} benchmark{selected.length !== 1 && "s"}
            {controlled && ` · ${profiles.length} profile${profiles.length === 1 ? "" : "s"} × ${repeats || 0}`}
          </p>
          {!selected.length ? "Choose at least one benchmark" : !profiles.length ? "Choose at least one profile" : !config.repeats ? "Enter at least one repeat" :
            offline ? "Reconnect models to start" : count > maxPlanJobs ? "Split into plans of up to 1,000 runs" :
            controlled ? "Private · no follow-ups · hosted charges may apply" : "Interactive · follow-ups enabled"}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Hint text="Save the prompts and run order for review. A saved plan runs privately, without follow-ups. Nothing starts when you save.">
            <Btn size="md" disabled={!valid} onClick={() => void submit(true)}>Save plan</Btn>
          </Hint>
          <Btn size="md" variant="primary" disabled={!canStart} onClick={() => void submit()}>
            <Play className="size-3.5 fill-current" />
            {busy ? "Preparing…" : count === 1 ? "Start run" : `Start ${Number.isInteger(count) && count >= 0 ? count : 0} runs`}
            <Key className="ml-1 hidden border-primary-foreground/40 bg-transparent text-primary-foreground/85 md:inline-flex">⌘↵</Key>
          </Btn>
        </div>
      </footer>
    </>}
  </ModalSheet></Tooltip.Provider>;
}
