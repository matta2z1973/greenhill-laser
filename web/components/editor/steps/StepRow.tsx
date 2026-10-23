"use client";

import { useEditor } from "@/lib/editor/store";
import { DEFAULT_MACHINE } from "@/lib/machine";
import { OPERATION_LABEL, rowLabel } from "@/lib/operations";
import type { OperationRow, OperationType, SceneObject } from "@/lib/scene";
import { PASS_COLORS } from "../canvas/draw";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { NumberField } from "../../ui/NumberField";

const VECTOR_OPS: OperationType[] = ["cut", "score", "engrave", "ignore"];
const IMAGE_OPS: OperationType[] = ["engrave", "ignore"];

const HELP: Record<OperationType, string> = {
  cut: "Cuts all the way through along the lines.",
  score: "Marks a light line on the surface.",
  engrave: "Fills in the shape by scanning back and forth.",
  ignore: "The laser skips this color.",
};

interface Props {
  row: OperationRow;
  objects: SceneObject[];
  number: number | null;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove(delta: -1 | 1): void;
  onGrip(down: boolean): void;
}

export function StepRow({ row, objects, number, canMoveUp, canMoveDown, onMove, onGrip }: Props) {
  const setRow = useEditor((s) => s.setRow);
  const setRowOperation = useEditor((s) => s.setRowOperation);
  const ops = row.source.kind === "image" ? IMAGE_OPS : VECTOR_OPS;
  const image = row.source.kind === "image" ? objects.find((o) => o.id === (row.source as { objectId: string }).objectId) : undefined;
  const ignored = row.operation === "ignore";

  return (
    <div className={`rounded-xl border bg-white p-3 shadow-sm ${ignored ? "border-dashed border-stone-300 opacity-80" : "border-stone-200"}`}>
      <div className="flex items-center gap-2">
        <span className="cursor-grab text-stone-400" title="Drag to reorder" onPointerDown={() => onGrip(true)} onPointerUp={() => onGrip(false)}>
          <Icon name="grip" className="h-4 w-4" />
        </span>
        {number !== null ? (
          <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: PASS_COLORS[(number - 1) % PASS_COLORS.length] }}>
            {number}
          </span>
        ) : (
          <span className="h-5 w-5 shrink-0" />
        )}
        {row.source.kind === "color" ? (
          <span className="h-5 w-5 shrink-0 rounded-md border border-stone-300" style={{ background: row.source.color }} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- data: URL thumbnail
          image?.kind === "image" && <img src={image.src} alt="" className="h-5 w-5 shrink-0 rounded-md border border-stone-300 object-cover" />
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={rowLabel(row, objects)}>
          {rowLabel(row, objects)}
        </span>
        <Button variant="ghost" size="sm" label="Move step up" onClick={() => onMove(-1)} disabled={!canMoveUp}>
          ↑
        </Button>
        <Button variant="ghost" size="sm" label="Move step down" onClick={() => onMove(1)} disabled={!canMoveDown}>
          ↓
        </Button>
      </div>

      <div role="radiogroup" aria-label="Operation" className="mt-2 grid gap-1 rounded-lg bg-stone-100 p-0.5" style={{ gridTemplateColumns: `repeat(${ops.length}, 1fr)` }}>
        {ops.map((op) => (
          <button
            key={op}
            type="button"
            role="radio"
            aria-checked={row.operation === op}
            title={HELP[op]}
            onClick={() => setRowOperation(row.id, op)}
            className={`rounded-md px-1 py-1 text-xs font-semibold transition-colors ${row.operation === op ? "bg-white text-teal-800 shadow-sm" : "text-stone-600 hover:text-stone-900"}`}
          >
            {OPERATION_LABEL[op]}
          </button>
        ))}
      </div>

      {!ignored && (
        <div className="mt-2 grid grid-cols-3 gap-2">
          <NumberField label="Speed" unit="mm/min" value={row.speed} min={1} max={DEFAULT_MACHINE.maxFeedRate} step={50} decimals={0} onCommit={(v) => setRow(row.id, { speed: v }, "speed")} className="col-span-2" />
          <NumberField label="Power" unit="%" value={row.power} min={0} max={100} step={1} decimals={1} onCommit={(v) => setRow(row.id, { power: v }, "power")} />
          <NumberField label="Passes" value={row.passes} min={1} max={20} integer decimals={0} onCommit={(v) => setRow(row.id, { passes: v }, "passes")} />
          {row.operation === "engrave" && (
            <NumberField label="Line gap" unit="mm" value={row.pxsize} min={0.05} max={2} step={0.05} decimals={3} onCommit={(v) => setRow(row.id, { pxsize: v }, "pxsize")} className="col-span-2" />
          )}
        </div>
      )}
    </div>
  );
}
