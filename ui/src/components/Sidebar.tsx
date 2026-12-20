import { useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { Activity, ClipboardList, Columns2, LayoutGrid, Moon, Plus, ShieldCheck, Sun, type LucideIcon } from "lucide-react";

import { IS_STATIC_MODE, useBenchmarks, useLive, usePlans, useProviders, useRuns } from "@/api";
import { cn } from "@/lib/utils";
import { Badge, Key, Status } from "./shell";

interface NavItem {
  to: "/" | "/live" | "/plans" | "/compare" | "/settings";
  label: string;
  icon: LucideIcon;
  count?: number | null;
  tone?: "neutral" | "accent" | "warn";
  active: boolean;
}

function useSidebarLinks(compareCount: number) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const runs = useRuns().data;
  const live = useLive().data?.live;
  const plans = usePlans().data?.plans;
  const activeLive = live && (live.status === "running" || live.status === "capturing" || live.status === "starting");

  const items: NavItem[] = [
    {
      to: "/",
      label: "Gallery",
      icon: LayoutGrid,
      count: runs?.runs.length ?? null,
      tone: "neutral",
      active: pathname === "/",
    },
    ...(!IS_STATIC_MODE
      ? [{
          to: "/live" as const,
          label: "Live",
          icon: Activity,
          active: pathname === "/live",
        }, {
          to: "/plans" as const,
          label: "Plans",
          icon: ClipboardList,
          count: plans?.filter(p => !p.interactive || p.status !== "finished").length || null,
          active: pathname === "/plans",
        }]
      : []),
    {
      to: "/compare",
      label: "Compare",
      icon: Columns2,
      count: compareCount > 0 ? compareCount : null,
      tone: "neutral",
      active: pathname === "/compare",
    },
    ...(!IS_STATIC_MODE
      ? [{
          to: "/settings" as const,
          label: "Settings",
          icon: ShieldCheck,
          count: runs?.unpublishedCount ? runs.unpublishedCount : null,
          tone: "warn" as const,
          active: pathname === "/settings",
        }]
      : []),
  ];
  return { items, activeLive };
}

function ThemeButton() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const flip = () => {
    const next = !dark;
    setDark(next);
    window.__setTheme?.(next ? "dark" : "light");
  };
  const Icon = dark ? Sun : Moon;
  return (
    <button
      type="button"
      onClick={flip}
      className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-body text-ink-2 transition-colors hover:bg-muted hover:text-foreground"
    >
      <Icon className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
      <span>{dark ? "Light theme" : "Dark theme"}</span>
    </button>
  );
}

