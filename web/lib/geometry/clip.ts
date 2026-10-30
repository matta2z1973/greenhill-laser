/**
 * Polygon offset and boolean operations on our flattened polylines, via Clipper2 (clipper2-ts).
 *
 * Clipper works on integer coordinates, so mm are scaled by CLIP_SCALE (1000 = µm) on the way in
 * and back on the way out: results are exact to the micrometre, which is also what job JSON keeps.
 *
 * A "ring set" is a list of closed rings read as ONE polygon with the even-odd rule (a letter "O"
 * is two rings; the inner one is a hole), matching how scene shapes and `engrave-fill` fill.
 * Rings may or may not repeat their first point; returned rings always do (scene/job convention).
 *
 * Not re-exported from `./index`: the object helpers at the bottom import the scene model, which
 * itself imports `./geometry`.
 */
import {
  booleanOp as clipperBoolean,
  ClipType,
  EndType,
  FillRule,
  inflatePaths,
  JoinType,
  union,
  areaPaths,
  type Path64,
  type Paths64,
} from "clipper2-ts";
import { leaves, newId, type SceneObject, type VectorObject } from "../scene";
import { vectorFromShapes } from "../sceneTree";
import { apply, type Pt } from "./matrix";
import { closeRing } from "./polyline";

/** Integer units per mm. */
export const CLIP_SCALE = 1000;
/** Max distance a round join's flattened arc may stray from the true arc (mm). */
const ARC_TOLERANCE_MM = 0.01;
/** Miter joins longer than this × delta are squared off, so needle-sharp corners don't spike. */
const MITER_LIMIT = 2;

export type Ring = Pt[];
export type JoinStyle = "round" | "miter" | "square";
export type BooleanOp = "union" | "difference" | "intersection" | "xor";

const JOIN: Record<JoinStyle, JoinType> = { round: JoinType.Round, miter: JoinType.Miter, square: JoinType.Square };
const CLIP_TYPE: Record<BooleanOp, ClipType> = {
  union: ClipType.Union,
  difference: ClipType.Difference,
  intersection: ClipType.Intersection,
  xor: ClipType.Xor,
};

function toPath(ring: Ring): Path64 {
  const path = ring.map(([x, y]) => ({ x: Math.round(x * CLIP_SCALE), y: Math.round(y * CLIP_SCALE) }));
  const a = path[0];
  const b = path[path.length - 1];
  if (path.length > 1 && a.x === b.x && a.y === b.y) path.pop(); // Clipper closes rings itself
  return path;
}

const toPaths = (rings: Ring[]): Paths64 => rings.map(toPath).filter((p) => p.length >= 3);

const fromPaths = (paths: Paths64): Ring[] =>
  paths.filter((p) => p.length >= 3).map((p) => closeRing(p.map(({ x, y }): Pt => [x / CLIP_SCALE, y / CLIP_SCALE])));

/** Even-odd ring set → clean, non-overlapping outlines and holes with consistent orientation. */
const normalise = (rings: Ring[]): Paths64 => union(toPaths(rings), FillRule.EvenOdd);

/**
 * Grow (delta > 0) or shrink (delta < 0) a ring set by `delta` mm. Outlines move outward and holes
 * shrink for delta > 0, as when tracing the outside of the filled shape.
 */
export function offsetPolygons(rings: Ring[], delta: number, join: JoinStyle = "round"): Ring[] {
  const clean = normalise(rings);
  if (!clean.length || delta === 0) return fromPaths(clean);
  const arcTol = ARC_TOLERANCE_MM * CLIP_SCALE;
  return fromPaths(inflatePaths(clean, delta * CLIP_SCALE, JOIN[join], EndType.Polygon, MITER_LIMIT, arcTol));
}

/** Boolean op between two ring sets (each read even-odd on its own). */
export function booleanOp(op: BooleanOp, subject: Ring[], clip: Ring[]): Ring[] {
  return fromPaths(clipperBoolean(CLIP_TYPE[op], toPaths(subject), toPaths(clip), FillRule.EvenOdd));
}

