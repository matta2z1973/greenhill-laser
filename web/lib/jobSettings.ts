/**
 * A compact summary of a job's steps (operation, speed, power, passes, ...), stored on the job
 * row (`jobs.settings`) when it is queued so the job log keeps "settings used" after the job
 * and its file are deleted. Pure: unit-tested without Supabase. Not part of the job contract;
 * the agent never reads it.
 */
import type { GreenhillJob } from "./job/types";
import { OPERATION_LABEL, rowLabel } from "./operations";
import { tabsActive, DEFAULT_HATCH_SPACING } from "./geometry";
import type { OperationRow, SceneObject } from "./scene";

export type StepOp = "cut" | "score" | "raster" | "photo" | "fill";

export interface StepSettings {
  op: StepOp;
  /** What the step applies to, e.g. "Red" or the image's name. */
  label: string;
  speed: number; // mm/min
  power: number; // %
  passes: number;
  /** Raster/photo line gap, mm. */
  pxsize?: number;
  /** Cut: beam width compensation, mm. */
  kerf?: number;
  /** Cut: uncut bridges per outline. */
  tabs?: number;
  /** Raster as vector fill lines. */
  fill?: "lines" | "crosshatch";
  /** Fill line spacing (mm) and angle (degrees). */
  spacing?: number;
  angle?: number;
  vertical?: true;
  oneWay?: true;
  dithered?: true;
}

export interface JobSettings {
  v: 1;
  steps: StepSettings[];
  airAssist?: boolean;
}

const MAX_STEPS = 40; // the database caps the column's size; real jobs have a handful

function stepOf(row: OperationRow, objects: SceneObject[]): StepSettings | null {
  if (row.operation === "ignore") return null;
  const base = { label: rowLabel(row, objects), speed: row.speed, power: row.power, passes: Math.max(1, row.passes || 1) };
  if (row.operation === "cut") {
    const s: StepSettings = { op: "cut", ...base };
    if (row.kerf && row.kerf > 0) s.kerf = row.kerf;
    if (tabsActive(row.tabs)) s.tabs = row.tabs.count;
    return s;
  }
  if (row.operation === "score") return { op: "score", ...base };
  if (row.source.kind === "color" && (row.fillStyle === "lines" || row.fillStyle === "crosshatch")) {
    const s: StepSettings = { op: "fill", ...base, fill: row.fillStyle, spacing: row.hatchSpacing ?? DEFAULT_HATCH_SPACING };
    if (row.hatchAngle) s.angle = row.hatchAngle;
    return s;
  }
  const s: StepSettings = { op: row.source.kind === "image" ? "photo" : "raster", ...base, pxsize: row.pxsize };
  if (row.direction === "vertical") s.vertical = true;
  if (row.bidirectional === false) s.oneWay = true;
  if (row.photo?.mode === "dither") s.dithered = true;
  return s;
}

/** The pass label buildJob gives a row (see lib/job/build.ts), used to skip rows that built nothing. */
function passLabel(row: OperationRow, objects: SceneObject[]): string {
  const what = rowLabel(row, objects);
  if (row.operation === "engrave" && row.source.kind === "color" && (row.fillStyle === "lines" || row.fillStyle === "crosshatch")) {
    return `${row.fillStyle === "lines" ? "Line fill" : "Crosshatch"} – ${what}`;
  }
  return `${OPERATION_LABEL[row.operation]} – ${what}`;
}

/**
 * Settings summary for a built job: one entry per step that produced a pass (a colour with no
 * shapes, or an Ignore step, builds nothing and is left out).
 */
export function jobSettings(objects: SceneObject[], operations: OperationRow[], job: Pick<GreenhillJob, "passes" | "airAssist">): JobSettings {
  const labels = job.passes.map((p) => p.label ?? "");
  let next = 0;
  const steps: StepSettings[] = [];
  for (const row of operations) {
    if (row.operation === "ignore" || next >= labels.length) continue;
    if (labels[next] !== passLabel(row, objects)) continue; // built nothing
    next++;
    const s = stepOf(row, objects);
    if (s && steps.length < MAX_STEPS) steps.push(s);
  }
  return { v: 1, steps, ...(job.airAssist === undefined ? {} : { airAssist: job.airAssist }) };
}

const OP_WORD: Record<StepOp, string> = { cut: "Cut", score: "Score", raster: "Raster", photo: "Photo", fill: "Fill" };

/** "Cut 900 mm/min 90%" plus the extras, for the log table and CSV. */
export function formatStep(s: StepSettings): string {
  const parts = [`${OP_WORD[s.op] ?? s.op} ${s.speed} mm/min ${s.power}%`];
  if (s.passes > 1) parts.push(`×${s.passes}`);
  if (s.fill) parts.push(`${s.fill === "lines" ? "line fill" : "crosshatch"} ${s.spacing ?? DEFAULT_HATCH_SPACING} mm${s.angle ? ` ${s.angle}°` : ""}`);
  if (s.pxsize) parts.push(`${s.pxsize} mm gap`);
  if (s.vertical) parts.push("vertical");
  if (s.oneWay) parts.push("one-direction");
  if (s.dithered) parts.push("dithered");
  if (s.kerf) parts.push(`kerf ${s.kerf} mm`);
  if (s.tabs) parts.push(`${s.tabs} tab${s.tabs === 1 ? "" : "s"}`);
  return parts.join(" ");
}

/** Read whatever is in the column (old rows: null; never trust its shape). */
export function parseSettings(v: unknown): JobSettings | null {
  if (!v || typeof v !== "object" || !Array.isArray((v as JobSettings).steps)) return null;
  const steps = (v as JobSettings).steps.filter(
    (s): s is StepSettings => !!s && typeof s === "object" && typeof s.op === "string" && Number.isFinite(s.speed) && Number.isFinite(s.power),
  );
  return { v: 1, steps, airAssist: (v as JobSettings).airAssist };
}

/** One line per job: "Cut 900 mm/min 90% · Raster 6000 mm/min 30% 0.2 mm gap". */
export function settingsSummary(v: unknown): string {
  const s = parseSettings(v);
  if (!s || !s.steps.length) return "";
  return s.steps.map((st) => (st.label ? `${formatStep(st)} (${st.label})` : formatStep(st))).join(" · ");
}
