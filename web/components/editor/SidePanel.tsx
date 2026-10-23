"use client";

import type { ReactNode } from "react";
import { useUi, type PanelSide } from "@/lib/editor/uiStore";
import { Icon } from "../ui/Icon";

/**
 * A side panel that slides away toward its own edge of the screen, leaving a slim labelled
 * strip to bring it back. The canvas resizes itself (ResizeObserver) to fill the freed space.
 */
export function SidePanel({ side, title, widthClass, className = "", children }: {
  side: PanelSide;
  title: string;
  widthClass: string;
  className?: string;
  children: ReactNode;
}) {
  const open = useUi((s) => s.panels[side]);
  const toggle = useUi((s) => s.togglePanel);
  const border = side === "left" ? "border-r" : "border-l";

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => toggle(side)}
        title={`Show ${title}`}
        aria-label={`Show ${title} panel`}
        aria-expanded={false}
        className={`flex w-8 shrink-0 flex-col items-center gap-3 ${border} border-stone-200 bg-stone-50 py-3 text-stone-500 hover:bg-stone-100 hover:text-stone-800`}
      >
        <Icon name={side === "left" ? "chevronRight" : "chevronLeft"} />
        <span className="text-xs font-semibold uppercase tracking-wide [writing-mode:vertical-rl]">{title}</span>
      </button>
    );
  }

  return (
    <aside className={`relative ${widthClass} shrink-0 ${border} border-stone-200 bg-stone-50 ${className}`}>
      {children}
      {/* tab on the inner edge: pushes the panel toward its side of the screen */}
      <button
        type="button"
        onClick={() => toggle(side)}
        title={`Hide ${title}`}
        aria-label={`Hide ${title} panel`}
        aria-expanded
        className={`absolute top-1/2 z-20 grid h-12 w-4 -translate-y-1/2 place-items-center border border-stone-300 bg-white text-stone-500 shadow-sm hover:bg-stone-100 hover:text-stone-800 ${
          side === "left" ? "-right-4 rounded-r-md border-l-0" : "-left-4 rounded-l-md border-r-0"
        }`}
      >
        <Icon name={side === "left" ? "chevronLeft" : "chevronRight"} className="h-3.5 w-3.5" />
      </button>
    </aside>
  );
}