/** Filled area (mm²) of a ring set, even-odd. */
export const ringsArea = (rings: Ring[]): number => Math.abs(areaPaths(normalise(rings))) / (CLIP_SCALE * CLIP_SCALE);

/** Union of already-clean regions (overlaps merge; nonzero so separate sets don't cancel). */
const mergeRegions = (sets: Ring[][]): Ring[] => fromPaths(union(sets.flatMap(toPaths), FillRule.NonZero));

// ---- scene objects ---------------------------------------------------------------------------

/**
 * Each vector shape's closed paths in bed mm, one ring set per shape. Open paths are ignored:
 * they enclose no area, so there is nothing to offset or combine.
 */
function shapeRingSets(obj: SceneObject): Ring[][] {
  const out: Ring[][] = [];
  for (const { obj: o, world } of leaves([obj])) {
    if (o.kind !== "vector") continue;
    for (const s of o.shapes) {
      const rings = s.paths.filter((p) => p.closed).map((p) => p.points.map((pt) => apply(world, pt)));
      if (rings.length) out.push(rings);
    }
  }
  return out;
}

/** An object's filled region: its shapes (each even-odd) merged together. */
const objectRegion = (obj: SceneObject): Ring[] => mergeRegions(shapeRingSets(obj));

/** First stroke (or fill) colour found in the objects, for the result's outline. */
function firstColor(objs: SceneObject[]): string {
  for (const { obj } of leaves(objs)) {
    if (obj.kind !== "vector") continue;
    for (const s of obj.shapes) if (s.stroke || s.fill) return (s.stroke ?? s.fill) as string;
  }
  return "#000000";
}

export interface ResultOptions {
  name?: string;
  id?: string;
}

function resultObject(rings: Ring[], objs: SceneObject[], name: string, id: string): VectorObject | null {
  if (!rings.length) return null;
  const paths = rings.map((points) => ({ closed: true, points }));
  return vectorFromShapes([{ stroke: firstColor(objs), fill: null, paths }], name, id);
}

/**
 * Offset outline of objects given in bed space (e.g. `worldView` of the selection). Each shape is
 * offset as its own even-odd set and the results are merged, so overlapping outlines join up.
 * Returns one outlined VectorObject (box at (0,0), translate matrix), or null when nothing is left
 * (no closed shapes, or shrunk away). Open lines are ignored.
 */
export function offsetObjects(objs: SceneObject[], delta: number, join: JoinStyle = "round", opts: ResultOptions = {}): VectorObject | null {
  const sets = objs.flatMap(shapeRingSets).map((rings) => offsetPolygons(rings, delta, join));
  return resultObject(mergeRegions(sets), objs, opts.name ?? "Offset", opts.id ?? newId());
}

/**
 * Combine objects given in bed space, in stacking order (back first). Each object counts as its
 * filled region. union / intersection / xor apply across all of them in turn; difference cuts
 * every later object out of the first (back-most) one. Open lines are ignored. Returns null when
 * the result is empty.
 */
export function combineObjects(op: BooleanOp, objs: SceneObject[], opts: ResultOptions = {}): VectorObject | null {
  if (!objs.length) return null;
  const regions = objs.map(objectRegion);
  let rings: Ring[];
  if (op === "union") rings = mergeRegions(regions);
  else if (op === "difference") rings = booleanOp("difference", regions[0], mergeRegions(regions.slice(1)));
  else rings = regions.slice(1).reduce((acc, r) => booleanOp(op, acc, r), regions[0]);
  return resultObject(rings, objs, opts.name ?? OP_NAME[op], opts.id ?? newId());
}

const OP_NAME: Record<BooleanOp, string> = { union: "Union", difference: "Difference", intersection: "Intersection", xor: "Exclusion" };
