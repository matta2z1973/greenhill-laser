/**
 * Machine profile. Single source of truth for bed size and motion constants used by the
 * editor, validation and time estimates. Will later come from the database per machine.
 */
export interface MachineProfile {
  id: string;
  name: string;
  /** Bed size in mm. Origin top-left, x right, y toward the front. */
  bedWidth: number;
  bedHeight: number;
  /** Rapid (laser off) travel speed, mm/min — used only for time estimates. */
  seekRate: number;
  /** Raster lead-in/out per side, mm — used only for time estimates. */
  rasterLeadIn: number;
  /** Highest feed rate the UI lets students enter, mm/min. */
  maxFeedRate: number;
}

export const LASERSAUR: MachineProfile = {
  id: "lasersaur",
  name: "Lasersaur",
  bedWidth: 1220,
  bedHeight: 610,
  seekRate: 6000,
  rasterLeadIn: 10,
  maxFeedRate: 8000,
};

export const DEFAULT_MACHINE = LASERSAUR;
