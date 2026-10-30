/**
 * Operations panel logic: one row per distinct design colour plus one per bitmap.
 * Pure functions so the editor store and tests share exactly the same rules.
 */
import { DEFAULT_HATCH_SPACING, tabsActive } from "./geometry";
import { colorName } from "./import/color";
import type { Material } from "./materials";
import { colorUsage, findById, leaves, newId, type OperationRow, type OperationSource, type OperationType, type SceneObject } from "./scene";

/** Default pass order: engrave → score → cut (cutting last keeps parts from shifting). */
export const OPERATION_RANK: Record<OperationType, number> = { engrave: 0, score: 1, cut: 2, ignore: 3 };

export const sourceKey = (s: OperationSource) => (s.kind === "color" ? `color:${s.color}` : `image:${s.objectId}`);

interface SourceInfo {
  source: OperationSource;
  /** Colours used only as fills default to Engrave; everything else to Cut. */
  defaultOp: OperationType;
}

export function deriveSources(objects: SceneObject[]): SourceInfo[] {
  const out: SourceInfo[] = colorUsage(objects).map((u) => ({
    source: { kind: "color", color: u.color },
    defaultOp: u.fill && !u.stroke ? "engrave" : "cut",
  }));
  for (const { obj } of leaves(objects)) if (obj.kind === "image") out.push({ source: { kind: "image", objectId: obj.id }, defaultOp: "engrave" });
  return out;
}

/** Preset settings for an operation on a row's kind of source. */
export function presetFor(material: Material, op: OperationType, source: OperationSource) {
  if (op === "cut") return { ...material.cut, pxsize: material.engrave.pxsize };
  if (op === "score") return { ...material.score, pxsize: material.engrave.pxsize };
  const e = source.kind === "image" ? material.image : material.engrave;
  return { speed: e.speed, power: e.power, passes: e.passes, pxsize: e.pxsize };
}

export function withOperation(row: OperationRow, op: OperationType, material: Material): OperationRow {
  if (op === "ignore") return { ...row, operation: op };
  return { ...row, operation: op, ...presetFor(material, op, row.source) };
}

export function sortByRank(rows: OperationRow[]): OperationRow[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => OPERATION_RANK[a.r.operation] - OPERATION_RANK[b.r.operation] || a.i - b.i)
    .map(({ r }) => r);
}

/**
 * Reconcile rows with what's in the design: keep existing rows (and their settings/order),
 * drop rows whose colour/image disappeared, append new ones with material defaults.
 */
export function syncOperations(
  rows: OperationRow[],
  objects: SceneObject[],
  material: Material,
  manualOrder: boolean,
  idGen = newId,
): OperationRow[] {
  const sources = deriveSources(objects);
  const present = new Set(sources.map((s) => sourceKey(s.source)));
  const kept = rows.filter((r) => present.has(sourceKey(r.source)));
  const known = new Set(kept.map((r) => sourceKey(r.source)));
  const added = sources
    .filter((s) => !known.has(sourceKey(s.source)))
    .map((s) => withOperation({ id: idGen(), source: s.source, operation: "ignore", speed: 0, power: 0, passes: 1, pxsize: 0.2 }, s.defaultOp, material));
  const next = [...kept, ...added];
  return manualOrder ? next : sortByRank(next);
}

/** Choosing a material refills every non-ignored row's settings from its preset. */
export function applyMaterial(rows: OperationRow[], material: Material): OperationRow[] {
  return rows.map((r) => (r.operation === "ignore" ? r : withOperation(r, r.operation, material)));
}

export function moveRow(rows: OperationRow[], from: number, to: number): OperationRow[] {
  const next = [...rows];
  const [r] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, r);
  return next;
}

export function rowLabel(row: OperationRow, objects: SceneObject[]): string {
  if (row.source.kind === "color") return colorName(row.source.color);
  const id = row.source.objectId;
  return findById(objects, id)?.name ?? "Image";
}

export const OPERATION_LABEL: Record<OperationType, string> = {
  cut: "Cut",
  score: "Score",
  engrave: "Raster",
  ignore: "Ignore",
};

type SummaryRow = Pick<OperationRow, "operation" | "speed" | "power" | "passes" | "pxsize" | "direction" | "bidirectional" | "photo" | "kerf" | "tabs" | "fillStyle" | "hatchSpacing" | "hatchAngle">;

/** One-line summary for a collapsed step tile, e.g. "Cut · 900 mm/min · 90%". */
export function stepSummary(row: SummaryRow): string {
  if (row.operation === "ignore") return "Ignore · the laser skips this";
  const parts = [OPERATION_LABEL[row.operation], `${row.speed} mm/min`, `${row.power}%`];
  if (row.operation === "engrave" && (row.fillStyle === "lines" || row.fillStyle === "crosshatch")) {
    parts.push(`${row.fillStyle === "lines" ? "line fill" : "crosshatch"} ${row.hatchSpacing ?? DEFAULT_HATCH_SPACING} mm`);
    if (row.hatchAngle) parts.push(`${row.hatchAngle}°`);
  } else if (row.operation === "engrave") {
    parts.push(`${row.pxsize} mm gap`);
    if (row.direction === "vertical") parts.push("vertical");
    if (row.bidirectional === false) parts.push("one-direction");
    if (row.photo?.mode === "dither") parts.push("dithered");
  }
  if (row.operation === "cut") {
    if (row.kerf && row.kerf > 0) parts.push(`kerf ${row.kerf} mm`);
    if (tabsActive(row.tabs)) parts.push(`${row.tabs.count} tab${row.tabs.count === 1 ? "" : "s"}`);
  }
  if (row.passes > 1) parts.push(`${row.passes} passes`);
  return parts.join(" · ");
}

/**
 * Where a dragged tile lands: the number of *other* tiles whose middle is above the pointer.
 * `mids` are the tiles' vertical midpoints in list order (including the dragged one).
 */
export function dropIndex(mids: number[], from: number, pointerY: number): number {
  let n = 0;
  mids.forEach((m, i) => {
    if (i !== from && m < pointerY) n++;
  });
  return n;
}

/** Colours handed out for new steps: clearly different on screen and from each other. */
export const STEP_PALETTE = ["#FF0000", "#0000FF", "#00A000", "#FF00FF", "#FFA500", "#00FFFF", "#800080", "#8B4513", "#808080", "#FFC0CB"];

/** A colour no shape in the design uses yet, so it becomes its own step. */
export function unusedColor(objects: SceneObject[]): string {
  const used = new Set(colorUsage(objects).map((u) => u.color));
  const free = STEP_PALETTE.find((c) => !used.has(c));
  if (free) return free;
  // Palette exhausted: step through hues until one is free (stays deterministic for tests).
  for (let i = 1; ; i++) {
    const c = `#${((i * 0x9e3779) & 0xffffff).toString(16).padStart(6, "0").toUpperCase()}`;
    if (!used.has(c) && c !== "#FFFFFF") return c;
  }
}

/** Every stroke/fill colour used by these objects (images have their own steps and are skipped). */
export function colorsIn(objects: SceneObject[]): string[] {
  return colorUsage(objects).map((u) => u.color);
}

/** Paint every stroke and fill of an object (and everything inside a group) one colour. */
export function recolor(obj: SceneObject, color: string): SceneObject {
  if (obj.kind === "group") return { ...obj, children: obj.children.map((c) => recolor(c, color)) };
  if (obj.kind === "image") return obj;
  return { ...obj, shapes: obj.shapes.map((s) => ({ ...s, stroke: s.stroke && color, fill: s.fill && color })) };
}
