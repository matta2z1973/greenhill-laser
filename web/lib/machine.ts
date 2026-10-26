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

/** The bed the editor works with: measured at the kiosk ("Initialize bed") or the built-in size. */
export interface BedSize {
  width: number;
  height: number;
  /** When the kiosk measured it; null = using the built-in profile size. */
  measuredAt: string | null;
}

export const DEFAULT_BED: BedSize = { width: DEFAULT_MACHINE.bedWidth, height: DEFAULT_MACHINE.bedHeight, measuredAt: null };

/** Measurements outside this range are treated as bad data and ignored. */
const SANE_MM = { min: 100, max: 5000 };

/**
 * `machines.bed_width_mm / bed_height_mm` (numeric — PostgREST may send strings) → bed size,
 * falling back to the profile constant unless both are present and sensible.
 */
export function bedFromMachine(row: { bed_width_mm?: number | string | null; bed_height_mm?: number | string | null; bed_calibrated_at?: string | null } | null | undefined, fallback: BedSize = DEFAULT_BED): BedSize {
  const w = Number(row?.bed_width_mm);
  const h = Number(row?.bed_height_mm);
  const ok = (v: number) => row != null && Number.isFinite(v) && v >= SANE_MM.min && v <= SANE_MM.max;
  if (row?.bed_width_mm == null || row?.bed_height_mm == null || !ok(w) || !ok(h)) return fallback;
  return { width: w, height: h, measuredAt: row.bed_calibrated_at ?? null };
}

/** The machine profile with the bed size swapped in (for validation and estimates). */
export const profileWithBed = (bed: BedSize, base: MachineProfile = DEFAULT_MACHINE): MachineProfile => ({ ...base, bedWidth: bed.width, bedHeight: bed.height });
