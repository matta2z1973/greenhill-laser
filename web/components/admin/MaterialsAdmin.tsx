"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { BUILTIN_MATERIALS, listAllMaterials, saveMaterial, saveMaterialOrder, type Material } from "@/lib/materials";
import { dropIndex } from "@/lib/operations";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { MaterialForm } from "./MaterialForm";

interface Drag {
  from: number;
  to: number;
  startY: number;
  dy: number;
  /** Tile midpoints and dragged tile height measured at drag start. */
  mids: number[];
  height: number;
}

const GAP = 8; // matches space-y-2

/**
 * Edit presets: all fields, add, deactivate, reorder. Students only ever see active ones.
 * Tiles are dragged by their grip (mouse and touch, like editor steps); Alt+↑/↓ moves a focused tile.
 */
export function MaterialsAdmin() {
  const [list, setList] = useState<Material[] | null>(null);
  const [open, setOpen] = useState<string | null>(null); // slug or "new"
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    listAllMaterials().then(setList, (e: Error) => setMessage({ ok: false, text: e.message }));
  }, []);

  const report = (ok: boolean, text: string) => setMessage({ ok, text });

  const save = async (m: Material) => {
    const saved = await saveMaterial(m); // throws readable errors to the form
    setList((l) => {
      const rest = (l ?? []).filter((x) => x.dbId !== saved.dbId);
      return [...rest, saved].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    });
    setOpen(null);
    report(true, `Saved “${saved.name}”.`);
  };

  const listRef = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announce, setAnnounce] = useState("");

  const reorder = async (from: number, to: number) => {
    if (!list || to < 0 || to >= list.length || to === from) return;
    const next = [...list];
    next.splice(to, 0, ...next.splice(from, 1));
    const renumbered = next.map((m, k) => ({ ...m, sortOrder: (k + 1) * 10 }));
    setList(renumbered);
    try {
      await saveMaterialOrder(renumbered);
    } catch (e) {
      report(false, e instanceof Error ? e.message : String(e));
    }
  };

  const startDrag = (i: number, e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || open) return; // an open form makes tile heights jump; reorder with it closed
    const rects = Array.from(listRef.current?.children ?? []).map((el) => el.getBoundingClientRect());
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ from: i, to: i, startY: e.clientY, dy: 0, mids: rects.map((r) => r.top + r.height / 2), height: rects[i].height });
  };

  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (drag) setDrag({ ...drag, dy: e.clientY - drag.startY, to: dropIndex(drag.mids, drag.from, e.clientY) });
  };

  const endDrag = () => {
    if (drag && drag.to !== drag.from && list) {
      void reorder(drag.from, drag.to);
      setAnnounce(`${list[drag.from].name} moved to position ${drag.to + 1}.`);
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
    if (!list) return;
    const to = i + d;
    if (to < 0 || to >= list.length) return;
    const key = list[i].dbId ?? list[i].id;
    void reorder(i, to);
    setAnnounce(`${list[i].name} moved to position ${to + 1} of ${list.length}.`);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-material="${key}"]`)?.focus());
  };

  const toggleActive = async (m: Material) => {
    try {
      await save({ ...m, active: !(m.active ?? true) });
    } catch (e) {
      report(false, e instanceof Error ? e.message : String(e));
    }
  };

  const blank = (): Material => {
    const base = list?.[0] ?? BUILTIN_MATERIALS[0];
    return { ...structuredClone(base), id: "", name: "", dbId: undefined, active: true, sortOrder: ((list?.length ?? 0) + 1) * 10 };
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-stone-600">Students see active materials in this order (drag a tile by its grip to move it). Changes apply to new designs and when a student re-picks a material.</p>
        <Button variant="primary" icon="plus" onClick={() => setOpen("new")} disabled={!list}>
          Add material
        </Button>
      </div>
      {message && <p className={`rounded-lg p-2 text-sm ${message.ok ? "bg-teal-50 text-teal-900" : "bg-red-50 text-red-800"}`}>{message.text}</p>}
      {open === "new" && <MaterialForm initial={blank()} isNew onSave={save} onCancel={() => setOpen(null)} />}
      {!list ? (
        <p className="text-sm text-stone-500">Loading…</p>
      ) : (
        <ol ref={listRef} className="space-y-2" aria-describedby="materials-help">
          {list.map((m, i) => {
            const dragging = drag?.from === i;
            return (
            <li
              key={m.dbId ?? m.id}
              data-material={m.dbId ?? m.id}
              tabIndex={0}
              aria-label={`${m.name}, position ${i + 1} of ${list.length}`}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                  e.preventDefault();
                  moveByKey(i, e.key === "ArrowUp" ? -1 : 1);
                }
              }}
              style={{
                transform: `translateY(${offset(i)}px)`,
                transition: dragging || !drag ? "none" : "transform 150ms ease",
                zIndex: dragging ? 10 : undefined,
              }}
              className={`relative rounded-xl bg-white outline-none ring-1 ring-stone-200 focus-visible:ring-2 focus-visible:ring-teal-600 ${m.active === false ? "opacity-60" : ""} ${dragging ? "shadow-xl" : ""}`}
            >
              <div className="flex items-center gap-2 p-3">
                <span
                  title={open ? "Close the form to reorder" : "Drag to reorder"}
                  onPointerDown={(e) => startDrag(i, e)}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={() => setDrag(null)}
                  className={`-m-1 touch-none select-none rounded-md p-1 ${open ? "cursor-not-allowed opacity-40" : dragging ? "cursor-grabbing" : "cursor-grab hover:bg-stone-100"}`}
                >
                  <Icon name="grip" className="h-5 w-5 text-stone-400" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {m.name} {m.active === false && <span className="ml-1 rounded bg-stone-200 px-1.5 py-0.5 text-[11px] font-semibold">hidden</span>}
                  </p>
                  <p className="text-xs text-stone-500">
                    {m.id} · {m.thickness} mm · cut {m.cut.speed} mm/min @ {m.cut.power}% · engrave {m.engrave.speed} @ {m.engrave.power}%
                  </p>
                </div>
                <Button size="sm" onClick={() => setOpen(open === m.id ? null : m.id)}>
                  {open === m.id ? "Close" : "Edit"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void toggleActive(m)}>
                  {m.active === false ? "Show to students" : "Hide"}
                </Button>
              </div>
              {open === m.id && (
                <div className="border-t border-stone-100 p-3">
                  <MaterialForm initial={m} onSave={save} onCancel={() => setOpen(null)} />
                </div>
              )}
            </li>
            );
          })}
        </ol>
      )}
      <p id="materials-help" className="sr-only">
        Focus a material and press Alt plus Up or Down arrow to move it.
      </p>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
    </section>
  );
}
