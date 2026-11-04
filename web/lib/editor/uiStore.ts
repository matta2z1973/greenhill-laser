/** Small UI preferences: collapsed step tiles (per session) and open side panels (remembered). */
import { create } from "zustand";

const KEY = "greenhill-laser:collapsed-steps";
const PANELS_KEY = "greenhill-laser:panels";

export type PanelSide = "left" | "right";
type Panels = Record<PanelSide, boolean>; // true = open

function readPanels(): Panels {
  try {
    return { left: true, right: true, ...(JSON.parse(localStorage.getItem(PANELS_KEY) ?? "{}") as Partial<Panels>) };
  } catch {
    return { left: true, right: true };
  }
}

function writePanels(v: Panels) {
  try {
    localStorage.setItem(PANELS_KEY, JSON.stringify(v));
  } catch {
    /* not remembered, still works */
  }
}

function read(): Record<string, boolean> {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

function write(v: Record<string, boolean>) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* private mode etc.: not remembered, still works */
  }
}

interface UiState {
  collapsed: Record<string, boolean>;
  setCollapsed(id: string, value: boolean): void;
  setAllCollapsed(ids: string[], value: boolean): void;
  panels: Panels;
  togglePanel(side: PanelSide): void;
  /** Open/closed panels for a first visit only (nothing remembered yet), e.g. the kiosk's smaller screen. */
  panelDefaults(defaults: Partial<Panels>): void;
  /** Bumped to ask the Material outline section to show itself (opens the right panel too). */
  sheetReveal: number;
  revealSheet(): void;
}

export const useUi = create<UiState>()((set, get) => ({
  collapsed: typeof window === "undefined" ? {} : read(),
  panels: typeof window === "undefined" ? { left: true, right: true } : readPanels(),
  panelDefaults(defaults) {
    let remembered = false;
    try {
      remembered = localStorage.getItem(PANELS_KEY) !== null;
    } catch {
      /* treat as nothing remembered */
    }
    if (!remembered) set({ panels: { ...get().panels, ...defaults } });
  },
  sheetReveal: 0,
  revealSheet() {
    const panels = get().panels;
    if (!panels.right) {
      const next = { ...panels, right: true };
      writePanels(next);
      set({ panels: next });
    }
    set({ sheetReveal: get().sheetReveal + 1 });
  },
  togglePanel(side) {
    const panels = { ...get().panels, [side]: !get().panels[side] };
    writePanels(panels);
    set({ panels });
  },
  setCollapsed(id, value) {
    const collapsed = { ...get().collapsed, [id]: value };
    write(collapsed);
    set({ collapsed });
  },
  setAllCollapsed(ids, value) {
    const collapsed = { ...get().collapsed };
    for (const id of ids) collapsed[id] = value;
    write(collapsed);
    set({ collapsed });
  },
}));
