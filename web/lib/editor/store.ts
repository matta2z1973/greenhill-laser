/**
 * Editor state. The scene here is the single source of truth; the Fabric canvas only mirrors
 * it. Every scene change goes through `commit`, which records undo history and keeps the
 * Operations rows in sync with the colours/images in the design.
 *
 * Groups: `focus` is the path of group ids the student has double-clicked into (empty = top
 * level). Selection, transforms, duplicate/delete and group/ungroup act on that level, and
 * all matrices handed to/from the UI are world (bed) matrices.
 */
import { create } from "zustand";
import { IDENTITY, multiply, translate, type Mat } from "../geometry";
import { BUILTIN_MATERIALS, DEFAULT_MATERIAL_ID, getMaterial, type Material } from "../materials";
import { colorName } from "../import/color";
import { connectedIds, sameColorIds } from "../selectRelated";
import { applyMaterial, colorsIn, moveRow, recolor, sortByRank, syncOperations, unusedColor, withOperation } from "../operations";
import { emptyScene, newId, objectsBounds, type OperationRow, type OperationType, type Scene, type SceneObject, type Sheet } from "../scene";
import { arrangeInSheet } from "../arrange/pack";
import { combineObjects, offsetObjects, type BooleanOp, type JoinStyle } from "../geometry/clip";
import { canUngroup, cloneWithNewIds, groupObjects, levelOf, replaceLevel, restack, toLocal, ungroupObjects, worldView, type Restack } from "../sceneTree";

const HISTORY_LIMIT = 100;
/** Edits with the same key within this window merge into one undo step (e.g. typing "1200"). */
const COALESCE_MS = 1200;

export type ToastKind = "info" | "warn" | "error" | "success";
export interface Toast {
  id: string;
  kind: ToastKind;
  text: string;
  /** Optional call to action, e.g. a link to the queue page. */
  link?: { href: string; label: string };
}

interface EditorState {
  scene: Scene;
  past: Scene[];
  future: Scene[];
  lastEdit: { key: string; at: number } | null;
  /** Ids of objects selected at the current level. */
  selection: string[];
  /** Group path being edited (double-click to enter, Esc to leave). */
  focus: string[];
  preview: boolean;
  materials: Material[];
  toasts: Toast[];

  commit(fn: (s: Scene) => Scene, coalesceKey?: string): void;
  undo(): void;
  redo(): void;
  setSelection(ids: string[]): void;
  selectAll(): void;
  /** Add everything touching the selection (and touching those, and so on). */
  selectConnected(): void;
  /** Add everything drawn in a color of the selection: the same laser step. */
  selectSamePath(): void;
  addObjects(objs: SceneObject[]): void;
  /** World (bed) matrices for objects at the current level. */
  updateMatrices(update: Record<string, Mat>, coalesceKey?: string): void;
  deleteSelected(): void;
  duplicateSelected(): void;
  groupSelected(): void;
  ungroupSelected(): void;
  /** Bring to front / forward, send backward / to back, within the current level. */
  restackSelected(where: Restack): void;
  /** Swap one object at the current level for an edited version (node editing). Empty shapes delete it. */
  replaceObject(id: string, obj: SceneObject, coalesceKey?: string): void;
  /** Material outline: set, change or remove (null). */
  setSheet(sheet: Sheet | null, coalesceKey?: string): void;
  /** Pack the selection (or everything) inside the material outline. */
  arrangeInSheet(opts: { spacing: number; margin: number; allowRotate: boolean }): void;
  /** Copies of the selection in a grid: the original is the top-left cell. */
  copyInGrid(cols: number, rows: number, gapX: number, gapY: number): void;
  enterGroup(id: string): void;
  exitGroup(): void;
  setRow(
    id: string,
    patch: Partial<Pick<OperationRow, "speed" | "power" | "passes" | "pxsize" | "direction" | "bidirectional" | "photo" | "kerf" | "tabs" | "fillStyle" | "hatchSpacing" | "hatchAngle">>,
    field: string,
  ): void;
  /** Combine the selected shapes into one (they're replaced by the result). */
  combineSelected(op: BooleanOp): void;
  /** Add an outline `delta` mm outside (or inside, if negative) the selection. */
  offsetSelected(delta: number, join: JoinStyle): void;
  setRowOperation(id: string, op: OperationType): void;
  reorderRows(from: number, to: number): void;
  /** Recolour the selected shapes so they run in another step; null = a new step of their own. */
  moveSelectionToStep(color: string | null): void;
  setMaterial(id: string): void;
  setMaterials(list: Material[]): void;
  setName(name: string): void;
  loadScene(scene: Scene): void;
  newDesign(): void;
  setPreview(on: boolean): void;
  toast(kind: ToastKind, text: string, link?: Toast["link"]): void;
  dismissToast(id: string): void;
}

