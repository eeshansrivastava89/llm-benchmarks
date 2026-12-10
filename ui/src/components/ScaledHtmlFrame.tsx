import { useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

const DEFAULT_VIEWPORT = { width: 1600, height: 900 };

/**
 * Renders a sandboxed HTML benchmark iframe at its native benchmark viewport
 * (default 1600×900) and scales it smoothly to fit the container. This keeps
 * hardcoded pixel sizes (petals, particles, stroke widths) proportional to
 * the captured snapshot across Gallery cards, Compare tiles, and Detail views.
 */
export function ScaledHtmlFrame({
  src,
  title,
  viewport = DEFAULT_VIEWPORT,
  interactive = true,
  fadeIn = false,
  className,
}: {
  src: string;
  title: string;
  viewport?: { width: number; height: number };
  interactive?: boolean;
  fadeIn?: boolean;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const [loaded, setLoaded] = useState(false);

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBox({ width: rect.width, height: rect.height });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);
  const scale = box ? Math.min(box.width / vw, box.height / vh) : 0;
  const offsetX = box ? (box.width - vw * scale) / 2 : 0;
  const offsetY = box ? (box.height - vh * scale) / 2 : 0;
  const visible = scale > 0 && (!fadeIn || loaded);

  return (
    <div
      ref={hostRef}
      className={cn(
        "relative size-full overflow-hidden",
        !interactive && "pointer-events-none",
        className,
      )}
    >
      {scale > 0 && (
        <iframe
          sandbox="allow-scripts"
          src={src}
          title={title}
          onLoad={() => setLoaded(true)}
          style={{
            width: `${vw}px`,
            height: `${vh}px`,
            transform: `translate(${offsetX}px, ${offsetY}px) scale(${scale})`,
            transformOrigin: "top left",
          }}
          className={cn(
            "absolute top-0 left-0 border-0",
            !interactive && "pointer-events-none",
            fadeIn && "transition-opacity duration-150",
            visible ? "opacity-100" : "opacity-0",
          )}
        />
      )}
    </div>
  );
}
