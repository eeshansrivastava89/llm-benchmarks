import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { ArrowUpRight, Check, ChevronDown } from "lucide-react";
import { IS_STATIC_MODE } from "@/api";
import { cn } from "@/lib/utils";

export type Tone = "neutral" | "accent" | "good" | "warn" | "bad";

export const FILL = {
  frame: "md:has-[[data-fill]]:h-dvh",
  page: "md:has-[[data-fill]]:h-full",
  body: "md:has-[[data-fill]]:min-h-0 md:has-[[data-fill]]:flex-1 md:has-[[data-fill]]:items-stretch",
  main: "md:has-[[data-fill]]:min-h-0 md:[&>:has([data-fill])]:min-h-0 md:[&>:has([data-fill])]:flex-1",
};

function useScrolled(past = 4): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > past);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, [past]);
  return scrolled;
}

export function Page({
  title,
  subtitle,
  beside,
  actions,
  full = true,
  fill = false,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  beside?: ReactNode;
  actions?: ReactNode;
  full?: boolean;
  fill?: boolean;
  children: ReactNode;
}) {
  const scrolled = useScrolled();
  return (
    <div
      data-page
      data-fill={fill ? "" : undefined}
      className={cn(
        "mx-auto flex w-full flex-col gap-3 md:gap-4",
        fill ? "h-[calc(100dvh-5rem)] md:h-full" : "",
        full ? "max-w-none" : "max-w-4xl",
      )}
    >
      <header
        data-scrolled={scrolled || undefined}
        className={cn(
          "z-20 flex min-h-9 flex-wrap items-end justify-between gap-x-5 gap-y-2",
          !fill && "md:sticky md:top-0 md:-mt-3 md:-mb-2 md:border-b md:bg-background md:pt-3 md:pb-3 md:transition-colors",
          !fill && !scrolled && "md:border-transparent",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="truncate text-[1.5rem] leading-tight font-bold tracking-tight md:text-title md:font-semibold">
              {title}
            </h1>
            {beside}
          </div>
          {subtitle && <p className="mt-0.5 text-meta text-muted-foreground">{subtitle}</p>}
        </div>
        {(actions || IS_STATIC_MODE) && (
          <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            {actions}
            {IS_STATIC_MODE && (
              <a
                href="https://eeshans.com"
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-lg border bg-card px-2.5 text-label text-muted-foreground shadow-(--shadow-card) transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <span>by</span>
                <span className="font-medium text-foreground">eeshans.com</span>
                <ArrowUpRight className="size-3 text-muted-foreground" strokeWidth={1.75} aria-hidden />
              </a>
            )}
          </div>
        )}
      </header>
      <div className={cn("flex min-w-0 flex-1 flex-col gap-4", fill && "min-h-0")}>
        {children}
      </div>
    </div>
  );
}

export function Count({
  children,
  tone,
  className,
}: {
  children: ReactNode;
  tone?: "good" | "accent";
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border border-input bg-card px-1.5 text-label font-semibold leading-none whitespace-nowrap text-foreground tnum",
        tone === "good" && "border-good/40 text-good-text",
        tone === "accent" && "border-transparent bg-primary-soft text-primary-text",
        className,
      )}
    >
      {children}
    </span>
  );
}

const BADGE: Record<Tone, string> = {
  neutral: "bg-muted text-ink-2",
  accent: "bg-primary-soft text-primary-text",
  good: "bg-good-soft text-good-text",
  warn: "bg-warn-soft text-warn-text",
  bad: "bg-bad-soft text-bad-text",
};

const DOT: Record<Tone, string> = {
  neutral: "bg-faint",
  accent: "bg-primary",
  good: "bg-good",
  warn: "bg-warn",
  bad: "bg-bad",
};

