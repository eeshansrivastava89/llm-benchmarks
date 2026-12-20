import type { ReactElement, ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { Popover, Tooltip } from "radix-ui";
import { matchingSkills } from "../../../src/lib/run-config.ts";
import type { Profile } from "../../../server/profiles.ts";
import type { RunLibrary } from "../../../server/run-queue.ts";

const panel = "z-[60] max-w-[calc(100vw-1.5rem)] rounded-xl border border-input bg-popover px-4 py-3 text-meta leading-relaxed text-ink-2 shadow-(--shadow-float)";

export function Hint({ children, text }: { children: ReactElement; text: ReactNode }) {
  return <Tooltip.Root disableHoverableContent>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Content sideOffset={7} collisionPadding={12} className={panel + " w-72"}>
        {text}
      </Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>;
}

// A tap target for the same explanations, independent of the controls that change a run.
export function SettingHelp({ label, children }: { label: string; children: ReactNode }) {
  return <Popover.Root>
    <Popover.Trigger aria-label={`About ${label.toLowerCase()}`}
      className="flex min-h-6 w-fit items-center gap-1.5 font-medium hover:text-primary-text data-[state=open]:text-primary-text">
      {label}<CircleHelp className="size-3.5 text-muted-foreground" />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" align="start" sideOffset={7} collisionPadding={12} aria-label={label}
        className={panel + " max-h-[min(65dvh,var(--radix-popover-content-available-height))] w-80 space-y-3 overflow-y-auto overscroll-contain"}>
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function profileHelp(profile: Profile, skills: RunLibrary["skills"], tasks: { id: string; title: string }[]) {
  if (profile.id === "A") return "Runs the original benchmark with Pi’s usual instructions and no extra guidance.";
  const standard = profile.version === 1 && (profile.id === "B" || profile.id === "C");
  const instructions = standard
    ? "Asks the model to check assumptions, verify claims and test its work before finishing."
    : profile.instructions.trim();
  if (!profile.skills.length) return instructions || "Adds no extra instructions or checks.";

  const checks = new Map<string, string[]>();
  for (const task of tasks) {
    const names = matchingSkills(skills, profile, task.id).map(s => s.name).join(" · ") || "No matching checks";
    if (!checks.has(names)) checks.set(names, []);
    checks.get(names)!.push(task.title);
  }
  return <>
    {standard && profile.id === "C" ? "Includes Guidelines and adds skills for the selected benchmarks. Select this alone to use both in one run." : instructions}
    {!tasks.length && <span className="block">Select a benchmark to see which checks apply.</span>}
    {[...checks].map(([names, titles]) => <span key={names} className="mt-1.5 block">
      <span className="block text-label font-medium text-muted-foreground">{titles.join(", ")}</span>
      {names}
    </span>)}
  </>;
}

export const orderHelp = {
  ordered: "Run models from top to bottom. Each model tries profiles in the order you selected them.",
  shuffled: "Randomize the order of model and profile pairs for each benchmark and repeat. Benchmark order stays fixed.",
};
