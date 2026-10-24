"use client";

import { useRef, useState, type ReactNode } from "react";

const OPEN = -104;

/**
 * Swipe a tile left (finger or mouse) to reveal a Delete button behind it. Vertical drags
 * still scroll the page. When `enabled` is false the tile just sits there.
 */
export function SwipeToDelete({ enabled, onDelete, label, children }: { enabled: boolean; onDelete(): void; label: string; children: ReactNode }) {
  const [x, setX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x0: number; y0: number; base: number; decided: boolean; id: number } | null>(null);

  if (!enabled) return <>{children}</>;

  return (
    <div className="relative overflow-hidden rounded-xl bg-red-600">
      <button
        type="button"
        onClick={() => {
          setX(0);
          onDelete();
        }}
        tabIndex={x === OPEN ? 0 : -1}
        aria-label={`Delete ${label}`}
        className="absolute inset-y-0 right-0 w-[104px] text-sm font-bold text-white"
      >
        Delete
      </button>
      <div
        className={`relative touch-pan-y ${dragging ? "" : "transition-transform duration-200"}`}
        style={{ transform: `translateX(${x}px)` }}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest("button, a, input")) return;
          start.current = { x0: e.clientX, y0: e.clientY, base: x, decided: false, id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s || s.id !== e.pointerId) return;
          const dx = e.clientX - s.x0;
          const dy = e.clientY - s.y0;
          if (!s.decided) {
            if (Math.hypot(dx, dy) < 8) return;
            if (Math.abs(dy) > Math.abs(dx)) return void (start.current = null); // scrolling
            s.decided = true;
            setDragging(true);
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          setX(Math.min(0, Math.max(OPEN - 30, s.base + dx)));
        }}
        onPointerUp={() => {
          if (start.current?.decided) setX((v) => (v < OPEN / 2 ? OPEN : 0));
          start.current = null;
          setDragging(false);
        }}
        onPointerCancel={() => {
          start.current = null;
          setDragging(false);
          setX(0);
        }}
        onKeyDown={(e) => {
          // Keyboard: Delete reveals the button, Esc hides it.
          if (e.key === "Delete") setX(OPEN);
          if (e.key === "Escape") setX(0);
        }}
      >
        {children}
      </div>
    </div>
  );
}
