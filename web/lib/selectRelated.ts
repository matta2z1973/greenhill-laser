/**
 * "Select all connected" and "Select all of same path" for the right-click menu. Both work on
 * the objects at the current level (inside a group when one is open) and add to the seeds.
 */
import { apply, type Mat, type Pt } from "./geometry";
import { colorsIn } from "./operations";
import { leaves, type SceneObject } from "./scene";

/** Lines closer than this (mm) count as touching: shapes drawn to meet rarely meet exactly. */
export const TOUCH_TOL = 0.05;

type Seg = [Pt, Pt];
interface Box { minX: number; minY: number; maxX: number; maxY: number }
interface Area { rings: Pt[][]; box: Box }
interface Geo { segs: Seg[]; areas: Area[]; box: Box }

const boxOf = (pts: Pt[]): Box => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
};
const overlaps = (a: Box, b: Box, tol: number) =>
  a.minX - tol <= b.maxX && b.minX - tol <= a.maxX && a.minY - tol <= b.maxY && b.minY - tol <= a.maxY;

/** An object's lines and filled areas in bed mm. Images are a filled rectangle. */
function geometry(obj: SceneObject, parentWorld: Mat): Geo {
  const segs: Seg[] = [];
  const areas: Area[] = [];
  for (const { obj: leaf, world } of leaves([obj], parentWorld)) {
    if (leaf.kind === "image") {
      const ring: Pt[] = [[0, 0], [leaf.width, 0], [leaf.width, leaf.height], [0, leaf.height]].map((q) => apply(world, q as Pt));
      for (let i = 0; i < 4; i++) segs.push([ring[i], ring[(i + 1) % 4]]);
      areas.push({ rings: [ring], box: boxOf(ring) });
      continue;
    }
    for (const shape of leaf.shapes) {
      const rings: Pt[][] = [];
      for (const path of shape.paths) {
        const pts = path.points.map((q) => apply(world, q));
        if (pts.length === 1) segs.push([pts[0], pts[0]]);
        for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1], pts[i]]);
        if (path.closed && pts.length > 2) segs.push([pts[pts.length - 1], pts[0]]);
        rings.push(pts);
      }
      if (shape.fill && rings.length) areas.push({ rings, box: boxOf(rings.flat()) });
    }
  }
  return { segs, areas, box: boxOf(segs.flat()) };
}

function cross(o: Pt, a: Pt, b: Pt) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}
function pointSegDist2(p: Pt, a: Pt, b: Pt) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  const ex = a[0] + t * dx - p[0], ey = a[1] + t * dy - p[1];
  return ex * ex + ey * ey;
}
/** Do two segments cross, or come within `tol`? */
function segsTouch(s: Seg, t: Seg, tol: number) {
  const [a, b] = s, [c, d] = t;
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const tol2 = tol * tol;
  return pointSegDist2(a, c, d) <= tol2 || pointSegDist2(b, c, d) <= tol2 || pointSegDist2(c, a, b) <= tol2 || pointSegDist2(d, a, b) <= tol2;
}
function insideEvenOdd(p: Pt, rings: Pt[][]) {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

/** Segments bucketed on a grid, so big drawings (text, traced images) stay quick. */
class SegGrid {
  private cells = new Map<string, Seg[]>();
  constructor(segs: Seg[], private size: number) {
    for (const s of segs) for (const k of this.keys(s, 0)) {
      const list = this.cells.get(k);
      if (list) list.push(s);
      else this.cells.set(k, [s]);
    }
  }
  keys([a, b]: Seg, tol: number): string[] {
    const z = this.size;
    const x0 = Math.floor((Math.min(a[0], b[0]) - tol) / z), x1 = Math.floor((Math.max(a[0], b[0]) + tol) / z);
    const y0 = Math.floor((Math.min(a[1], b[1]) - tol) / z), y1 = Math.floor((Math.max(a[1], b[1]) + tol) / z);
    const out: string[] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${x},${y}`);
    return out;
  }
  near(s: Seg, tol: number): Seg[] {
    const out = new Set<Seg>();
    for (const k of this.keys(s, tol)) for (const t of this.cells.get(k) ?? []) out.add(t);
    return [...out];
  }
}

/** Lines that cross or meet, or one drawing overlapping the other's filled area. */
export function touches(a: Geo, b: Geo, tol = TOUCH_TOL): boolean {
  if (!overlaps(a.box, b.box, tol)) return false;
  const [small, big] = a.segs.length <= b.segs.length ? [a, b] : [b, a];
  if (small.segs.length && big.segs.length) {
    const span = Math.max(big.box.maxX - big.box.minX, big.box.maxY - big.box.minY, tol);
    const grid = new SegGrid(big.segs, Math.max(span / Math.sqrt(big.segs.length), tol * 4));
    for (const s of small.segs) {
      const sb = boxOf(s);
      if (!overlaps(sb, big.box, tol)) continue;
      for (const t of grid.near(s, tol)) if (segsTouch(s, t, tol)) return true;
    }
  }
  // no lines meet: still touching if one sits on the other's filled area or image
  const onArea = (pts: Seg[], areas: Area[]) =>
    areas.some((ar) => pts.some(([p]) => p[0] >= ar.box.minX && p[0] <= ar.box.maxX && p[1] >= ar.box.minY && p[1] <= ar.box.maxY && insideEvenOdd(p, ar.rings)));
  return onArea(a.segs, b.areas) || onArea(b.segs, a.areas);
}

/**
 * The seeds plus everything touching them, and everything touching those, and so on: a whole
 * connected cluster, like parts drawn edge to edge.
 */
export function connectedIds(children: SceneObject[], parentWorld: Mat, seeds: string[], tol = TOUCH_TOL): string[] {
  const geos = new Map(children.map((c) => [c.id, geometry(c, parentWorld)] as const));
  const picked = new Set(seeds.filter((id) => geos.has(id)));
  const todo = [...picked];
  while (todo.length) {
    const g = geos.get(todo.pop()!)!;
    for (const c of children) {
      if (picked.has(c.id)) continue;
      if (touches(g, geos.get(c.id)!, tol)) {
        picked.add(c.id);
        todo.push(c.id);
      }
    }
  }
  return children.filter((c) => picked.has(c.id)).map((c) => c.id);
}

/**
 * The seeds plus every object drawn in one of their colors: the same laser step ("path").
 * An image is its own step, so it only brings itself.
 */
export function sameColorIds(children: SceneObject[], seeds: string[]): string[] {
  const seedSet = new Set(seeds);
  const colors = new Set(colorsIn(children.filter((c) => seedSet.has(c.id))));
  return children.filter((c) => seedSet.has(c.id) || colorsIn([c]).some((k) => colors.has(k))).map((c) => c.id);
}
