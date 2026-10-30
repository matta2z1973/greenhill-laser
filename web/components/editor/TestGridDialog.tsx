"use client";

import { useState } from "react";
import { DEFAULT_TEST_GRID, steps, type TestGridSpec, type TestOperation } from "@/lib/testGrid";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { NumberField } from "../ui/NumberField";
import { addTestGrid } from "./actions";

const OPS: { op: TestOperation; label: string; hint: string }[] = [
  { op: "cut", label: "Cut", hint: "Find the fastest speed that still cuts through." },
  { op: "score", label: "Score", hint: "Find a line that's clear but not too deep." },
  { op: "engrave", label: "Raster", hint: "Find the shade you like for filled areas." },
];

/** Settings for the material test card; Add puts it on the bed with every step filled in. */
export function TestGridDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const [spec, setSpec] = useState<TestGridSpec>(DEFAULT_TEST_GRID);
  const set = (patch: Partial<TestGridSpec>) => setSpec({ ...spec, ...patch });
  const speeds = steps(spec.speeds[0], spec.speeds[1], spec.cols, 10);
  const powers = steps(spec.powers[0], spec.powers[1], spec.rows, 1);
  const hint = OPS.find((o) => o.op === spec.operation)!.hint;
  return (
    <Dialog
      open={open}
      title="Material test grid"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onClose();
              void addTestGrid(spec);
            }}
          >
            Add test grid
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-stone-600">
          A grid of small squares, each with its own speed and power. Run it on a scrap of the new material, then use the square that came out best. {hint}
        </p>
        <div role="radiogroup" aria-label="What to test" className="inline-flex rounded-lg bg-stone-100 p-0.5">
          {OPS.map((o) => (
            <button
              key={o.op}
              type="button"
              role="radio"
              aria-checked={spec.operation === o.op}
              onClick={() => set({ operation: o.op })}
              className={`rounded-md px-4 py-1 font-semibold ${spec.operation === o.op ? "bg-teal-700 text-white shadow-sm" : "text-stone-700 hover:bg-stone-200"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2">
          <NumberField label="Speed from" unit="mm/min" value={spec.speeds[0]} min={10} max={20000} decimals={0} onCommit={(v) => set({ speeds: [v, spec.speeds[1]] })} />
          <NumberField label="to" unit="mm/min" value={spec.speeds[1]} min={10} max={20000} decimals={0} onCommit={(v) => set({ speeds: [spec.speeds[0], v] })} />
          <NumberField label="Columns" value={spec.cols} min={1} max={10} integer decimals={0} onCommit={(cols) => set({ cols })} />
          <NumberField label="Power from" unit="%" value={spec.powers[0]} min={1} max={100} decimals={0} onCommit={(v) => set({ powers: [v, spec.powers[1]] })} />
          <NumberField label="to" unit="%" value={spec.powers[1]} min={1} max={100} decimals={0} onCommit={(v) => set({ powers: [spec.powers[0], v] })} />
          <NumberField label="Rows" value={spec.rows} min={1} max={10} integer decimals={0} onCommit={(rows) => set({ rows })} />
          <NumberField label="Square" unit="mm" value={spec.cell} min={3} max={50} decimals={1} onCommit={(cell) => set({ cell })} />
          <NumberField label="Gap" unit="mm" value={spec.gap} min={1} max={30} decimals={1} onCommit={(gap) => set({ gap })} />
          <NumberField label="Passes" value={spec.passes} min={1} max={10} integer decimals={0} onCommit={(passes) => set({ passes })} />
        </div>
        <p className="text-xs text-stone-500">
          Speeds: {speeds.join(", ")} mm/min · Powers: {powers.join(", ")} % · {spec.cols * spec.rows} squares, each its own step.
        </p>
      </div>
    </Dialog>
  );
}
