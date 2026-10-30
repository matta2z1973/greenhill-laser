"use client";

import { useMemo, useState } from "react";
import {
  alignOnBed,
  flip,
  moveTo,
  resize,
  rotateBy,
  selectionInfo,
  setRotation,
  type AlignMode,
} from "@/lib/editor/transformOps";
import { selectedObjects, useEditor } from "@/lib/editor/store";
import { colorName } from "@/lib/import/color";
import { useBed } from "@/lib/editor/bedStore";
import { colorsIn, OPERATION_LABEL } from "@/lib/operations";
import { isOffBed, type OperationRow } from "@/lib/scene";
import { canUngroup } from "@/lib/sceneTree";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { NumberField } from "../ui/NumberField";


const ALIGN: { mode: AlignMode; icon: IconName; label: string }[] = [
  { mode: "left", icon: "alignLeft", label: "Align to left edge of bed" },
  { mode: "hcenter", icon: "alignCenterH", label: "Center horizontally on bed" },
  { mode: "right", icon: "alignRight", label: "Align to right edge of bed" },
  { mode: "top", icon: "alignTop", label: "Align to top edge of bed" },
  { mode: "vcenter", icon: "alignCenterV", label: "Center vertically on bed" },
  { mode: "bottom", icon: "alignBottom", label: "Align to bottom edge of bed" },
];

