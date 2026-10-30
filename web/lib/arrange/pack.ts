/**
 * Auto-arrange: fit designs inside the material outline.
 *
 * Designs are packed by their bounding boxes (MaxRects, best-short-side-fit, optionally turned
 * 90° when it won't fit upright). True-shape nesting would fit more, but boxes are predictable
 * and fast, and each design stays one movable piece. Loose top-level objects that sit inside
 * another one's box (a part drawn as several shapes: an outline plus its holes or engraving) are
 * grouped with it first so they move together; designs that merely overlap stay separate.
 */
import { compose, isEmptyBounds, rotate, translate, type Bounds } from "../geometry";
import { newId, objectBounds, type SceneObject, type Sheet } from "../scene";
import { makeGroup } from "../sceneTree";

export interface PackItem {
  id: string;
  width: number;
  height: number;
}

export interface Placement {
  id: string;
  /** Top-left of the (possibly turned) box, relative to the area's top-left. */
  x: number;
  y: number;
  rotated: boolean;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const contains = (a: Rect, b: Rect) => b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;

/** Free space left after cutting `used` out of `free` (up to four maximal rectangles). */
function split(free: Rect, used: Rect): Rect[] {
  if (!overlaps(free, used)) return [free];
  const out: Rect[] = [];
  if (used.x > free.x) out.push({ x: free.x, y: free.y, w: used.x - free.x, h: free.h });
  if (used.x + used.w < free.x + free.w) out.push({ x: used.x + used.w, y: free.y, w: free.x + free.w - used.x - used.w, h: free.h });
  if (used.y > free.y) out.push({ x: free.x, y: free.y, w: free.w, h: used.y - free.y });
  if (used.y + used.h < free.y + free.h) out.push({ x: free.x, y: used.y + used.h, w: free.w, h: free.y + free.h - used.y - used.h });
  return out;
}

/**
 * Pack boxes into an area `width` × `height` with `spacing` between boxes (none at the area's
 * edges: pass an area already inset by the margin). Biggest first; each goes where it leaves the
 * least leftover along its shorter side, which keeps rows tidy. A box is only turned when it
 * fits nowhere upright (students don't expect their text sideways).
 */
export function packRects(items: PackItem[], width: number, height: number, opts: { spacing?: number; allowRotate?: boolean } = {}) {
  const gap = Math.max(0, opts.spacing ?? 0);
  // Every box carries the gap on its right/bottom; the area gets the same so boxes can touch its far edges.
  let free: Rect[] = [{ x: 0, y: 0, w: width + gap, h: height + gap }];
  const placed: Placement[] = [];
  const unplaced: string[] = [];
  const order = [...items].sort((a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height) || b.width * b.height - a.width * a.height);
  for (const it of order) {
    let best: { rect: Rect; rotated: boolean; score: [number, number] } | null = null;
    const tries = opts.allowRotate && Math.abs(it.width - it.height) > 1e-6 ? [false, true] : [false];
    for (const rotated of tries) {
      if (rotated && best) break;
      const w = (rotated ? it.height : it.width) + gap;
      const h = (rotated ? it.width : it.height) + gap;
      for (const f of free) {
        if (w > f.w + 1e-9 || h > f.h + 1e-9) continue;
        const short = Math.min(f.w - w, f.h - h);
        const long = Math.max(f.w - w, f.h - h);
        // Ties: prefer higher, then further left, so the layout fills from the top-left corner.
        const score: [number, number] = [short, f.y * 1e-6 + f.x * 1e-9 + long * 1e-12];
        if (!best || score[0] < best.score[0] - 1e-9 || (Math.abs(score[0] - best.score[0]) <= 1e-9 && score[1] < best.score[1])) {
          best = { rect: { x: f.x, y: f.y, w, h }, rotated, score };
        }
      }
    }
    if (!best) {
      unplaced.push(it.id);
      continue;
    }
    const used = best.rect;
    free = free.flatMap((f) => split(f, used));
    free = free.filter((f, i) => f.w > 1e-9 && f.h > 1e-9 && !free.some((g, j) => j !== i && contains(g, f) && (!contains(f, g) || j < i)));
    placed.push({ id: it.id, x: used.x, y: used.y, rotated: best.rotated });
  }
  return { placed, unplaced };
}

/** Union-find clusters of objects whose boxes sit inside another's (within 0.01 mm). */
export function nestedClusters(objs: SceneObject[], bounds: Bounds[]): SceneObject[][] {
  const parent = objs.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < objs.length; i++) {
    for (let j = i + 1; j < objs.length; j++) {
      const a = bounds[i];
      const b = bounds[j];
      const inside = (p: Bounds, q: Bounds) => p.minX >= q.minX - 0.01 && p.minY >= q.minY - 0.01 && p.maxX <= q.maxX + 0.01 && p.maxY <= q.maxY + 0.01;
      if (inside(a, b) || inside(b, a)) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, SceneObject[]>();
  objs.forEach((o, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), o]));
  return [...groups.values()];
}