const materialOf = (s: { scene: Scene; materials: Material[] }) => getMaterial(s.scene.materialId, s.materials.length ? s.materials : undefined);

/** The longest prefix of `focus` that still exists in `objects` (after undo, delete, …). */
function validFocus(objects: SceneObject[], focus: string[]): string[] {
  for (let n = focus.length; n > 0; n--) if (levelOf(objects, focus.slice(0, n))) return focus.slice(0, n);
  return [];
}

/** The level being edited, with its parent's world matrix. */
/** Imported files arrive as one piece; the select-related actions work on separate pieces. */
const onePieceHint = (s: Pick<EditorState, "scene" | "selection" | "focus">) =>
  currentLevel(s).children.some((o) => s.selection.includes(o.id) && canUngroup(o))
    ? " It's one piece made of several shapes (an imported file usually is): Ungroup it (Ctrl+Shift+G) to select its parts separately."
    : "";

export function currentLevel(s: Pick<EditorState, "scene" | "focus">) {
  return levelOf(s.scene.objects, s.focus) ?? { children: s.scene.objects, parentWorld: IDENTITY };
}

/** Selected objects as world-space copies (matrix = bed matrix), in stacking order. */
export const selectedObjects = (s: Pick<EditorState, "scene" | "selection" | "focus">) => {
  const sel = new Set(s.selection);
  const { children, parentWorld } = currentLevel(s);
  return worldView(children.filter((o) => sel.has(o.id)), parentWorld);
};

