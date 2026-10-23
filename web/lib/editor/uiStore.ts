/** Small per-session UI preferences (which step tiles are collapsed). */
import { create } from "zustand";

const KEY = "greenhill-laser:collapsed-steps";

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
}

export const useUi = create<UiState>()((set, get) => ({
  collapsed: typeof window === "undefined" ? {} : read(),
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
