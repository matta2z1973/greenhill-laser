/**
 * Canvas viewport state (zoom/pan, cursor position). Kept separate from the editor store so
 * mouse moves don't re-render the panels.
 */
import { create } from "zustand";
import type { Mat, Pt } from "../geometry";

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
  setView(vpt: Mat, size: { width: number; height: number }): void;
  setCursor(p: Pt | null): void;
  setControls(c: ViewState["controls"]): void;
  setPanMode(on: boolean): void;
  setMenu(m: ViewState["menu"]): void;
}

export const useView = create<ViewState>()((set) => ({
  vpt: [1, 0, 0, 1, 0, 0],
  size: { width: 0, height: 0 },
  cursor: null,
  controls: null,
  panMode: false,
  menu: null,
  setView: (vpt, size) => set({ vpt, size }),
  setCursor: (cursor) => set({ cursor }),
  setControls: (controls) => set({ controls }),
  setPanMode: (panMode) => set({ panMode }),
  setMenu: (menu) => set({ menu }),
}));

/** Screen (canvas-relative px) → bed mm. */
export const screenToBed = (vpt: Mat, x: number, y: number): Pt => [(x - vpt[4]) / vpt[0], (y - vpt[5]) / vpt[3]];
