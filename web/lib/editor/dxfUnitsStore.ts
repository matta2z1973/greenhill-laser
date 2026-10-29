/**
 * The DXF units box: after a DXF lands on the bed the student confirms (or changes) the units
 * it was drawn in. Changing them re-reads the file at the new scale and swaps the design in
 * place (same id, same centre), so the bed shows the result live. One box per DXF, in turn.
 */
import { create } from "zustand";
import { isEmptyBounds, type Pt } from "../geometry";
import { parseDxf, INSUNITS_MM, INSUNITS_NAME } from "../import/dxf";
import { designToObjects, placeOnBed } from "../import/place";
import { objectsBounds } from "../scene";
import { currentBed } from "./bedStore";
import { useEditor } from "./store";

export interface PendingDxf {
  /** The top-level object the import produced. */
  objectId: string;
  fileName: string;
  text: string;
  /** The file's $INSUNITS code; 0 = it didn't say. */
  fileUnits: number;
  /** mm per drawing unit in use now. */
  unitMm: number;
}

export interface UnitChoice {
  unitMm: number;
  label: string;
}

/** mm and inches always; the file's own unit too when it's something else (cm, ft, …). */
export function unitChoices(fileUnits: number): UnitChoice[] {
  const list: UnitChoice[] = [{ unitMm: 1, label: "mm" }, { unitMm: 25.4, label: "in" }];
  const own = INSUNITS_MM[fileUnits];
  if (fileUnits && own !== 1 && own !== 25.4) list.push({ unitMm: own, label: INSUNITS_NAME[fileUnits] ?? "file units" });
  return list;
}

export const unitLabel = (unitMm: number, fileUnits: number) =>
  unitChoices(fileUnits).find((c) => c.unitMm === unitMm)?.label ?? "mm";

/** "101.6 × 50.8 mm" / "4.00 × 2.00 in" for a size in mm, shown in the chosen unit. */
export function formatSize(wMm: number, hMm: number, unitMm: number, label: string): string {
  const digits = unitMm >= 25 ? 2 : 1;
  const f = (v: number) => (v / unitMm).toFixed(digits);
  return `${f(wMm)} × ${f(hMm)} ${label}`;
}

interface DxfUnitsState {
  queue: PendingDxf[];
  push(p: PendingDxf): void;
  setUnits(unitMm: number): void;
  /** Close the current box (Accept, or its design went away). */
  done(): void;
}

export const useDxfUnits = create<DxfUnitsState>()((set, get) => ({
  queue: [],
  push: (p) => set({ queue: [...get().queue, p] }),
  done: () => set({ queue: get().queue.slice(1) }),

  setUnits(unitMm) {
    const cur = get().queue[0];
    if (!cur || cur.unitMm === unitMm) return;
    const { scene, commit } = useEditor.getState();
    const old = scene.objects.find((o) => o.id === cur.objectId);
    if (!old) return get().done();
    const ob = objectsBounds([old]);
    const centre: Pt = isEmptyBounds(ob) ? [0, 0] : [(ob.minX + ob.maxX) / 2, (ob.minY + ob.maxY) / 2];
    const [top] = designToObjects(parseDxf(cur.text, { unitMm }), old.name);
    const b = objectsBounds([top]);
    const at: Pt = [centre[0] - (b.maxX - b.minX) / 2, centre[1] - (b.maxY - b.minY) / 2];
    const [placed] = placeOnBed([{ ...top, id: old.id, name: old.name }], at, currentBed(), cur.fileName).objects;
    // Toggling back and forth is one undo step.
    commit((s) => ({ ...s, objects: s.objects.map((o) => (o.id === old.id ? placed : o)) }), `dxf-units:${old.id}`);
    set({ queue: [{ ...cur, unitMm }, ...get().queue.slice(1)] });
  },
}));
