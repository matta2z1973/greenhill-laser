"use client";

import { useEffect } from "react";
import { useBed } from "@/lib/editor/bedStore";
import { formatSize, unitChoices, unitLabel, useDxfUnits } from "@/lib/editor/dxfUnitsStore";
import { useEditor } from "@/lib/editor/store";
import { objectsBounds } from "@/lib/scene";
import { Button } from "../ui/Button";

/** After a DXF import: confirm or change its units, watching the bed update, then Accept. */
export function DxfUnitsBox() {
  const cur = useDxfUnits((s) => s.queue[0]);
  const setUnits = useDxfUnits((s) => s.setUnits);
  const done = useDxfUnits((s) => s.done);
  const obj = useEditor((s) => (cur ? s.scene.objects.find((o) => o.id === cur.objectId) : undefined));
  const bed = useBed((s) => s.bed);

  // Undone, deleted, or a different design opened: nothing left to set units for.
  useEffect(() => {
    if (cur && !obj) done();
  }, [cur, obj, done]);
  if (!cur || !obj) return null;

  const b = objectsBounds([obj]);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const label = unitLabel(cur.unitMm, cur.fileUnits);
  const tooBig = w > bed.width + 1e-6 || h > bed.height + 1e-6;

  return (
    <div role="dialog" aria-label="DXF units" className="absolute right-4 top-4 z-30 w-72 space-y-3 rounded-xl bg-white p-4 text-sm shadow-xl ring-1 ring-stone-200">
      <div>
        <p className="truncate text-xs text-stone-500" title={cur.fileName}>
          {cur.fileName}
        </p>
        <p className="font-medium">{cur.fileUnits ? "This DXF was imported with units:" : "No units were detected in this DXF. Please select below:"}</p>
      </div>
      <div role="radiogroup" aria-label="Units" className="inline-flex rounded-lg bg-stone-100 p-0.5">
        {unitChoices(cur.fileUnits).map((c) => (
          <button
            key={c.label}
            type="button"
            role="radio"
            aria-checked={c.unitMm === cur.unitMm}
            onClick={() => setUnits(c.unitMm)}
            className={`rounded-md px-4 py-1 font-semibold transition-colors ${c.unitMm === cur.unitMm ? "bg-teal-700 text-white shadow-sm" : "text-stone-700 hover:bg-stone-200"}`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <p className="text-stone-700">
        Size: about <b className="tabular-nums">{formatSize(w, h, cur.unitMm, label)}</b> (width × height)
      </p>
      {tooBig && (
        <p className="rounded-lg bg-red-50 p-2 text-xs text-red-800">
          That&apos;s bigger than the {formatSize(bed.width, bed.height, cur.unitMm, label)} bed. Check the units, or scale it down before cutting.
        </p>
      )}
      <div className="flex justify-end">
        <Button variant="primary" onClick={done}>
          Accept
        </Button>
      </div>
    </div>
  );
}
