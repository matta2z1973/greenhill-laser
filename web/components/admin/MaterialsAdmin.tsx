"use client";

import { useEffect, useState } from "react";
import { BUILTIN_MATERIALS, listAllMaterials, saveMaterial, saveMaterialOrder, type Material } from "@/lib/materials";
import { Button } from "../ui/Button";
import { MaterialForm } from "./MaterialForm";

/** Edit presets: all fields, add, deactivate, reorder. Students only ever see active ones. */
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

  const move = async (i: number, d: -1 | 1) => {
    if (!list) return;
    const next = [...list];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    const renumbered = next.map((m, k) => ({ ...m, sortOrder: (k + 1) * 10 }));
    setList(renumbered);
    try {
      await saveMaterialOrder(renumbered);
    } catch (e) {
      report(false, e instanceof Error ? e.message : String(e));
    }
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
        <p className="text-sm text-stone-600">Students see active materials in this order. Changes apply to new designs and when a student re-picks a material.</p>
        <Button variant="primary" icon="plus" onClick={() => setOpen("new")} disabled={!list}>
          Add material
        </Button>
      </div>
      {message && <p className={`rounded-lg p-2 text-sm ${message.ok ? "bg-teal-50 text-teal-900" : "bg-red-50 text-red-800"}`}>{message.text}</p>}
      {open === "new" && <MaterialForm initial={blank()} isNew onSave={save} onCancel={() => setOpen(null)} />}
      {!list ? (
        <p className="text-sm text-stone-500">Loading…</p>
      ) : (
        <ol className="space-y-2">
          {list.map((m, i) => (
            <li key={m.dbId ?? m.id} className={`rounded-xl bg-white ring-1 ring-stone-200 ${m.active === false ? "opacity-60" : ""}`}>
              <div className="flex items-center gap-2 p-3">
                <div className="flex flex-col">
                  <Button size="sm" variant="ghost" label="Move up" disabled={i === 0} onClick={() => void move(i, -1)}>
                    ↑
                  </Button>
                  <Button size="sm" variant="ghost" label="Move down" disabled={i === list.length - 1} onClick={() => void move(i, 1)}>
                    ↓
                  </Button>
                </div>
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
          ))}
        </ol>
      )}
    </section>
  );
}
