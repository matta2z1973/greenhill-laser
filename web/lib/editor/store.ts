/**
 * Editor state. The scene here is the single source of truth; the Fabric canvas only mirrors
 * it. Every scene change goes through `commit`, which records undo history and keeps the
 * Operations rows in sync with the colours/images in the design.
 */
import { create } from "zustand";
import { multiply, translate, type Mat } from "../geometry";
import { DEFAULT_MATERIAL_ID, getMaterial, type Material } from "../materials";
import { applyMaterial, moveRow, sortByRank, syncOperations, withOperation } from "../operations";
import { emptyScene, newId, type OperationRow, type OperationType, type Scene, type SceneObject } from "../scene";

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
  selection: string[];
  preview: boolean;
  materials: Material[];
  toasts: Toast[];

  commit(fn: (s: Scene) => Scene, coalesceKey?: string): void;
  undo(): void;
  redo(): void;
  setSelection(ids: string[]): void;
  addObjects(objs: SceneObject[]): void;
  updateMatrices(update: Record<string, Mat>, coalesceKey?: string): void;
  deleteSelected(): void;
  duplicateSelected(): void;
  setRow(id: string, patch: Partial<Pick<OperationRow, "speed" | "power" | "passes" | "pxsize">>, field: string): void;
  setRowOperation(id: string, op: OperationType): void;
  reorderRows(from: number, to: number): void;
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

export const useEditor = create<EditorState>()((set, get) => ({
  scene: emptyScene(DEFAULT_MATERIAL_ID),
  past: [],
  future: [],
  lastEdit: null,
  selection: [],
  preview: false,
  materials: [],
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
    const alive = new Set(next.objects.map((o) => o.id));
    set({
      scene: next,
      past: merge ? state.past : [...state.past, state.scene].slice(-HISTORY_LIMIT),
      future: [],
      lastEdit: coalesceKey ? { key: coalesceKey, at: now } : null,
      selection: state.selection.filter((id) => alive.has(id)),
    });
  },

  undo() {
    const { past, scene, future } = get();
    if (!past.length) return;
    const prev = past[past.length - 1];
    const alive = new Set(prev.objects.map((o) => o.id));
    set({ scene: prev, past: past.slice(0, -1), future: [scene, ...future], lastEdit: null, selection: get().selection.filter((id) => alive.has(id)) });
  },

  redo() {
    const { past, scene, future } = get();
    if (!future.length) return;
    const next = future[0];
    const alive = new Set(next.objects.map((o) => o.id));
    set({ scene: next, past: [...past, scene], future: future.slice(1), lastEdit: null, selection: get().selection.filter((id) => alive.has(id)) });
  },

  setSelection(ids) {
    const cur = get().selection;
    if (cur.length === ids.length && cur.every((id, i) => id === ids[i])) return;
    set({ selection: ids });
  },

  addObjects(objs) {
    if (!objs.length) return;
    get().commit((s) => ({ ...s, objects: [...s.objects, ...objs] }));
    set({ selection: objs.map((o) => o.id) });
  },

  updateMatrices(update, coalesceKey) {
    const ids = Object.keys(update);
    if (!ids.length) return;
    get().commit((s) => ({ ...s, objects: s.objects.map((o) => (update[o.id] ? { ...o, matrix: update[o.id] } : o)) }), coalesceKey);
  },

  deleteSelected() {
    const sel = new Set(get().selection);
    if (!sel.size) return;
    get().commit((s) => ({ ...s, objects: s.objects.filter((o) => !sel.has(o.id)) }));
    set({ selection: [] });
  },

  duplicateSelected() {
    const sel = new Set(get().selection);
    const copies = get()
      .scene.objects.filter((o) => sel.has(o.id))
      .map((o) => ({ ...o, id: newId(), name: `${o.name} copy`, matrix: multiply(translate(10, 10), o.matrix) }));
    get().addObjects(copies);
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
    set({ scene, past: [], future: [], selection: [], lastEdit: null, preview: false });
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
}));

/** Selected objects, in scene order. */
export const selectedObjects = (s: Pick<EditorState, "scene" | "selection">) => {
  const sel = new Set(s.selection);
  return s.scene.objects.filter((o) => sel.has(o.id));
};
