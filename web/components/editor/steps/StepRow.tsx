"use client";

import type { HTMLAttributes } from "react";
import { useEditor } from "@/lib/editor/store";
import { useUi } from "@/lib/editor/uiStore";
import { DEFAULT_MACHINE } from "@/lib/machine";
import { OPERATION_LABEL, rowLabel, stepSummary } from "@/lib/operations";
import { findById, type OperationRow, type OperationType, type SceneObject } from "@/lib/scene";
import { PASS_COLORS } from "../canvas/draw";
import { Icon } from "../../ui/Icon";
import { NumberField } from "../../ui/NumberField";
import { RasterOptions } from "./RasterOptions";

const VECTOR_OPS: OperationType[] = ["cut", "score", "engrave", "ignore"];
const IMAGE_OPS: OperationType[] = ["engrave", "ignore"];

const HELP: Record<OperationType, string> = {
  cut: "Cuts all the way through along the lines.",
  score: "Marks a light line on the surface.",
  engrave: "Fills the shape or photo by scanning back and forth.",
  ignore: "The laser skips this color.",
};

interface Props {
  row: OperationRow;
  objects: SceneObject[];
  number: number | null;
  dragging: boolean;
  /** Pointer handlers that make the header the drag handle. */
  handleProps: Pick<HTMLAttributes<HTMLElement>, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel">;
}

export function StepRow({ row, objects, number, dragging, handleProps }: Props) {
  const setRow = useEditor((s) => s.setRow);
  const setRowOperation = useEditor((s) => s.setRowOperation);
  const collapsed = useUi((s) => !!s.collapsed[row.id]);
  const setCollapsed = useUi((s) => s.setCollapsed);
  const ops = row.source.kind === "image" ? IMAGE_OPS : VECTOR_OPS;
  const image = row.source.kind === "image" ? findById(objects, row.source.objectId) : undefined;
  const ignored = row.operation === "ignore";
  const label = rowLabel(row, objects);
  // setRow's patch type in the store predates the cut/fill fields; it merges any patch as-is.
  const patchRow = (patch: Partial<OperationRow>, field: string) => setRow(row.id, patch as Parameters<typeof setRow>[1], field);
  const hatching = row.source.kind === "color" && (row.fillStyle === "lines" || row.fillStyle === "crosshatch");

  return (
    <div className={`rounded-xl border bg-white shadow-sm ${ignored ? "border-dashed border-stone-300" : "border-stone-200"} ${dragging ? "ring-2 ring-teal-600" : ""}`}>
      {/* Header = drag handle (touch-action: none so touch drags don't scroll the page). */}
      <div
        {...handleProps}
        className={`flex touch-none select-none items-center gap-2 p-3 ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        title="Drag to change the order"
      >
        <Icon name="grip" className="h-4 w-4 shrink-0 text-stone-400" />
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
          image?.kind === "image" && <img src={image.src} alt="" className="h-5 w-5 shrink-0 rounded-md border border-stone-300 object-cover" draggable={false} />
        )}
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-sm font-medium ${ignored ? "text-stone-500" : ""}`} title={label}>
            {label}
          </span>
          {collapsed && <span className="block truncate text-xs text-stone-500">{stepSummary(row)}</span>}
        </span>
        <button
          type="button"
          onClick={() => setCollapsed(row.id, !collapsed)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? `Show settings for ${label}` : `Hide settings for ${label}`}
          className="rounded-md p-1 text-stone-500 hover:bg-stone-100"
        >
          <Icon name={collapsed ? "chevronRight" : "chevronDown"} className="h-4 w-4" />
        </button>
      </div>

      {!collapsed && (
        <div className="px-3 pb-3">
          <div role="radiogroup" aria-label="Operation" className="grid gap-1 rounded-lg bg-stone-100 p-0.5" style={{ gridTemplateColumns: `repeat(${ops.length}, 1fr)` }}>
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
              {row.operation === "engrave" && !hatching && (
                <NumberField label="Line gap" unit="mm" value={row.pxsize} min={0.05} max={2} step={0.05} decimals={3} onCommit={(v) => setRow(row.id, { pxsize: v }, "pxsize")} className="col-span-2" />
              )}
            </div>
          )}
          {row.operation === "cut" && <CutOptions row={row} patchRow={patchRow} />}
          {row.operation === "engrave" && <RasterOptions row={row} objects={objects} />}
        </div>
      )}
    </div>
  );
}

const DEFAULT_TAB_WIDTH = 0.5;

/** Cut-only settings: kerf compensation and holding tabs. */
function CutOptions({ row, patchRow }: { row: OperationRow; patchRow(patch: Partial<OperationRow>, field: string): void }) {
  const count = row.tabs?.count ?? 0;
  const width = row.tabs?.width ?? DEFAULT_TAB_WIDTH;
  const setTabs = (c: number, w: number) => patchRow({ tabs: c > 0 ? { count: c, width: w } : undefined }, "tabs");
  return (
    <div className="mt-3 border-t border-stone-100 pt-2">
      <div className="grid grid-cols-3 gap-2">
        <NumberField label="Kerf" unit="mm" value={row.kerf ?? 0} min={0} max={1} step={0.05} decimals={3} onCommit={(v) => patchRow({ kerf: v > 0 ? v : undefined }, "kerf")} />
        <NumberField label="Tabs" value={count} min={0} max={20} integer decimals={0} onCommit={(v) => setTabs(v, width)} />
        <NumberField label="Tab width" unit="mm" value={width} min={0.1} max={5} step={0.1} decimals={2} disabled={count === 0} onCommit={(v) => setTabs(count, v)} />
      </div>
      <p className="mt-1 text-[11px] text-stone-500">Kerf: beam width; parts come out the size you drew. Typical 0.1–0.2 mm.</p>
      <p className="text-[11px] text-stone-500">Tabs: small uncut bridges that hold parts in the sheet. 0 = off.</p>
    </div>
  );
}
