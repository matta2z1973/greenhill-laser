"use client";

import { useEffect, useRef, useState } from "react";
import { useUi } from "@/lib/editor/uiStore";
import { useBed } from "@/lib/editor/bedStore";
import { useEditor } from "@/lib/editor/store";
import { useView } from "@/lib/editor/viewStore";
import { Button } from "../ui/Button";
import { NumberField } from "../ui/NumberField";

/** Common sheet sizes (mm) in the maker space, listed in inches as they're bought. */
const SIZES: { label: string; width: number; height: number }[] = [
  { label: '12 × 12 in', width: 304.8, height: 304.8 },
  { label: '12 × 24 in', width: 609.6, height: 304.8 },
  { label: '18 × 24 in', width: 609.6, height: 457.2 },
  { label: '24 × 48 in', width: 1219.2, height: 609.6 },
];

/** The material outline: where the sheet sits on the bed, and packing designs inside it. */
export function SheetPanel() {
  const sheet = useEditor((s) => s.scene.sheet);
  const selCount = useEditor((s) => s.selection.length);
  const inGroup = useEditor((s) => s.focus.length > 0);
  const bed = useBed((s) => s.bed);
  const { setSheet, arrangeInSheet } = useEditor.getState();
  const setTool = useView((s) => s.setTool);
  const [size, setSize] = useState({ width: 300, height: 300 });
  const [spacing, setSpacing] = useState(3);
  const [margin, setMargin] = useState(5);
  const [turn, setTurn] = useState(true);
  const ref = useRef<HTMLDetailsElement>(null);
  const reveal = useUi((s) => s.sheetReveal);

  // Asked from the bed (right-click menu, or just after drawing): open, scroll to it, focus Width.
  useEffect(() => {
    if (!reveal) return;
    if (ref.current) ref.current.open = true;
    const t = setTimeout(() => {
      ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      ref.current?.querySelector<HTMLInputElement>("[data-sheet-width] input")?.focus({ preventScroll: true });
    }, 50);
    return () => clearTimeout(t);
  }, [reveal]);

  const fitOnBed = (w: number, h: number, x = sheet?.x ?? 0, y = sheet?.y ?? 0) => {
    const width = Math.min(w, bed.width);
    const height = Math.min(h, bed.height);
    return { x: Math.max(0, Math.min(x, bed.width - width)), y: Math.max(0, Math.min(y, bed.height - height)), width, height };
  };

  return (
    <details
      ref={ref}
      className="group border-b border-stone-200"
      open
    >
      <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-xs font-semibold uppercase tracking-wide text-stone-500">
        Material outline
        <span className="text-[10px] font-normal normal-case text-stone-400 group-open:hidden">show</span>
      </summary>
      <div className="space-y-3 px-4 pb-4 text-sm">
        {!sheet ? (
          <>
            <p className="text-xs text-stone-500">Mark where your material sits on the bed. It isn&apos;t cut; designs can be arranged to fit inside it.</p>
            <div className="grid grid-cols-2 gap-2">
              <NumberField label="Width" unit="mm" value={size.width} min={5} max={bed.width} decimals={1} onCommit={(width) => setSize({ ...size, width })} />
              <NumberField label="Height" unit="mm" value={size.height} min={5} max={bed.height} decimals={1} onCommit={(height) => setSize({ ...size, height })} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" onClick={() => setSheet(fitOnBed(size.width, size.height, 0, 0))}>
                Add outline
              </Button>
              <Button size="sm" icon="sheet" onClick={() => setTool("sheet")} title="Drag from one corner of the material to the other">
                Draw on bed
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <NumberField label="X" unit="mm" commitOn="blur" value={sheet.x} min={0} max={bed.width} decimals={1} onCommit={(x) => setSheet(fitOnBed(sheet.width, sheet.height, x, sheet.y))} />
              <NumberField label="Y" unit="mm" commitOn="blur" value={sheet.y} min={0} max={bed.height} decimals={1} onCommit={(y) => setSheet(fitOnBed(sheet.width, sheet.height, sheet.x, y))} />
              <div data-sheet-width>
                <NumberField label="Width" unit="mm" commitOn="blur" value={sheet.width} min={5} max={bed.width} decimals={1} onCommit={(w) => setSheet(fitOnBed(w, sheet.height))} />
              </div>
              <NumberField label="Height" unit="mm" commitOn="blur" value={sheet.height} min={5} max={bed.height} decimals={1} onCommit={(h) => setSheet(fitOnBed(sheet.width, h))} />
            </div>
            <select
              aria-label="Common sheet sizes"
              value=""
              onChange={(e) => {
                const s = SIZES[Number(e.target.value)];
                if (s) setSheet(fitOnBed(s.width, s.height));
              }}
              className="w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm"
            >
              <option value="">Common sizes…</option>
              {SIZES.map((s, i) => (
                <option key={s.label} value={i}>
                  {s.label}
                </option>
              ))}
            </select>

            <div className="space-y-2 rounded-lg bg-stone-50 p-2">
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="Spacing" unit="mm" value={spacing} min={0} max={100} decimals={1} onCommit={setSpacing} />
                <NumberField label="From edge" unit="mm" value={margin} min={0} max={100} decimals={1} onCommit={setMargin} />
              </div>
              <label className="flex items-center gap-2 text-xs text-stone-600">
                <input type="checkbox" checked={turn} onChange={(e) => setTurn(e.target.checked)} className="accent-teal-700" />
                Turn designs 90° if they fit better
              </label>
              <Button variant="primary" icon="grid" className="w-full" onClick={() => arrangeInSheet({ spacing, margin, allowRotate: turn })}>
                {selCount && !inGroup ? `Arrange ${selCount} selected inside` : "Arrange all inside"}
              </Button>
              <p className="text-xs text-stone-500">Each design stays in one piece (shapes inside another shape are grouped with it first), so you can still move it afterwards.</p>
            </div>

            <div className="flex gap-2">
              <Button size="sm" icon="sheet" onClick={() => setTool("sheet")}>
                Redraw
              </Button>
              <Button size="sm" variant="danger" onClick={() => setSheet(null)}>
                Remove outline
              </Button>
            </div>
            <p className="text-xs text-stone-500">
              Tip: right-click the bed to edit or remove the outline. Undo (Ctrl+Z) brings a removed one back.
            </p>
          </>
        )}
      </div>
    </details>
  );
}
