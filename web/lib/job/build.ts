/**
 * Scene + operations → `greenhill-job` v1. Every object's full matrix (move, rotate, scale,
 * skew, flip) is applied to its polylines here, so the agent receives final bed coordinates.
 */
import {
  apply,
  axisScales,
  boundsOfBox,
  closeRing,
  DEFAULT_HATCH_ANGLE,
  DEFAULT_HATCH_SPACING,
  hatchPolygons,
  holeFlags,
  loopWithTabs,
  roundMm,
  roundPt,
  tabsActive,
  type Mat,
  type Pt,
  type TabOptions,
} from "../geometry";
import { offsetPolygons } from "../geometry/clip";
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

/** Cut-only geometry options; absent when they're all off, so plain rows build as before. */
interface CutGeometry {
  kerf: number;
  tabs?: TabOptions;
}

export function cutGeometry(row: Pick<OperationRow, "operation" | "kerf" | "tabs">): CutGeometry | undefined {
  if (row.operation !== "cut") return undefined;
  // + grows outlines (holes shrink) by kerf/2; − shrinks them (holes grow), for a looser fit
  const kerf = Number.isFinite(row.kerf) && row.kerf !== 0 ? (row.kerf as number) : 0;
  const tabs = tabsActive(row.tabs) ? row.tabs : undefined;
  return kerf || tabs ? { kerf, tabs } : undefined;
}

/**
 * Every closed path of a cut step (bed mm) after kerf and tabs. Holes are found across all of
 * them, however they were drawn: a loop inside an odd number of others is a hole. Kerf moves each
 * line kerf/2 toward the scrap (outlines out, holes in), so parts keep their drawn size; each loop
 * is offset on its own, so overlapping or touching parts keep their own lines. Mitred joins keep
 * corners sharp with few extra points. Tabs go on outlines only.
 */
function cutLoops(rings: Pt[][], geo: CutGeometry): Pt[][] {
  const holes = holeFlags(rings);
  return rings.flatMap((ring, i) => {
    let loops = [closeRing(ring)];
    if (geo.kerf) {
      const grown = offsetPolygons([ring], (holes[i] ? -geo.kerf : geo.kerf) / 2, "miter");
      if (grown.length) loops = grown; // a hole narrower than the beam is cut as drawn
    }
    return geo.tabs && !holes[i] ? loops.flatMap((l) => loopWithTabs(l, geo.tabs!)) : loops;
  });
}

function vectorPolylines(objects: SceneObject[], color: string, geo?: CutGeometry): JobPt[][] {
  const out: JobPt[][] = [];
  const rings: Pt[][] = []; // closed paths of a cut step, compensated together below
  for (const { obj: o, world } of leaves(objects)) {
    if (o.kind !== "vector") continue;
    for (const s of o.shapes) {
      if (s.stroke !== color && s.fill !== color) continue;
      for (const p of s.paths) {
        if (geo && p.closed && p.points.length >= 3) {
          rings.push(p.points.map((pt) => apply(world, pt)));
          continue;
        }
        // Open lines are cut as drawn: they have no inside to compensate or hold.
        const pts = toJob(world, p.points);
        if (pts.length >= 2) out.push(p.closed ? closeRing(pts) : pts);
      }
    }
  }
  if (!geo) return out;
  const loops = cutLoops(rings, geo).filter((l) => l.length >= 2).map((l) => l.map(roundPt));
  return [...loops, ...out];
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

/** Vector fill lines for an engrave row with fillStyle lines/crosshatch. */
function hatchLines(polygons: JobPt[][][], row: Pick<OperationRow, "fillStyle" | "hatchSpacing" | "hatchAngle">): JobPt[][] {
  const spacing = row.hatchSpacing !== undefined && row.hatchSpacing > 0 ? row.hatchSpacing : DEFAULT_HATCH_SPACING;
  const angle = Number.isFinite(row.hatchAngle) ? (row.hatchAngle as number) : DEFAULT_HATCH_ANGLE;
  const style = row.fillStyle === "crosshatch" ? "crosshatch" : "lines";
  return hatchPolygons(polygons, style, spacing, angle)
    .map((l) => l.map(roundPt))
    .filter(([a, b]) => a[0] !== b[0] || a[1] !== b[1]); // too short to survive µm rounding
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
      if (row.fillStyle === "lines" || row.fillStyle === "crosshatch") {
        // Fill lines are plain laser-on vectors: a score pass, which the agent runs as-is.
        const polylines = hatchLines(polygons, row);
        if (!polylines.length) continue;
        const name = row.fillStyle === "lines" ? "Line fill" : "Crosshatch";
        const pass: VectorPass = { type: "score", ...common, label: `${name} – ${rowLabel(row, scene.objects)}`, polylines };
        passes.push(pass);
        continue;
      }
      const pass: EngraveFillPass = { type: "engrave-fill", ...common, pxsize: row.pxsize, ...rasterFields(row), polygons };
      passes.push(pass);
    } else {
      const polylines = vectorPolylines(scene.objects, color, cutGeometry(row));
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
