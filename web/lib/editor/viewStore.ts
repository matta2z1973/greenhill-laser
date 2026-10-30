/**
 * Canvas viewport state (zoom/pan, cursor position). Kept separate from the editor store so
 * mouse moves don't re-render the panels.
 */
import { create } from "zustand";
import type { Mat, Pt } from "../geometry";
import type { Sheet, TextSpec, VectorObject } from "../scene";
import type { NodeRef } from "./nodeEdit";

interface ViewState {
  /** Fabric viewport transform: screen px = vpt · bed mm. */
  vpt: Mat;
  size: { width: number; height: number };
  cursor: Pt | null;
  /** Registered by the canvas so toolbar buttons can drive it. */
  controls: {
    fit(): void;
    zoomBy(factor: number): void;
    /** Browser client coords → bed mm, or null when outside the canvas. */
    clientToBed(clientX: number, clientY: number): Pt | null;
  } | null;
  /** Hand tool: a left-drag anywhere pans instead of selecting or moving designs. */
  panMode: boolean;
  /** Right-click menu position (client px), or null when closed. */
  menu: { x: number; y: number } | null;
  /** "sheet": the next drag on the bed draws the material outline. */
  tool: "select" | "sheet";
  /** The outline being dragged out (bed mm), shown until the drag ends. */
  sheetDraft: Sheet | null;
  /** Editing the points of one vector object at the current level; `draft` while a point is dragged. */
  nodeEdit: { id: string; sel: NodeRef | null; draft: VectorObject | null } | null;
  /** Text dialog: adding new text (id null) or editing the words of a text object. */
  textEdit: { id: string | null; initial?: TextSpec } | null;
  /** Offset dialog for the selection. */
  offsetOpen: boolean;
  setView(vpt: Mat, size: { width: number; height: number }): void;
  setCursor(p: Pt | null): void;
  setControls(c: ViewState["controls"]): void;
  setPanMode(on: boolean): void;
  setMenu(m: ViewState["menu"]): void;
  setTool(t: ViewState["tool"]): void;
  setSheetDraft(s: Sheet | null): void;
  setNodeEdit(n: ViewState["nodeEdit"]): void;
  setTextEdit(t: ViewState["textEdit"]): void;
  setOffsetOpen(open: boolean): void;
}

export const useView = create<ViewState>()((set) => ({
  vpt: [1, 0, 0, 1, 0, 0],
  size: { width: 0, height: 0 },
  cursor: null,
  controls: null,
  panMode: false,
  menu: null,
  tool: "select",
  sheetDraft: null,
  nodeEdit: null,
  textEdit: null,
  offsetOpen: false,
  setView: (vpt, size) => set({ vpt, size }),
  setCursor: (cursor) => set({ cursor }),
  setControls: (controls) => set({ controls }),
  setPanMode: (panMode) => set({ panMode }),
  setMenu: (menu) => set({ menu }),
  setTool: (tool) => set({ tool, sheetDraft: null }),
  setSheetDraft: (sheetDraft) => set({ sheetDraft }),
  setNodeEdit: (nodeEdit) => set({ nodeEdit }),
  setTextEdit: (textEdit) => set({ textEdit }),
  setOffsetOpen: (offsetOpen) => set({ offsetOpen }),
}));

/** Screen (canvas-relative px) → bed mm. */
export const screenToBed = (vpt: Mat, x: number, y: number): Pt => [(x - vpt[4]) / vpt[0], (y - vpt[5]) / vpt[3]];
