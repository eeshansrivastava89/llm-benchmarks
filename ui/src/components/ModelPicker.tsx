import { useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, Cloud, Cpu, RefreshCw, Search } from "lucide-react";
import { api, useProviders, useRuns, type ProviderModel } from "@/api";
import { cn, formatContextWindow } from "@/lib/utils";
import { previousLocalModels, type ModelRef } from "../../../src/lib/run-config.ts";
import { Btn, ChoiceMenu, ErrorNote } from "./shell";

export const modelKey = (m: ModelRef) => m.provider + "/" + m.modelId;

export function ModelLabel({ model, info, inList }: { model: ModelRef; info?: ProviderModel; inList?: boolean }) {
  const local = info?.backend?.location === "local" || (!info && ["omlx", "ollama"].includes(model.provider));
  const Icon = local ? Cpu : Cloud;
  const policy = info?.localModelPolicy;
  const details = [
    info?.contextWindow && formatContextWindow(info.contextWindow),
    info?.input.includes("image") && "Vision", info?.reasoning && "Reasoning",
    policy && `Output ${policy.output} · Thinking ${policy.thinking}`,
  ].filter(Boolean);
  return <>
    <span className="grid size-9 shrink-0 place-items-center rounded-[10px] border bg-muted/70 text-ink-2">
      <Icon className="size-[18px]" strokeWidth={1.7} />
    </span>
    <span className="min-w-0 flex-1 text-left">
      <span className="block text-body leading-snug font-medium [overflow-wrap:anywhere]">{model.modelId}</span>
      <span className="mt-0.5 block text-label text-muted-foreground">
        <span className={cn("font-medium text-ink-2", inList && "sm:hidden")}>
          {model.provider}{(details.length > 0 || !info) && " · "}
        </span>
        {details.join(" · ")}
        {!info && <span className="text-warn-text">Offline</span>}
        {info?.unavailableReason && <span className="text-bad-text"> · {info.unavailableReason}</span>}
      </span>
    </span>
    {inList && <span className="hidden w-28 truncate text-left text-label text-ink-2 sm:block">{model.provider}</span>}
  </>;
}

