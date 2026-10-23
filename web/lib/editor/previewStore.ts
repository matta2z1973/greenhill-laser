/** Result of building the job for the toolpath preview (shared by the canvas and side panel). */
import { create } from "zustand";
import type { GreenhillJob, PassEstimate } from "../job";

export interface PreviewData {
  job: GreenhillJob;
  errors: string[];
  passes: PassEstimate[];
  totalSeconds: number;
  /** Decoded baked images keyed by data URL, ready to draw. */
  images: Map<string, HTMLImageElement>;
}

interface PreviewState {
  data: PreviewData | null;
  building: boolean;
  set(data: PreviewData | null, building?: boolean): void;
  setBuilding(b: boolean): void;
}

export const usePreview = create<PreviewState>()((set) => ({
  data: null,
  building: false,
  set: (data, building = false) => set({ data, building }),
  setBuilding: (building) => set({ building }),
}));