export function Sidebar({
  onNewRun,
  compareCount,
  selectedBenchmark,
  onSelectBenchmark,
}: {
  onNewRun: () => void;
  compareCount: number;
  selectedBenchmark: string;
  onSelectBenchmark: (id: string) => void;
}) {
  const { items, activeLive } = useSidebarLinks(compareCount);
  const benchmarks = useBenchmarks().data?.benchmarks ?? [];
  const runs = useRuns().data?.runs ?? [];
  const providers = useProviders().data?.providers ?? [];
  const localProviders = providers.filter((p) => p.backend.location === "local");
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  return (
    <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r bg-background px-3 py-4 md:flex">
      <div className="flex flex-col gap-0.5 px-2.5">
        <Link to="/" className="text-body font-semibold tracking-tight text-foreground">
          Visual LLM Bench
        </Link>
        <a
          href="https://eeshans.com"
          target="_blank"
          rel="noreferrer"
          className="w-fit text-label text-muted-foreground transition-colors hover:text-foreground"
        >
          by <span className="font-medium text-ink-2 underline decoration-border underline-offset-3 hover:text-primary-text hover:decoration-primary">eeshans.com</span>
        </a>
      </div>

      {!IS_STATIC_MODE && (
        <button
          type="button"
          onClick={onNewRun}
          className="-mt-1 flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-body text-ink-2 transition-colors hover:bg-muted hover:text-foreground"
        >
          <Plus className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          <span className="flex-1 text-left">New run</span>
          <Key>n</Key>
        </button>
      )}

      <nav aria-label="Pages" className="flex flex-col gap-4">
        <ul className="flex flex-col gap-0.5">
          {items.map((item) => (
            <li key={item.to}>
              <Link
                to={item.to}
                onClick={item.to === "/" ? () => onSelectBenchmark("all") : undefined}
                className={cn(
                  "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-body transition-colors",
                  item.active
                    ? "bg-card font-medium text-foreground shadow-(--shadow-card)"
                    : "text-ink-2 hover:bg-muted hover:text-foreground",
                )}
              >
                <item.icon
                  className={cn("size-4 shrink-0", item.active ? "text-foreground" : "text-muted-foreground")}
                  strokeWidth={1.75}
                  aria-hidden
                />
                <span className="flex-1 truncate">{item.label}</span>
                {item.to === "/live" && activeLive && <span className="size-2 rounded-full bg-primary" role="status" aria-label="Run active" />}
                {item.count !== null && item.count !== undefined && (
                  <Badge tone={item.tone ?? "neutral"} className="tnum">{item.count}</Badge>
                )}
              </Link>
            </li>
          ))}
        </ul>

        {benchmarks.length > 0 && (
          <div>
            <p className="px-2.5 pb-1 text-label text-faint">Benchmarks</p>
            <ul className="flex flex-col gap-0.5">
              {benchmarks.map((b) => {
                const count = runs.filter((r) => r.benchmark.id === b.id).length;
                const active = pathname === "/" && selectedBenchmark === b.id;
                return (
                  <li key={b.id}>
                    <button
                      type="button"
                      onClick={() => onSelectBenchmark(active ? "all" : b.id)}
                      className={cn(
                        "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-body transition-colors",
                        active
                          ? "bg-card font-medium text-foreground shadow-(--shadow-card)"
                          : "text-ink-2 hover:bg-muted hover:text-foreground",
                      )}
                    >
                      <span className={cn("size-1.5 shrink-0 rounded-full", active ? "bg-primary" : "bg-faint")} />
                      <span className="flex-1 truncate">{b.title}</span>
                      <span className="text-label text-muted-foreground tnum">{count}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </nav>

      <div className="mt-auto flex flex-col gap-2 border-t pt-3">
        {!IS_STATIC_MODE && localProviders.length > 0 && (
          <div className="flex flex-col gap-1 px-2.5 pb-1">
            {localProviders.map((p) => (
              <Status key={p.provider} tone={p.backend.status === "online" ? "good" : "idle"}>
                {p.provider} {p.backend.status === "online" ? `online · ${p.models.length}` : "offline"}
              </Status>
            ))}
          </div>
        )}
        <ThemeButton />
      </div>
    </aside>
  );
}

export function TabBar({
  onNewRun,
  compareCount,
}: {
  onNewRun: () => void;
  compareCount: number;
}) {
  const { items, activeLive } = useSidebarLinks(compareCount);
  return (
    <nav
      aria-label="Tabs"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border/70 bg-background/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden"
    >
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          className={cn(
            "relative flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium",
            item.active ? "text-primary-text" : "text-muted-foreground",
          )}
        >
          <item.icon className="size-5" strokeWidth={1.7} aria-hidden />
          <span>{item.label}</span>
          {item.to === "/live" && activeLive && (
            <span className="absolute top-2 left-1/2 ml-2 size-2 rounded-full bg-primary" />
          )}
        </Link>
      ))}
      {!IS_STATIC_MODE && (
        <button
          type="button"
          onClick={onNewRun}
          className="flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-primary-text"
        >
          <Plus className="size-5.5" strokeWidth={2.1} aria-hidden />
          <span>Run</span>
        </button>
      )}
    </nav>
  );
}

declare global {
  interface Window {
    __setTheme?: (mode: "light" | "dark") => void;
  }
}