export const useEditor = create<EditorState>()((set, get) => {
  /** Keep focus/selection consistent with a (possibly) new scene. */
  const settle = (scene: Scene, selection = get().selection, focus = get().focus) => {
    const f = validFocus(scene.objects, focus);
    const level = levelOf(scene.objects, f)!.children;
    const alive = new Set(level.map((o) => o.id));
    return { focus: f, selection: f.length === focus.length ? selection.filter((id) => alive.has(id)) : [] };
  };

  /** Commit a change to the current level's children. */
  const editLevel = (fn: (children: SceneObject[], parentWorld: Mat) => SceneObject[], coalesceKey?: string) => {
    const { focus } = get();
    const { parentWorld } = currentLevel(get());
    get().commit((s) => ({ ...s, objects: replaceLevel(s.objects, focus, (ch) => fn(ch, parentWorld)) }), coalesceKey);
  };

  return {
    scene: emptyScene(DEFAULT_MATERIAL_ID),
    past: [],
    future: [],
    lastEdit: null,
    selection: [],
    focus: [],
    preview: false,
    // Built-ins until the database list arrives, so the picker is never empty.
    materials: BUILTIN_MATERIALS,
    toasts: [],

    commit(fn, coalesceKey) {
      const state = get();
      let next = fn(state.scene);
      if (next === state.scene) return;
      if (next.objects !== state.scene.objects) {
        next = { ...next, operations: syncOperations(next.operations, next.objects, materialOf({ ...state, scene: next }), next.manualOrder) };
      }
      const now = Date.now();
      const merge = !!coalesceKey && state.lastEdit?.key === coalesceKey && now - state.lastEdit.at < COALESCE_MS;
      set({
        scene: next,
        past: merge ? state.past : [...state.past, state.scene].slice(-HISTORY_LIMIT),
        future: [],
        lastEdit: coalesceKey ? { key: coalesceKey, at: now } : null,
        ...settle(next),
      });
    },

    undo() {
      const { past, scene, future } = get();
      if (!past.length) return;
      const prev = past[past.length - 1];
      set({ scene: prev, past: past.slice(0, -1), future: [scene, ...future], lastEdit: null, ...settle(prev) });
    },

    redo() {
      const { past, scene, future } = get();
      if (!future.length) return;
      const next = future[0];
      set({ scene: next, past: [...past, scene], future: future.slice(1), lastEdit: null, ...settle(next) });
    },

    setSelection(ids) {
      const cur = get().selection;
      if (cur.length === ids.length && cur.every((id, i) => id === ids[i])) return;
      set({ selection: ids });
    },

    selectAll() {
      set({ selection: currentLevel(get()).children.map((o) => o.id) });
    },

    selectConnected() {
      const { children, parentWorld } = currentLevel(get());
      const before = get().selection.length;
      const ids = connectedIds(children, parentWorld, get().selection);
      set({ selection: ids });
      const added = ids.length - before;
      get().toast("info", added ? `Added ${added} touching ${added === 1 ? "design" : "designs"} to the selection.` : `Nothing else touches it.${onePieceHint(get())}`);
    },

    selectSamePath() {
      const before = get().selection.length;
      const ids = sameColorIds(currentLevel(get()).children, get().selection);
      set({ selection: ids });
      const added = ids.length - before;
      const names = colorsIn(selectedObjects(get())).map(colorName).join(" / ");
      get().toast("info", added ? `Added ${added} more on the same path (${names}).` : `Nothing else is on the same path (${names}).${onePieceHint(get())}`);
    },

    addObjects(objs) {
      if (!objs.length) return;
      // New files always land at the top level.
      set({ focus: [], selection: [] });
      get().commit((s) => ({ ...s, objects: [...s.objects, ...objs] }));
      set({ selection: objs.map((o) => o.id) });
    },

    updateMatrices(update, coalesceKey) {
      if (!Object.keys(update).length) return;
      editLevel((children, parentWorld) => children.map((c) => (update[c.id] ? { ...c, matrix: toLocal(update[c.id], parentWorld) } : c)), coalesceKey);
    },

    deleteSelected() {
      const sel = new Set(get().selection);
      if (!sel.size) return;
      editLevel((children) => children.filter((o) => !sel.has(o.id)));
      set({ selection: [] });
    },

    duplicateSelected() {
      const sel = new Set(get().selection);
      if (!sel.size) return;
      const ids: string[] = [];
      editLevel((children, parentWorld) => {
        // Offset by 10 mm on the bed, whatever the group's own rotation/scale.
        const shift = translate(10, 10);
        const copies = children
          .filter((o) => sel.has(o.id))
          .map((o) => {
            const c = cloneWithNewIds(o);
            ids.push(c.id);
            return { ...c, name: `${o.name} copy`, matrix: toLocal(multiply(shift, multiply(parentWorld, o.matrix)), parentWorld) };
          });
        return [...children, ...copies];
      });
      set({ selection: ids });
    },

    groupSelected() {
      const { selection } = get();
      if (selection.length < 2) return get().toast("info", "Select two or more things to group them (Shift-click or drag a box).");
      let groupId: string | null = null;
      editLevel((children) => {
        const r = groupObjects(children, selection);
        groupId = r.groupId;
        return r.children;
      });
      if (groupId) set({ selection: [groupId] });
    },

    ungroupSelected() {
      const { selection } = get();
      if (!selection.length) return;
      let newIds: string[] = [];
      let changed = false;
      editLevel((children) => {
        const r = ungroupObjects(children, selection);
        newIds = r.newIds;
        changed = r.changed;
        return changed ? r.children : children;
      });
      if (changed) set({ selection: newIds });
      else get().toast("info", "That's already a single shape — there's nothing to ungroup.");
    },

    restackSelected(where) {
      const { selection } = get();
      if (!selection.length) return;
      const { children } = currentLevel(get());
      if (restack(children, selection, where) === children) return;
      editLevel((ch) => restack(ch, selection, where));
    },

    combineSelected(op) {
      const { selection, toast } = get();
      if (selection.length < 2) return toast("info", "Select two or more shapes to combine them (Shift-click).");
      const picked = selectedObjects(get());
      if (picked.some((o) => o.kind === "image")) return toast("info", "Photos can't be combined. Select only shapes.");
      const verb = { union: "Combined", difference: "Subtracted", intersection: "Intersected", xor: "Excluded" }[op];
      const result = combineObjects(op, picked, { name: verb === "Combined" ? "Combined shape" : `${verb} shape` });
      if (!result) return toast("info", op === "intersection" ? "Those shapes don't overlap, so there's nothing in common." : "Nothing would be left after that, so nothing changed.");
      const sel = new Set(selection);
      editLevel((children, parentWorld) => {
        const at = children.findIndex((c) => sel.has(c.id));
        const kept = children.filter((c) => !sel.has(c.id));
        kept.splice(at, 0, { ...result, matrix: toLocal(result.matrix, parentWorld) });
        return kept;
      });
      set({ selection: [result.id] });
    },

    offsetSelected(delta, join) {
      const { selection, toast } = get();
      if (!selection.length) return;
      const picked = selectedObjects(get()).filter((o) => o.kind !== "image");
      const result = offsetObjects(picked, delta, join, { name: delta >= 0 ? `Outline +${delta} mm` : `Inline ${delta} mm` });
      if (!result) return toast("info", delta < 0 ? "Shrinking that far leaves nothing. Try a smaller distance." : "There's no closed shape to offset (open lines can't be offset).");
      editLevel((children, parentWorld) => [...children, { ...result, matrix: toLocal(result.matrix, parentWorld) }]);
      set({ selection: [result.id] });
    },

    replaceObject(id, obj, coalesceKey) {
      const gone = obj.kind === "vector" && !obj.shapes.some((s) => s.paths.length);
      editLevel((children) => (gone ? children.filter((c) => c.id !== id) : children.map((c) => (c.id === id ? obj : c))), coalesceKey);
    },

    setSheet(sheet, coalesceKey) {
      get().commit((s) => {
        if (!sheet) {
          const { sheet: _gone, ...rest } = s;
          return _gone ? rest : s;
        }
        return { ...s, sheet };
      }, coalesceKey);
    },

    arrangeInSheet(opts) {
      const { scene, selection, focus, toast } = get();
      if (!scene.sheet) return toast("info", "Draw the material outline first (Material outline in the toolbar).");
      if (!scene.objects.length) return toast("info", "Add some designs to arrange first.");
      // Inside a group the selection is of that group's children: arrange the top level instead.
      const only = !focus.length && selection.length ? new Set(selection) : undefined;
      const r = arrangeInSheet(scene.objects, scene.sheet, { ...opts, only });
      set({ focus: [] });
      get().commit((s) => ({ ...s, objects: r.objects }));
      set({ selection: r.ids });
      const fit = r.ids.length - r.unplaced;
      const grouped = r.grouped ? ` Shapes drawn inside other shapes were grouped with them so they move together.` : "";
      if (r.unplaced) toast("warn", `${fit} of ${r.ids.length} fit on the material; ${r.unplaced} didn't and stayed where they were. Use a bigger sheet or less spacing.${grouped}`);
      else toast("success", `Arranged ${fit} ${fit === 1 ? "design" : "designs"} on the material.${grouped}`);
    },

    copyInGrid(cols, rows, gapX, gapY) {
      const sel = new Set(get().selection);
      if (!sel.size) return;
      const c = Math.max(1, Math.floor(cols));
      const r = Math.max(1, Math.floor(rows));
      if (c * r <= 1) return;
      if (c * r > 500) return get().toast("info", "That's more than 500 copies. Try fewer rows or columns.");
      const ids = [...sel];
      editLevel((children, parentWorld) => {
        const picked = children.filter((o) => sel.has(o.id));
        const b = objectsBounds(picked, parentWorld);
        const stepX = b.maxX - b.minX + gapX;
        const stepY = b.maxY - b.minY + gapY;
        const copies: SceneObject[] = [];
        for (let j = 0; j < r; j++) {
          for (let i = 0; i < c; i++) {
            if (!i && !j) continue;
            const shift = translate(i * stepX, j * stepY);
            for (const o of picked) {
              const copy = cloneWithNewIds(o);
              ids.push(copy.id);
              copies.push({ ...copy, matrix: toLocal(multiply(shift, multiply(parentWorld, o.matrix)), parentWorld) });
            }
          }
        }
        return [...children, ...copies];
      });
      set({ selection: ids });
    },

    enterGroup(id) {
      const o = currentLevel(get()).children.find((c) => c.id === id);
      if (o?.kind !== "group") return;
      set({ focus: [...get().focus, id], selection: [] });
    },

    exitGroup() {
      const { focus } = get();
      if (!focus.length) return;
      set({ focus: focus.slice(0, -1), selection: [focus[focus.length - 1]] });
    },

    setRow(id, patch, field) {
      get().commit((s) => ({ ...s, operations: s.operations.map((r) => (r.id === id ? { ...r, ...patch } : r)) }), `row:${id}:${field}`);
    },

    setRowOperation(id, op) {
      const material = materialOf(get());
      get().commit((s) => {
        const rows = s.operations.map((r) => (r.id === id ? withOperation(r, op, material) : r));
        return { ...s, operations: s.manualOrder ? rows : sortByRank(rows) };
      });
    },

    reorderRows(from, to) {
      if (from === to) return;
      get().commit((s) => ({ ...s, operations: moveRow(s.operations, from, to), manualOrder: true }));
    },

    moveSelectionToStep(target) {
      const sel = new Set(get().selection);
      const { children } = currentLevel(get());
      const picked = children.filter((o) => sel.has(o.id));
      const from = colorsIn(picked);
      if (!from.length) return get().toast("info", "Photos and images always have their own step. Select lines or shapes to move them.");
      if (target && from.length === 1 && from[0] === target) return;
      const color = target ?? unusedColor(get().scene.objects);
      editLevel((ch) => ch.map((o) => (sel.has(o.id) ? recolor(o, color) : o)));
      if (!target && from.length === 1) {
        // The new step starts with the settings of the step the shapes came from, right after it.
        get().commit((s) => {
          const src = s.operations.find((r) => r.source.kind === "color" && r.source.color === from[0]);
          const idx = s.operations.findIndex((r) => r.source.kind === "color" && r.source.color === color);
          if (idx < 0) return s;
          const rows = s.operations.filter((_, i) => i !== idx);
          const moved = src ? { ...src, id: s.operations[idx].id, source: s.operations[idx].source } : s.operations[idx];
          rows.splice(src ? rows.indexOf(src) + 1 : rows.length, 0, moved);
          return { ...s, operations: rows };
        });
        // Both commits are one action for the student.
        const { past } = get();
        set({ past: past.slice(0, -1) });
      }
      get().toast("success", target ? `Moved to the ${colorName(color)} step.` : `Moved to a new step (${colorName(color)}). Set its speed and power under Steps.`);
    },

    setMaterial(id) {
      const material = getMaterial(id, get().materials.length ? get().materials : undefined);
      get().commit((s) => ({ ...s, materialId: material.id, operations: applyMaterial(s.operations, material) }));
    },

    setMaterials(list) {
      set({ materials: list });
    },

    setName(name) {
      get().commit((s) => ({ ...s, name }), "name");
    },

    loadScene(scene) {
      set({ scene, past: [], future: [], selection: [], focus: [], lastEdit: null, preview: false });
    },

    newDesign() {
      const materialId = get().scene.materialId;
      get().loadScene(emptyScene(materialId));
    },

    setPreview(on) {
      set({ preview: on });
    },

    toast(kind, text, link) {
      const id = newId();
      set({ toasts: [...get().toasts, { id, kind, text, link }].slice(-5) });
      // Toasts with a link stay until dismissed so there is time to click them.
      if (kind !== "error" && !link) setTimeout(() => get().dismissToast(id), kind === "warn" ? 9000 : 4000);
    },

    dismissToast(id) {
      set({ toasts: get().toasts.filter((t) => t.id !== id) });
    },
  };
});
