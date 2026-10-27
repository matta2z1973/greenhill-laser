/** Set while the editor is open on someone's waiting job (/edit), null for normal designing. */
import { create } from "zustand";
import type { EditableJob } from "../jobEdit";

export interface JobEditContext {
  job: EditableJob;
  /** Opened from the kiosk on the laser PC: return there after Update job. */
  fromKiosk: boolean;
  /** Inside the kiosk's Edit tab (/kiosk-edit): Save changes tells the kiosk instead of navigating. */
  embedded?: boolean;
  source: "design" | "job-file";
  notice?: string;
}

interface JobEditState {
  ctx: JobEditContext | null;
  set(ctx: JobEditContext | null): void;
}

export const useJobEdit = create<JobEditState>()((set) => ({
  ctx: null,
  set: (ctx) => set({ ctx }),
}));