export function ModelPicker({ models, index, onDone, onBack }: {
  models: ModelRef[]; index: number | "add"; onDone: (models: ModelRef[]) => void; onBack: () => void;
}) {
  const { data, isFetching } = useProviders();
  const history = useRuns().data;
  const listRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const [provider, setProvider] = useState("");
  const [added, setAdded] = useState<ModelRef[]>([]);
  const [error, setError] = useState("");
  const items = useMemo(() => {
    const recent = new Map<string, number>();
    const runs = history?.runs ?? [];
    for (const run of runs) {
      const key = modelKey({ provider: run.runner?.backendLabel?.toLowerCase() ?? "", modelId: run.model.id });
      if (!recent.has(key)) recent.set(key, recent.size);
    }
    const list = (data?.providers ?? []).flatMap(p => p.models.map(info =>
      ({ model: { provider: p.provider, modelId: info.id }, info })));
    const past = previousLocalModels(runs).filter(m => !list.some(o => modelKey(o.model) === modelKey(m)));
    const rank = (model: ModelRef) => recent.get(modelKey(model)) ?? Infinity;
    return [
      ...list.sort((a, b) => rank(a.model) - rank(b.model)),
      ...past.map(model => ({ model, info: undefined })),
    ];
  }, [data, history]);

  const terms = filter.toLowerCase().trim().split(/\s+/);
  const matches = items.filter(({ model, info }) => {
    const text = (modelKey(model) + " " + (info?.name ?? "")).toLowerCase();
    return terms.every(t => text.includes(t));
  });
  const byProvider = new Map<string, typeof matches>();
  for (const entry of data?.providers ?? []) byProvider.set(entry.provider, []);
  for (const item of matches) {
    const id = item.model.provider;
    if (!byProvider.has(id)) byProvider.set(id, []);
    byProvider.get(id)!.push(item);
  }
  const visible = provider ? byProvider.get(provider) ?? [] : matches;
  function matchCount(rows: typeof matches) {
    const offline = rows.filter(r => !r.info).length;
    return offline ? `${rows.length - offline} · ${offline} offline` : rows.length;
  }
  const has = (list: ModelRef[], model: ModelRef) => list.some(m => modelKey(model) === modelKey(m));
  function select(model: ModelRef) {
    if (index !== "add") return onDone(models.map((m, i) => i === index ? model : m));
    setAdded(has(added, model) ? added.filter(m => modelKey(m) !== modelKey(model)) : [...added, model]);
  }

  return <>
    <header className="flex items-center gap-2 px-4 pt-4 pb-3 sm:px-5">
      <Btn variant="ghost" aria-label="Back to setup" onClick={onBack}><ArrowLeft className="size-4" /></Btn>
      <h2 className="flex-1 text-lead font-semibold">{index === "add" ? "Add models" : "Choose model"}</h2>
      <Btn variant="ghost" disabled={isFetching} onClick={() => void api.refreshProviders().catch(e => setError(String(e)))}>
        <RefreshCw className={cn("size-3.5", isFetching && "animate-spin")} /> Refresh
      </Btn>
    </header>
    <div className="flex gap-2 border-b px-4 pb-3 sm:px-6">
      <label className="relative min-w-0 flex-1">
        <Search className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
        <input className="field h-9 pl-9" autoFocus placeholder="Model or provider…" aria-label="Search models" value={filter}
          onChange={e => setFilter(e.target.value)}
          onKeyDown={e => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              listRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
            }
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              const match = visible.find(o => !o.info?.unavailableReason && !has(models, o.model));
              if (match && terms[0]) select(match.model);
            }
          }} />
      </label>
      <ChoiceMenu label="Provider" value={provider} onChange={setProvider}
        className="h-9 max-w-[43%] border border-input px-3 sm:min-w-40"
        options={[
          { value: "", label: "All providers", detail: matchCount(matches) },
          ...[...byProvider].filter(([id, rows]) => !terms[0] || rows.length || id === provider).map(([id, rows]) => ({
            value: id, label: id, detail: !rows.length && data?.providers.find(p => p.provider === id)?.backend.status === "offline"
              ? "Offline" : matchCount(rows),
          })),
        ]} />
    </div>
    {error && <ErrorNote>{error}</ErrorNote>}
    <div key={provider + filter} ref={listRef} onKeyDown={e => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      const i = rows.indexOf(e.target as HTMLButtonElement);
      if (i === 0 && e.key === "ArrowUp") e.currentTarget.parentElement?.querySelector("input")?.focus();
      else rows[i + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    }} className="h-[min(48dvh,410px)] overflow-y-auto overscroll-contain px-2 py-2 sm:px-4">
      {visible.length === 0 && <p className="py-12 text-center text-meta text-muted-foreground">
        {isFetching ? "Checking providers…" : "No matches. Try another provider or refresh the catalog."}
      </p>}
      {visible.map(({ model, info }) => {
        const picked = has(models, model);
        const checked = picked || has(added, model);
        return <button key={modelKey(model)} type="button" aria-pressed={checked}
          disabled={!!info?.unavailableReason || (picked && (index === "add" || modelKey(models[index]) !== modelKey(model)))}
          className={cn("flex w-full items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-muted disabled:opacity-60",
            checked && "bg-primary-soft text-primary-text")}
          onClick={() => select(model)}>
          <ModelLabel model={model} info={info} inList />
          <span className="grid size-4 shrink-0 place-items-center">
            {checked ? <Check className="size-4" /> : index === "add" && <span className="size-4 rounded border border-input" />}
          </span>
        </button>;
      })}
    </div>
    {index === "add" && <footer className="flex items-center justify-between gap-2 border-t px-5 py-4">
      <span className="text-meta text-muted-foreground">{models.length + added.length} model{models.length + added.length !== 1 && "s"} selected</span>
      <Btn variant="primary" size="md" disabled={!added.length} onClick={() => onDone([...models, ...added])}>
        Add {added.length || ""} {added.length === 1 ? "model" : "models"}
      </Btn>
    </footer>}
  </>;
}
