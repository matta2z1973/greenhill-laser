/**
 * Scene + operations → `greenhill-job` v1. Every object's full matrix (move, rotate, scale,
 * skew, flip) is applied to its polylines here, so the agent receives final bed coordinates.
 */
import { apply, axisScales, boundsOfBox, closeRing, roundMm, roundPt, type Mat, type Pt } from "../geometry";
import { rowLabel, OPERATION_LABEL } from "../operations";
import { leaves, type ImageObject, type OperationRow, type Scene, type SceneObject } from "../scene";
import { isDefaultPhoto, photoOf, rasterGrid, type PhotoOptions, type RasterDirection } from "../image/photo";
import type { EngraveFillPass, EngraveImagePass, GreenhillJob, JobImage, JobPt, Pass, RasterOptions, VectorPass } from "./types";

export interface BakeRequest {
  object: ImageObject;
  /** Target axis-aligned box on the bed (mm). */
  box: { x: number; y: number; width: number; height: number };
  /** Output resolution. */
  pxPerMm: number;
  /**
   * Exact output size in pixels (overrides pxPerMm). Set for dithered photos: it is the agent's
   * raster grid, so its resize is a no-op and the dots aren't resampled away.
   */
  pixels?: { width: number; height: number };
  /** Photo adjustments to bake in; absent when they are all at their defaults. */
  photo?: PhotoOptions;
}

/** Renders the transformed bitmap into an axis-aligned PNG (white background) → data URL. */
export type ImageBaker = (req: BakeRequest) => Promise<string>;

export interface BuildOptions {
  bakeImage?: ImageBaker;
  airAssist?: boolean;
}

/** Never send more pixels than the machine can use: 2 samples per raster line is plenty. */
const MAX_BAKE_SIDE = 8000;

const toJob = (m: Mat, pts: Pt[]): JobPt[] => pts.map((p) => roundPt(apply(m, p)));

function vectorPolylines(objects: SceneObject[], color: string): JobPt[][] {
  const out: JobPt[][] = [];
  for (const { obj: o, world } of leaves(objects)) {
    if (o.kind !== "vector") continue;
    for (const s of o.shapes) {
      if (s.stroke !== color && s.fill !== color) continue;
      for (const p of s.paths) {
        const pts = toJob(world, p.points);
        if (pts.length >= 2) out.push(p.closed ? closeRing(pts) : pts);
      }
    }
  }
  return out;
}

/**
 * Filled shapes: one polygon per shape (its subpaths are the rings, even-odd). A shape whose
 * *fill* is this colour uses every subpath (open ones close implicitly, as in SVG); a shape that
 * only *strokes* this colour contributes just its closed outlines.
 */
function fillPolygons(objects: SceneObject[], color: string): JobPt[][][] {
  const out: JobPt[][][] = [];
  for (const { obj: o, world } of leaves(objects)) {
    if (o.kind !== "vector") continue;
    for (const s of o.shapes) {
      const byFill = s.fill === color;
      if (!byFill && s.stroke !== color) continue;
      const rings = s.paths
        .filter((p) => byFill || p.closed)
        .map((p) => closeRing(toJob(world, p.points)))
        .filter((r) => r.length >= 4); // ≥ 3 distinct corners + closing point
      if (rings.length) out.push(rings);
    }
  }
  return out;
}

/** Where an image lands on the bed and how finely to bake it. */
export function imagePlan(
  obj: ImageObject,
  pxsize: number,
  raster: { direction?: RasterDirection; photo?: Partial<PhotoOptions> } = {},
): Omit<BakeRequest, "object"> {
  const b = boundsOfBox(obj.matrix, obj.width, obj.height);
  const box = {
    x: roundMm(b.minX),
    y: roundMm(b.minY),
    width: roundMm(b.maxX - b.minX),
    height: roundMm(b.maxY - b.minY),
  };
  const { sx, sy } = axisScales(obj.matrix);
  // Source density along each local axis (px per mm on the bed).
  const density = Math.max(obj.pxWidth / (sx * obj.width), obj.pxHeight / (sy * obj.height));
  let pxPerMm = Math.min(density, 2 / pxsize);
  const longest = Math.max(box.width, box.height) * pxPerMm;
  if (longest > MAX_BAKE_SIDE) pxPerMm *= MAX_BAKE_SIDE / longest;
  if (isDefaultPhoto(raster.photo)) return { box, pxPerMm };
  const photo = photoOf(raster.photo);
  if (photo.mode !== "dither") return { box, pxPerMm, photo };
  // Dither at the agent's own grid; beyond what a browser canvas can hold, fall back to scaling.
  const grid = rasterGrid(box.width, box.height, pxsize, raster.direction);
  return grid.width <= MAX_DITHER_SIDE && grid.height <= MAX_DITHER_SIDE ? { box, pxPerMm, photo, pixels: grid } : { box, pxPerMm, photo };
}

/** Largest canvas side every school browser handles. */
const MAX_DITHER_SIDE = 16000;

/** Raster options as written to the job: only when they differ from the format's defaults. */
export function rasterFields(row: Pick<OperationRow, "direction" | "bidirectional">): RasterOptions {
  return {
    ...(row.direction === "vertical" ? { direction: "vertical" as const } : {}),
    ...(row.bidirectional === false ? { bidirectional: false } : {}),
  };
}

async function defaultBaker(req: BakeRequest): Promise<string> {
  const { bakeImageInBrowser } = await import("./bakeImage");
  return bakeImageInBrowser(req);
}

export async function buildJob(
  scene: Pick<Scene, "name" | "objects">,
  operations: OperationRow[],
  opts: BuildOptions = {},
): Promise<GreenhillJob> {
  const bake = opts.bakeImage ?? defaultBaker;
  const passes: Pass[] = [];

  for (const row of operations) {
    if (row.operation === "ignore") continue;
    const label = `${OPERATION_LABEL[row.operation]} – ${rowLabel(row, scene.objects)}`;
    const common = { speed: row.speed, power: row.power, repeat: row.passes, label };

    if (row.source.kind === "image") {
      const id = row.source.objectId;
      // Images may sit inside groups: bake with the full world matrix.
      const ref = leaves(scene.objects).find((l) => l.obj.id === id && l.obj.kind === "image");
      if (!ref) continue;
      const obj = { ...(ref.obj as ImageObject), matrix: ref.world };
      const plan = imagePlan(obj, row.pxsize, { direction: row.direction, photo: row.photo });
      const image: JobImage = { data: await bake({ object: obj, ...plan }), ...plan.box };
      const pass: EngraveImagePass = { type: "engrave-image", ...common, pxsize: row.pxsize, ...rasterFields(row), images: [image] };
      passes.push(pass);
      continue;
    }

    const color = row.source.color;
    if (row.operation === "engrave") {
      const polygons = fillPolygons(scene.objects, color);
      if (!polygons.length) continue;
      const pass: EngraveFillPass = { type: "engrave-fill", ...common, pxsize: row.pxsize, ...rasterFields(row), polygons };
      passes.push(pass);
    } else {
      const polylines = vectorPolylines(scene.objects, color);
      if (!polylines.length) continue;
      // Cuts free parts, so holes and inner parts go first; scores keep the shortest travel.
      const order = row.operation === "cut" ? { insideFirst: true } : {};
      const pass: VectorPass = { type: row.operation, ...common, ...order, polylines };
      passes.push(pass);
    }
  }

  return {
    format: "greenhill-job",
    version: 1,
    name: scene.name.trim() || "Untitled design",
    airAssist: opts.airAssist ?? true,
    passes,
  };
}