export interface ArrangeResult {
  /** The arranged objects (clusters grouped), in their original stacking order. */
  objects: SceneObject[];
  /** Ids of the arranged pieces (for selecting them). */
  ids: string[];
  /** Pieces that didn't fit (left where they were). */
  unplaced: number;
  /** How many loose shapes were grouped into parts. */
  grouped: number;
}

/**
 * Arrange top-level objects inside the sheet: group overlapping loose shapes into parts, pack
 * the parts' boxes, then move (and turn) each part into its slot. `all` are the top-level
 * objects (bed coordinates); `only` limits it to some of them. Anything that doesn't fit stays put.
 */
export function arrangeInSheet(
  all: SceneObject[],
  sheet: Sheet,
  opts: { spacing: number; margin: number; allowRotate: boolean; only?: Set<string>; idGen?: () => string },
): ArrangeResult {
  const idGen = opts.idGen ?? newId;
  const usable = all.filter((o) => (!opts.only || opts.only.has(o.id)) && !isEmptyBounds(objectBounds(o)));
  const clusters = nestedClusters(usable, usable.map((o) => objectBounds(o)));
  let grouped = 0;
  let partNo = 0;
  const pieces = clusters.map((c) => {
    if (c.length === 1) return c[0];
    grouped += c.length;
    return makeGroup(c, `Part ${++partNo}`, idGen());
  });
  const boxes = pieces.map((p) => objectBounds(p));
  const inner = { x: sheet.x + opts.margin, y: sheet.y + opts.margin, w: sheet.width - 2 * opts.margin, h: sheet.height - 2 * opts.margin };
  const { placed, unplaced } = packRects(
    pieces.map((p, i) => ({ id: p.id, width: boxes[i].maxX - boxes[i].minX, height: boxes[i].maxY - boxes[i].minY })),
    Math.max(0, inner.w),
    Math.max(0, inner.h),
    { spacing: opts.spacing, allowRotate: opts.allowRotate },
  );
  const where = new Map(placed.map((p) => [p.id, p]));
  const moved = pieces.map((p, i) => {
    const slot = where.get(p.id);
    if (!slot) return p;
    const b = boxes[i];
    // Turn about the box centre, then put the turned box's top-left in the slot.
    const turn = slot.rotated ? rotate(90, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2) : translate(0, 0);
    const turned = { ...p, matrix: compose(turn, p.matrix) };
    const tb = objectBounds(turned);
    return { ...turned, matrix: compose(translate(inner.x + slot.x - tb.minX, inner.y + slot.y - tb.minY), turned.matrix) };
  });
  // Keep the stacking order of the originals: a cluster takes its first member's place.
  const pieceOf = new Map<string, SceneObject>();
  clusters.forEach((c, i) => c.forEach((o) => pieceOf.set(o.id, moved[i])));
  const seen = new Set<string>();
  const objects: SceneObject[] = [];
  for (const o of all) {
    const piece = pieceOf.get(o.id) ?? o;
    if (seen.has(piece.id)) continue;
    seen.add(piece.id);
    objects.push(piece);
  }
  return { objects, ids: moved.map((p) => p.id), unplaced: unplaced.length, grouped };
}
