/** The bed size the editor draws, places into and validates against (measured or built-in). */
import { create } from "zustand";
import { DEFAULT_BED, profileWithBed, type BedSize } from "../machine";

interface BedState {
  bed: BedSize;
  setBed(bed: BedSize): void;
}

export const useBed = create<BedState>()((set) => ({
  bed: DEFAULT_BED,
  setBed: (bed) => set({ bed }),
}));

export const currentBed = () => useBed.getState().bed;
/** Machine profile for validateJob/estimateJob with the current bed. */
export const currentProfile = () => profileWithBed(currentBed());