/** Numeric position/size/rotation for the selection, plus align, flip, duplicate, delete. */
export function ArrangePanel() {
  const bed = useBed((s) => s.bed);
  const BED = { width: bed.width, height: bed.height };
  const scene = useEditor((s) => s.scene);
  const selection = useEditor((s) => s.selection);
  const focus = useEditor((s) => s.focus);
  // World-space copies of the selection (memoised: they are fresh objects each time).
  const objs = useMemo(() => selectedObjects({ scene, selection, focus }), [scene, selection, focus]);
  const total = scene.objects.length;
  const { updateMatrices, copyInGrid, duplicateSelected, deleteSelected, selectAll, groupSelected, ungroupSelected, restackSelected, moveSelectionToStep } = useEditor.getState();
  const [lockAspect, setLockAspect] = useState(true);

  if (!objs.length) {
    return (
      <div className="p-4 text-sm text-stone-500">
        <h2 className="text-xs font-semibold uppercase tracking-wide">Arrange</h2>
        <p className="mt-2">Click a design on the bed to move, rotate or resize it. Shift- or Ctrl-click, or drag a box, to select several.</p>
        {total > 0 && (
          <Button size="sm" className="mt-3" onClick={selectAll}>
            Select all
          </Button>
        )}
        <ul className="mt-4 space-y-1 text-xs">
          <li><b>Arrow keys</b> nudge 1 mm (Shift: 10 mm)</li>
          <li><b>Shift</b> while rotating snaps to 15°</li>
          <li><b>Double-click</b> a group to pick things inside it</li>
          <li><b>Right-click</b> for group, ungroup, bring to front, send to back</li>
          <li><b>Scroll</b> to zoom, <b>Space + drag</b> to pan</li>
        </ul>
      </div>
    );
  }

  const info = selectionInfo(objs);
  const single = objs.length === 1;
  const offBed = objs.some((o) => isOffBed(o, BED.width, BED.height));
  const key = `arrange:${objs.map((o) => o.id).join(",")}`;

  const setW = (w: number) => updateMatrices(resize(objs, w, lockAspect ? (info.height * w) / info.width : info.height), key);
  const setH = (h: number) => updateMatrices(resize(objs, lockAspect ? (info.width * h) / info.height : info.width, h), key);

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Arrange</h2>
        <p className="mt-1 truncate text-sm font-medium">{single ? objs[0].name : `${objs.length} items selected`}</p>
      </div>

      {offBed && (
        <p className="flex gap-2 rounded-lg bg-red-50 p-2 text-xs text-red-800">
          <Icon name="alert" className="h-4 w-4 shrink-0" />
          Part of this is off the bed. Move or shrink it to fit before cutting.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2">
        <NumberField label="X" unit="mm" commitOn="blur" value={info.x} decimals={2} onCommit={(x) => updateMatrices(moveTo(objs, x, info.y))} />
        <NumberField label="Y" unit="mm" commitOn="blur" value={info.y} decimals={2} onCommit={(y) => updateMatrices(moveTo(objs, info.x, y))} />
        <NumberField label="Width" unit="mm" commitOn="blur" value={info.width} min={0.01} decimals={2} onCommit={setW} />
        <NumberField label="Height" unit="mm" commitOn="blur" value={info.height} min={0.01} decimals={2} onCommit={setH} />
      </div>
      <label className="-mt-2 flex items-center gap-2 text-xs text-stone-600">
        <input type="checkbox" checked={lockAspect} onChange={(e) => setLockAspect(e.target.checked)} className="accent-teal-700" />
        <Icon name={lockAspect ? "lock" : "unlock"} className="h-3.5 w-3.5" />
        Keep proportions
      </label>

      <div className="flex items-end gap-2">
        {single && (
          <NumberField label="Rotation" unit="°" commitOn="blur" value={info.angle} min={-360} max={360} decimals={2} onCommit={(a) => updateMatrices(setRotation(objs[0], a))} className="flex-1" />
        )}
        <Button icon="rotateCcw" label="Rotate 90° left" onClick={() => updateMatrices(rotateBy(objs, -90))} />
        <Button icon="rotateCw" label="Rotate 90° right" onClick={() => updateMatrices(rotateBy(objs, 90))} />
        <Button icon="flipH" label="Flip horizontally" onClick={() => updateMatrices(flip(objs, "x"))} />
        <Button icon="flipV" label="Flip vertically" onClick={() => updateMatrices(flip(objs, "y"))} />
      </div>

      <div>
        <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-stone-500">Position on bed</h3>
        <div className="flex flex-wrap gap-1">
          {ALIGN.map((a) => (
            <Button key={a.mode} icon={a.icon} label={a.label} onClick={() => updateMatrices(alignOnBed(objs, a.mode, BED))} />
          ))}
          <Button icon="center" onClick={() => updateMatrices(alignOnBed(objs, "center", BED))}>
            Center
          </Button>
        </div>
      </div>

      <StepPicker colors={colorsIn(objs)} rows={scene.operations} onMove={moveSelectionToStep} />

      <div>
        <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-stone-500">Stacking order</h3>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" onClick={() => restackSelected("front")} title="Bring to front (Ctrl+Shift+])">
            To front
          </Button>
          <Button size="sm" onClick={() => restackSelected("forward")} title="Bring forward (Ctrl+])">
            Forward
          </Button>
          <Button size="sm" onClick={() => restackSelected("backward")} title="Send backward (Ctrl+[)">
            Backward
          </Button>
          <Button size="sm" onClick={() => restackSelected("back")} title="Send to back (Ctrl+Shift+[)">
            To back
          </Button>
        </div>
      </div>

      <GridCopies onCopy={copyInGrid} />

      <div className="flex flex-wrap gap-2 border-t border-stone-200 pt-4">
        {objs.length > 1 && (
          <Button icon="group" onClick={groupSelected} title="Group (Ctrl+G)">
            Group
          </Button>
        )}
        {objs.some((o) => canUngroup(o)) && (
          <Button icon="ungroup" onClick={ungroupSelected} title="Ungroup (Ctrl+Shift+G)">
            Ungroup
          </Button>
        )}
        <Button icon="copy" onClick={duplicateSelected} title="Duplicate (Ctrl+D)">
          Duplicate
        </Button>
        <Button variant="danger" icon="trash" onClick={deleteSelected} title="Delete (Del)">
          Delete
        </Button>
      </div>
    </div>
  );
}

/** Copies of the selection in rows and columns (the selection is the top-left one). */
function GridCopies({ onCopy }: { onCopy: (cols: number, rows: number, gapX: number, gapY: number) => void }) {
  const [cols, setCols] = useState(3);
  const [rows, setRows] = useState(2);
  const [gap, setGap] = useState(5);
  return (
    <details>
      <summary className="cursor-pointer text-[11px] font-medium uppercase tracking-wide text-stone-500">Copy in a grid</summary>
      <div className="mt-2 grid grid-cols-3 gap-2">
        <NumberField label="Across" value={cols} min={1} max={100} integer decimals={0} onCommit={setCols} />
        <NumberField label="Down" value={rows} min={1} max={100} integer decimals={0} onCommit={setRows} />
        <NumberField label="Gap" unit="mm" value={gap} min={0} max={500} decimals={1} onCommit={setGap} />
      </div>
      <Button size="sm" icon="grid" className="mt-2" disabled={cols * rows < 2} onClick={() => onCopy(cols, rows, gap, gap)}>
        Make {Math.max(0, cols * rows - 1)} {cols * rows - 1 === 1 ? "copy" : "copies"}
      </Button>
    </details>
  );
}

/**
 * Which step the selected lines run in. Steps follow colours, so moving shapes to another step
 * recolours them; "New step" gives them a colour of their own.
 */
function StepPicker({ colors, rows, onMove }: { colors: string[]; rows: OperationRow[]; onMove: (color: string | null) => void }) {
  if (!colors.length) return null;
  let n = 0;
  const steps = rows.map((r) => ({ row: r, number: r.operation === "ignore" ? null : ++n })).filter((s) => s.row.source.kind === "color");
  const current = colors.length === 1 ? colors[0] : "";
  const label = (r: OperationRow, num: number | null) => {
    const color = r.source.kind === "color" ? colorName(r.source.color) : "";
    return `${num ? `Step ${num}` : "Skipped"}: ${color} · ${OPERATION_LABEL[r.operation]}`;
  };
  return (
    <div>
      <label htmlFor="step-picker" className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-stone-500">
        Laser step
      </label>
      <div className="flex items-center gap-2">
        {current && <span className="h-5 w-5 shrink-0 rounded-md border border-stone-300" style={{ background: current }} aria-hidden />}
        <select
          id="step-picker"
          value={current}
          onChange={(e) => onMove(e.target.value === "new" ? null : e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm"
        >
          {!current && <option value="">Several steps ({colors.length} colors)</option>}
          {steps.map(({ row, number }) => (
            <option key={row.id} value={row.source.kind === "color" ? row.source.color : ""}>
              {label(row, number)}
            </option>
          ))}
          <option value="new">+ New step (new color)</option>
        </select>
      </div>
      <p className="mt-1 text-xs text-stone-500">Pick a step to run the selected lines with different settings. Ungroup first to pick single lines.</p>
    </div>
  );
}
