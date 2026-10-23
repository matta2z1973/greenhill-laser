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
import { DEFAULT_MACHINE } from "@/lib/machine";
import { isOffBed } from "@/lib/scene";
import { canUngroup } from "@/lib/sceneTree";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { NumberField } from "../ui/NumberField";

const BED = { width: DEFAULT_MACHINE.bedWidth, height: DEFAULT_MACHINE.bedHeight };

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
  const scene = useEditor((s) => s.scene);
  const selection = useEditor((s) => s.selection);
  const focus = useEditor((s) => s.focus);
  // World-space copies of the selection (memoised: they are fresh objects each time).
  const objs = useMemo(() => selectedObjects({ scene, selection, focus }), [scene, selection, focus]);
  const total = scene.objects.length;
  const { updateMatrices, duplicateSelected, deleteSelected, selectAll, groupSelected, ungroupSelected } = useEditor.getState();
  const [lockAspect, setLockAspect] = useState(true);

  if (!objs.length) {
    return (
      <div className="p-4 text-sm text-stone-500">
        <h2 className="text-xs font-semibold uppercase tracking-wide">Arrange</h2>
        <p className="mt-2">Click a design on the bed to move, rotate or resize it. Shift-click or drag a box to select several.</p>
        {total > 0 && (
          <Button size="sm" className="mt-3" onClick={selectAll}>
            Select all
          </Button>
        )}
        <ul className="mt-4 space-y-1 text-xs">
          <li><b>Arrow keys</b> nudge 1 mm (Shift: 10 mm)</li>
          <li><b>Shift</b> while rotating snaps to 15°</li>
          <li><b>Double-click</b> a group to pick things inside it</li>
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
