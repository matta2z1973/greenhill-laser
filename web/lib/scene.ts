/**
 * The editable design ("scene"). Every object keeps its geometry in its own local mm space
 * (a box from (0,0) to (width,height)) plus one affine `matrix` that maps local → parent
 * (the bed for top-level objects, the group's local space for group children).
 * Move/rotate/scale only ever change matrices, so geometry is never re-sampled.
 */
import {
  apply,
  boundsOfBox,
  emptyBounds,
  extendBounds,
  IDENTITY,
  multiply,
  unionBounds,
  type Bounds,
  type FillStyle,
  type Mat,
  type Polyline,
  type TabOptions,
} from "./geometry";
import type { PhotoOptions, RasterDirection } from "./image/photo";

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
  /** Local → parent space. */
  matrix: Mat;
}

/** What the text tool was given, kept on its object so the words can be edited later. */
export interface TextSpec {
  /** May contain newlines. */
  text: string;
  /** An id from lib/text/fonts FONTS. */
  fontId: string;
  /** Height of a capital letter (H) in mm: "letters about 20 mm tall". */
  sizeMm: number;
  align: "left" | "center" | "right";
  /** Multiplier on the font's normal line height. */
  lineSpacing: number;
  /** Extra mm added between letters (negative squeezes them). */
  letterSpacing: number;
  /** "#RRGGBB" */
  color: string;
}

export interface VectorObject extends BaseObject {
  kind: "vector";
  shapes: VectorShape[];
  /**
   * Set on objects made by the text tool. Only a recipe for re-editing: `shapes` stay the
   * truth for drawing and the job, so transforms and older code can ignore it.
   */
  text?: TextSpec;
}

export interface ImageObject extends BaseObject {
  kind: "image";
  /** data: URL of the original bitmap (stretched to fill the local box). */
  src: string;
  pxWidth: number;
  pxHeight: number;
}

/** Objects grouped together; children's matrices map into the group's local box. */
export interface GroupObject extends BaseObject {
  kind: "group";
  children: SceneObject[];
}

export type LeafObject = VectorObject | ImageObject;
export type SceneObject = LeafObject | GroupObject;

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
  // Raster ("engrave") options — optional so older scenes load unchanged; absent = default.
  /** Lines run along x ("horizontal", default) or along y ("vertical"). */
  direction?: RasterDirection;
  /** true (default): alternate lines go opposite ways. false: one direction, cleanest edges. */
  bidirectional?: boolean;
  /** Image rows only: dithering, brightness/contrast, invert (baked into the PNG). */
  photo?: Partial<PhotoOptions>;
  // Cut options — optional; absent / 0 = off.
  /** Beam width (mm). Closed outlines are offset outward by kerf/2 (holes inward). */
  kerf?: number;
  /** Uncut bridges on each closed outline: `count` gaps of `width` mm. */
  tabs?: TabOptions;
  // Engrave options for colour (vector) rows.
  /** "raster" (default): scanned fill. "lines" / "crosshatch": burned as vector fill lines. */
  fillStyle?: FillStyle;
  /** Distance between fill lines (mm), default 0.3. */
  hatchSpacing?: number;
  /** Fill line angle in degrees (0 = along x, clockwise on screen), default 0. */
  hatchAngle?: number;
}

/** Where the material sits on the bed, mm (top-left + size). */
export interface Sheet {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const SCENE_VERSION = 2;

export interface Scene {
  format: "greenhill-scene";
  /** 2 added group objects. v1 scenes (no groups) load unchanged apart from the number. */
  version: 2;
  id: string;
  name: string;
  materialId: string;
  objects: SceneObject[];
  operations: OperationRow[];
  /** Once the student drags rows, we stop auto-sorting engrave → score → cut. */
  manualOrder: boolean;
  /** The material outline (a guide on the bed, never cut); absent = none drawn. */
  sheet?: Sheet;
  updatedAt?: string;
}

export function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function emptyScene(materialId: string): Scene {
  return {
    format: "greenhill-scene",
    version: SCENE_VERSION,
    id: newId(),
    name: "Untitled design",
    materialId,
    objects: [],
    operations: [],
    manualOrder: false,
  };
}

/** Accepts saved v1 and v2 scenes and returns a v2 scene (or null if it isn't one). */
export function migrateScene(v: unknown): Scene | null {
  const s = v as { format?: string; version?: number; objects?: unknown };
  if (!s || s.format !== "greenhill-scene" || !Array.isArray(s.objects)) return null;
  if (s.version === 1 || s.version === 2) return { ...(s as Scene), version: SCENE_VERSION };
  return null;
}

/** A leaf with its full world (bed) matrix. */
export interface LeafRef {
  obj: LeafObject;
  world: Mat;
}

/** Every vector/image leaf in drawing order, with group matrices composed in. */
export function leaves(objects: SceneObject[], parent: Mat = IDENTITY, out: LeafRef[] = []): LeafRef[] {
  for (const o of objects) {
    const world = multiply(parent, o.matrix);
    if (o.kind === "group") leaves(o.children, world, out);
    else out.push({ obj: o, world });
  }
  return out;
}

/** Find an object anywhere in the tree. */
export function findById(objects: SceneObject[], id: string): SceneObject | undefined {
  for (const o of objects) {
    if (o.id === id) return o;
    if (o.kind === "group") {
      const hit = findById(o.children, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/**
 * Exact axis-aligned bounds in the parent's space (transforms every vertex, so rotated
 * circles stay tight). `parent` maps the object's parent space onward (e.g. to the bed).
 */
export function objectBounds(obj: SceneObject, parent: Mat = IDENTITY): Bounds {
  const m = multiply(parent, obj.matrix);
  if (obj.kind === "image") return boundsOfBox(m, obj.width, obj.height);
  if (obj.kind === "group") {
    const b = obj.children.map((c) => objectBounds(c, m)).reduce(unionBounds, emptyBounds());
    return b.maxX >= b.minX ? b : boundsOfBox(m, obj.width, obj.height);
  }
  const b = emptyBounds();
  for (const s of obj.shapes) for (const p of s.paths) for (const pt of p.points) extendBounds(b, apply(m, pt));
  return b.maxX >= b.minX ? b : boundsOfBox(m, obj.width, obj.height);
}

export function objectsBounds(objs: SceneObject[], parent: Mat = IDENTITY): Bounds {
  return objs.map((o) => objectBounds(o, parent)).reduce(unionBounds, emptyBounds());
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
  for (const { obj } of leaves(objects)) {
    if (obj.kind !== "vector") continue;
    for (const s of obj.shapes) {
      if (s.stroke) touch(s.stroke, "stroke");
      if (s.fill) touch(s.fill, "fill");
    }
  }
  return [...map.values()];
}

export function isOffBed(obj: SceneObject, bedW: number, bedH: number, parent: Mat = IDENTITY, eps = 1e-6): boolean {
  const b = objectBounds(obj, parent);
  return b.minX < -eps || b.minY < -eps || b.maxX > bedW + eps || b.maxY > bedH + eps;
}
