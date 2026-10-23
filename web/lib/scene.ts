/**
 * The editable design ("scene"). Every object keeps its geometry in its own local mm space
 * (a box from (0,0) to (width,height)) plus one affine `matrix` that maps local → bed mm.
 * Move/rotate/scale only ever change the matrix, so the geometry is never re-sampled.
 */
import {
  apply,
  boundsOfBox,
  emptyBounds,
  extendBounds,
  unionBounds,
  type Bounds,
  type Mat,
  type Polyline,
} from "./geometry";

export interface VectorShape {
  /** Normalised "#RRGGBB" or null when not stroked / filled. */
  stroke: string | null;
  fill: string | null;
  /** Flattened subpaths in object-local mm. Fill rule is even-odd across them. */
  paths: Polyline[];
}

interface BaseObject {
  id: string;
  name: string;
  /** Natural (local) box size. */
  width: number;
  height: number;
  matrix: Mat;
}

export interface VectorObject extends BaseObject {
  kind: "vector";
  shapes: VectorShape[];
}

export interface ImageObject extends BaseObject {
  kind: "image";
  /** data: URL of the original bitmap (stretched to fill the local box). */
  src: string;
  pxWidth: number;
  pxHeight: number;
}

export type SceneObject = VectorObject | ImageObject;

export type OperationType = "cut" | "score" | "engrave" | "ignore";

export type OperationSource =
  | { kind: "color"; color: string }
  | { kind: "image"; objectId: string };

/** One row in the Operations panel = one job pass (unless ignored). */
export interface OperationRow {
  id: string;
  source: OperationSource;
  operation: OperationType;
  speed: number; // mm/min
  power: number; // %
  passes: number; // → job `repeat`
  pxsize: number; // mm, engraves only
}

export interface Scene {
  format: "greenhill-scene";
  version: 1;
  id: string;
  name: string;
  materialId: string;
  objects: SceneObject[];
  operations: OperationRow[];
  /** Once the student drags rows, we stop auto-sorting engrave → score → cut. */
  manualOrder: boolean;
  updatedAt?: string;
}

export function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function emptyScene(materialId: string): Scene {
  return {
    format: "greenhill-scene",
    version: 1,
    id: newId(),
    name: "Untitled design",
    materialId,
    objects: [],
    operations: [],
    manualOrder: false,
  };
}

/** Exact axis-aligned bounds on the bed (transforms every vertex, so rotated circles stay tight). */
export function objectBounds(obj: SceneObject): Bounds {
  if (obj.kind === "image") return boundsOfBox(obj.matrix, obj.width, obj.height);
  const b = emptyBounds();
  for (const s of obj.shapes)
    for (const p of s.paths) for (const pt of p.points) extendBounds(b, apply(obj.matrix, pt));
  return b.maxX >= b.minX ? b : boundsOfBox(obj.matrix, obj.width, obj.height);
}

export function objectsBounds(objs: SceneObject[]): Bounds {
  return objs.map(objectBounds).reduce(unionBounds, emptyBounds());
}

export interface ColorUsage {
  color: string;
  stroke: boolean;
  fill: boolean;
}

/** Distinct colours in the design, in first-seen order. */
export function colorUsage(objects: SceneObject[]): ColorUsage[] {
  const map = new Map<string, ColorUsage>();
  const touch = (color: string, key: "stroke" | "fill") => {
    const u = map.get(color) ?? { color, stroke: false, fill: false };
    u[key] = true;
    map.set(color, u);
  };
  for (const o of objects) {
    if (o.kind !== "vector") continue;
    for (const s of o.shapes) {
      if (s.stroke) touch(s.stroke, "stroke");
      if (s.fill) touch(s.fill, "fill");
    }
  }
  return [...map.values()];
}

export function isOffBed(obj: SceneObject, bedW: number, bedH: number, eps = 1e-6): boolean {
  const b = objectBounds(obj);
  return b.minX < -eps || b.minY < -eps || b.maxX > bedW + eps || b.maxY > bedH + eps;
}
