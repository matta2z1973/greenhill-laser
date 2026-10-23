"use client";

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useEditor } from "@/lib/editor/store";
import { useUi } from "@/lib/editor/uiStore";
import { dropIndex, rowLabel } from "@/lib/operations";
import { StepRow } from "./StepRow";

interface Drag {
  from: number;
  to: number;
  startY: number;
  dy: number;
  /** Tile midpoints and dragged tile height measured at drag start (page coordinates). */
  mids: number[];
  height: number;
  scroll0: number;
  /** offsetTop/offsetHeight of each tile, for placing the drop slot. */
  layout: { top: number; height: number }[];
}

const GAP = 8; // matches gap-2

/**
 * Operations panel: one tile per colour / image, run top to bottom. Tiles are dragged by their
 * header with pointer events (mouse and touch alike); Alt+↑/↓ moves a focused tile.
 */
export function StepsPanel() {
  const rows = useEditor((s) => s.scene.operations);
  const objects = useEditor((s) => s.scene.objects);
  const reorderRows = useEditor((s) => s.reorderRows);
  const collapsed = useUi((s) => s.collapsed);
  const setAllCollapsed = useUi((s) => s.setAllCollapsed);
  const listRef = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announce, setAnnounce] = useState("");

  // Step numbers count only rows that will actually run.
  let n = 0;
  const numbers = rows.map((r) => (r.operation === "ignore" ? null : ++n));
  const allCollapsed = rows.length > 0 && rows.every((r) => collapsed[r.id]);

  const tiles = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-step]") ?? []);

  const startDrag = (i: number, e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, select")) return;
    const els = tiles();
    const rects = els.map((el) => el.getBoundingClientRect());
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ from: i, to: i, startY: e.clientY, dy: 0, mids: rects.map((r) => r.top + r.height / 2), height: rects[i].height, scroll0: listRef.current?.scrollTop ?? 0, layout: els.map((el) => ({ top: el.offsetTop, height: el.offsetHeight })) });
  };

  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag) return;
    const list = listRef.current;
    if (list) {
      // Scroll the list when dragging near its edges.
      const r = list.getBoundingClientRect();
      if (e.clientY < r.top + 32) list.scrollTop -= 12;
      else if (e.clientY > r.bottom - 32) list.scrollTop += 12;
    }
    const scrolled = (list?.scrollTop ?? 0) - drag.scroll0;
    const dy = e.clientY - drag.startY + scrolled;
    setDrag({ ...drag, dy, to: dropIndex(drag.mids, drag.from, e.clientY + scrolled) });
  };

  const endDrag = () => {
    if (drag && drag.to !== drag.from) {
      reorderRows(drag.from, drag.to);
      setAnnounce(`Moved to step position ${drag.to + 1}.`);
    }
    setDrag(null);
  };

  /** How far each tile is shifted while another is dragged over it (makes room smoothly). */
  const offset = (i: number) => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    const step = drag.height + GAP;
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return -step;
    if (drag.from > drag.to && i >= drag.to && i < drag.from) return step;
    return 0;
  };

  const moveByKey = (i: number, d: -1 | 1) => {
    const to = i + d;
    if (to < 0 || to >= rows.length) return;
    const id = rows[i].id;
    reorderRows(i, to);
    setAnnounce(`${rowLabel(rows[i], objects)} moved to position ${to + 1} of ${rows.length}.`);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-step="${id}"]`)?.focus());
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start gap-2 px-4 pb-2 pt-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Steps</h2>
          <p className="mt-1 text-xs text-stone-500">
            {rows.length ? "The laser runs these top to bottom. Drag a step to change the order." : "Each color in your design gets a step here."}
          </p>
        </div>
        {rows.length > 1 && (
          <button
            type="button"
            onClick={() => setAllCollapsed(rows.map((r) => r.id), !allCollapsed)}
            className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-teal-800 hover:bg-teal-50"
          >
            {allCollapsed ? "Expand all" : "Collapse all"}
          </button>
        )}
      </div>
      <ol ref={listRef} className="relative flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-4" aria-describedby="steps-help">
        {rows.map((row, i) => {
          const dragging = drag?.from === i;
          return (
            <li
              key={row.id}
              data-step={row.id}
              tabIndex={0}
              aria-label={`Step ${numbers[i] ?? "(ignored)"}: ${rowLabel(row, objects)}`}
              onKeyDown={(e) => {
                if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                  e.preventDefault();
                  moveByKey(i, e.key === "ArrowUp" ? -1 : 1);
                }
              }}
              style={{
                transform: `translateY(${offset(i)}px)`,
                transition: dragging || !drag ? "none" : "transform 150ms ease",
                zIndex: dragging ? 10 : undefined,
              }}
              className={`relative rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${dragging ? "shadow-xl" : ""}`}
            >
              <StepRow
                row={row}
                objects={objects}
                number={numbers[i]}
                dragging={dragging}
                handleProps={{ onPointerDown: (e) => startDrag(i, e), onPointerMove: moveDrag, onPointerUp: endDrag, onPointerCancel: () => setDrag(null) }}
              />
            </li>
          );
        })}
        {drag && drag.to !== drag.from && (
          <li aria-hidden className="pointer-events-none absolute left-3 right-3 rounded-xl border-2 border-dashed border-teal-600 bg-teal-50/60" style={{ top: slotTop(drag), height: drag.height }} />
        )}
      </ol>
      <p id="steps-help" className="sr-only">
        Focus a step and press Alt plus Up or Down arrow to move it.
      </p>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
    </section>
  );
}

/** Where the dragged tile will land (layout coordinates inside the list), shown as a dashed slot. */
function slotTop(drag: Drag): number {
  const t = drag.layout[drag.to];
  if (!t) return 0;
  // Moving up: the slot starts where tile 'to' starts. Moving down: it ends where tile 'to' ends.
  return drag.to < drag.from ? t.top : t.top + t.height - drag.height;
}