export function Badge({
  tone = "neutral",
  title,
  className,
  children,
}: {
  tone?: Tone;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-micro font-medium whitespace-nowrap",
        BADGE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Status({
  tone,
  pulse,
  children,
}: {
  tone: "good" | "warn" | "bad" | "accent" | "idle";
  pulse?: boolean;
  children: ReactNode;
}) {
  const t: Tone = tone === "idle" ? "neutral" : tone;
  return (
    <span className="inline-flex items-center gap-1.5 text-label whitespace-nowrap text-ink-2">
      <span className={cn("size-1.5 shrink-0 rounded-full", DOT[t], pulse && "animate-pulse")} />
      {children}
    </span>
  );
}

export function Key({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "hidden md:inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm border border-input bg-card px-1 font-mono text-[11px] leading-none text-muted-foreground",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function Btn({
  variant = "outline",
  size = "sm",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "accent" | "outline" | "ghost" | "bad" | "good";
  size?: "xs" | "sm" | "md";
}) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "pressable inline-flex shrink-0 items-center justify-center gap-1.5 font-medium whitespace-nowrap disabled:pointer-events-none disabled:opacity-45",
        size === "xs" && "h-6 rounded-md px-2 text-label",
        size === "sm" && "h-7.5 rounded-lg px-2.5 text-meta",
        size === "md" && "h-9 rounded-lg px-3.5 text-body",
        variant === "primary" && "bg-primary text-primary-foreground hover:opacity-92",
        variant === "accent" && "border border-primary/40 bg-primary-soft text-primary-text hover:bg-primary-soft/80",
        variant === "outline" && "border border-input bg-card text-foreground hover:bg-muted",
        variant === "ghost" && "text-ink-2 hover:bg-muted hover:text-foreground",
        variant === "bad" && "border border-bad/30 bg-bad-soft text-bad-text hover:bg-bad-soft/80",
        variant === "good" && "border border-good/40 bg-good-soft text-good-text hover:bg-good-soft/80",
        className,
      )}
    />
  );
}

export function Panel({
  title,
  count,
  actions,
  className,
  children,
}: {
  title?: ReactNode;
  count?: number;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("surface min-w-0 overflow-clip", className)}>
      {(title || actions) && (
        <header className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-2">
          <h2 className="flex min-w-0 items-center gap-2 text-body font-medium">
            {title}
            {count !== undefined && <Count>{count}</Count>}
          </h2>
          {actions && <div className="flex items-center gap-2 text-label">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-6 py-12 text-center text-meta text-muted-foreground">{children}</p>;
}

export function ErrorNote({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl bg-bad-soft px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-bad-text">Something went wrong</p>
        <p className="text-meta break-words text-ink-2">{children}</p>
      </div>
      {retry && <Btn variant="outline" size="sm" onClick={retry}>Retry</Btn>}
    </div>
  );
}

/** Desktop: centered modal over dimmed page (no blur, personal-app rule). Phone: native bottom sheet with grab handle. */
export function ChoiceMenu({ label, value, options, onChange, className }: {
  label: string;
  value: string;
  options: { value: string; label: string; detail?: string | number }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  const selected = options.find(o => o.value === value)?.label ?? value;
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger aria-label={`${label}, ${selected}`}
      className={cn("flex shrink-0 items-center justify-between gap-2 rounded-lg text-meta font-medium hover:bg-muted data-[state=open]:bg-muted", className)}>
      <span className="truncate">{selected}</span><ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content align="end" sideOffset={5} collisionPadding={10}
        className="z-[60] max-h-[min(500px,var(--radix-dropdown-menu-content-available-height))] max-w-[min(36rem,calc(100vw-24px))] min-w-[max(9rem,var(--radix-dropdown-menu-trigger-width))] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1 shadow-(--shadow-float)">
        <DropdownMenu.RadioGroup value={value} onValueChange={onChange} aria-label={label}>
          {options.map(o => <DropdownMenu.RadioItem key={o.value} value={o.value} textValue={o.label}
            className="flex cursor-pointer items-center gap-2 rounded-lg py-2 pr-3 pl-2 text-meta outline-none select-none data-[highlighted]:bg-muted data-[state=checked]:text-primary-text">
            <span className="size-3.5 shrink-0"><DropdownMenu.ItemIndicator><Check className="size-3.5" /></DropdownMenu.ItemIndicator></span>
            <span className="min-w-0 wrap-anywhere">{o.label}</span>
            {o.detail != null && <span className="ml-auto max-w-[50%] pl-3 text-label wrap-anywhere text-muted-foreground tnum">{o.detail}</span>}
          </DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

export function ModalSheet({
  open,
  onClose,
  wide = false,
  className,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  wide?: boolean;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 md:items-center md:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={cn(
          "flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[20px] bg-popover shadow-(--shadow-float) md:rounded-xl",
          wide ? "md:max-w-[1140px]" : "md:max-w-[900px]",
          className,
        )}
      >
        <div className="mx-auto mt-2 mb-0.5 h-1 w-9 shrink-0 rounded-full bg-faint/60 md:hidden" />
        {children}
      </div>
    </div>
  );
}
