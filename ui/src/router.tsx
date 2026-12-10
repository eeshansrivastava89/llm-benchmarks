import { useEffect, useState } from "react";
import { createRootRoute, createRoute, createRouter, Outlet, useNavigate } from "@tanstack/react-router";
import { useHotkeys } from "react-hotkeys-hook";

import { connectEvents, IS_STATIC_MODE } from "./api";
import { RunComposer } from "./components/RunComposer";
import { FILL } from "./components/shell";
import { Sidebar, TabBar } from "./components/Sidebar";
import { cn } from "./lib/utils";
import { ComparePage } from "./pages/ComparePage";
import { GalleryPage } from "./pages/GalleryPage";
import { LivePage } from "./pages/LivePage";
import { SettingsPage } from "./pages/SettingsPage";

// Shared lightweight UI state for benchmark filter + compare selection across pages
const appState = {
  listeners: new Set<() => void>(),
  selectedBenchmark: "all",
  compareDirs: [] as string[],
  composerOpen: false,
  notify() {
    for (const fn of this.listeners) fn();
  },
  setBenchmark(id: string) {
    this.selectedBenchmark = id;
    this.notify();
  },
  toggleCompare(dir: string) {
    const idx = this.compareDirs.indexOf(dir);
    if (idx >= 0) this.compareDirs = this.compareDirs.filter((d) => d !== dir);
    else if (this.compareDirs.length < 4) this.compareDirs = [...this.compareDirs, dir];
    this.notify();
  },
  setCompareDirs(dirs: string[]) {
    this.compareDirs = dirs.slice(0, 4);
    this.notify();
  },
  clearCompare() {
    this.compareDirs = [];
    this.notify();
  },
  setComposer(open: boolean) {
    if (IS_STATIC_MODE) return;
    this.composerOpen = open;
    this.notify();
  },
};

function useAppState() {
  const [, tick] = useState(0);
  useEffect(() => {
    const fn = () => tick((n) => n + 1);
    appState.listeners.add(fn);
    return () => {
      appState.listeners.delete(fn);
    };
  }, []);
  return appState;
}

function Frame() {
  const s = useAppState();
  const navigate = useNavigate();

  useEffect(() => {
    connectEvents();
  }, []);

  useHotkeys("n", () => s.setComposer(true), { preventDefault: true, enabled: !IS_STATIC_MODE });
  useHotkeys("1", () => void navigate({ to: "/" }));
  useHotkeys("2", () => { if (!IS_STATIC_MODE) void navigate({ to: "/live" }); });
  useHotkeys("3", () => void navigate({ to: "/compare" }));
  useHotkeys("4", () => { if (!IS_STATIC_MODE) void navigate({ to: "/settings" }); });
  useHotkeys("c", () => { if (s.compareDirs.length >= 2) void navigate({ to: "/compare" }); });
  useHotkeys(
    "/",
    () => {
      const el = document.getElementById("gallery-search");
      if (el instanceof HTMLInputElement) el.focus();
    },
    { preventDefault: true },
  );

  return (
    <div className="min-h-dvh md:flex">
      <Sidebar
        onNewRun={() => s.setComposer(true)}
        compareCount={s.compareDirs.length}
        selectedBenchmark={s.selectedBenchmark}
        onSelectBenchmark={(id) => {
          s.setBenchmark(id);
          void navigate({ to: "/" });
        }}
      />
      <main
        id="content"
        className={cn(
          "min-w-0 flex-1 overflow-x-clip px-4 pt-4 pb-20 md:px-7 md:pt-6 md:pb-10",
          FILL.frame,
        )}
      >
        <Outlet />
      </main>
      <TabBar onNewRun={() => s.setComposer(true)} compareCount={s.compareDirs.length} />
      {!IS_STATIC_MODE && (
        <RunComposer
          open={s.composerOpen}
          onClose={() => s.setComposer(false)}
          onStarted={() => void navigate({ to: "/live" })}
        />
      )}
    </div>
  );
}

function GalleryRouteView() {
  const s = useAppState();
  return (
    <GalleryPage
      selectedBenchmark={s.selectedBenchmark}
      onSelectBenchmark={(id) => s.setBenchmark(id)}
      compareDirs={s.compareDirs}
      onToggleCompare={(dir) => s.toggleCompare(dir)}
      onClearCompare={() => s.clearCompare()}
    />
  );
}

function LiveRouteView() {
  const s = useAppState();
  return <LivePage onOpenComposer={() => s.setComposer(true)} />;
}

function CompareRouteView() {
  const s = useAppState();
  return (
    <ComparePage
      compareDirs={s.compareDirs}
      onSetCompareDirs={(dirs) => s.setCompareDirs(dirs)}
      onToggleCompare={(dir) => s.toggleCompare(dir)}
    />
  );
}

const rootRoute = createRootRoute({
  component: Frame,
  notFoundComponent: () => <p className="p-6 text-meta text-muted-foreground">Page not found.</p>,
});

const galleryRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: GalleryRouteView });
const liveRoute = createRoute({ getParentRoute: () => rootRoute, path: "/live", component: LiveRouteView });
const compareRoute = createRoute({ getParentRoute: () => rootRoute, path: "/compare", component: CompareRouteView });
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsPage });

export const router = createRouter({
  routeTree: rootRoute.addChildren(
    IS_STATIC_MODE
      ? [galleryRoute, compareRoute]
      : [galleryRoute, liveRoute, compareRoute, settingsRoute],
  ),
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
