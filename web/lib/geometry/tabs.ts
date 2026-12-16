/**
 * Holding tabs: small uncut bridges that keep a cut part attached to the sheet.
 *
 * Tabs go on outlines only. A hole's scrap is meant to drop out, and a tab there would leave it
 * stuck to the part for the student to snap off. Loops shorter than MIN_LENGTH_FACTOR × the total
 * gap length are left whole (a tiny part with tabs would be mostly gap).
 */
import type { Pt } from "./matrix";
import { closeRing, dist } from "./polyline";

export interface TabOptions {
  /** Gaps per loop. */
  count: number;
  /** Length of each gap along the loop (mm). */
  width: number;
}

export const MIN_LENGTH_FACTOR = 4;

export const tabsActive = (t: TabOptions | undefined): t is TabOptions =>
  !!t && Number.isFinite(t.count) && Number.isFinite(t.width) && Math.floor(t.count) >= 1 && t.width > 0;

/** Cumulative length at each vertex. */
function cumulative(pts: Pt[]): number[] {
  const out = [0];
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + dist(pts[i - 1], pts[i]));
  return out;
}

/** The part of a polyline between arc lengths a < b (both within [0, total]). */
function slice(pts: Pt[], cum: number[], a: number, b: number): Pt[] {
  const at = (s: number, i: number): Pt => {
    const seg = cum[i + 1] - cum[i];
    const t = seg > 0 ? (s - cum[i]) / seg : 0;
    return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
  };
  let i = 0;
  while (i < pts.length - 2 && cum[i + 1] <= a) i++;
  const out: Pt[] = [at(a, i)];
  while (i < pts.length - 2 && cum[i + 1] < b) out.push(pts[++i]);
  out.push(at(b, i));
  return out;
}

/**
 * A closed loop split into `count` open pieces separated by evenly spaced gaps of `width` mm.
 * Returns the loop unchanged (as the only element) when it's too short for tabs.
 */
export function loopWithTabs(ring: Pt[], tabs: TabOptions): Pt[][] {
  const loop = closeRing(ring);
  const cum = cumulative(loop);
  const total = cum[cum.length - 1];
  const count = Math.floor(tabs.count);
  if (!tabsActive(tabs) || total < MIN_LENGTH_FACTOR * count * tabs.width) return [loop];
  // Walk the loop twice so a piece can run past the start point without special cases.
  const twice = [...loop, ...loop.slice(1)];
  const cum2 = cumulative(twice);
  const step = total / count;
  const pieces: Pt[][] = [];
  for (let i = 0; i < count; i++) {
    // Gap i is centred at (i + ½)·step; piece i runs from the end of gap i to the start of gap i+1.
    const a = (i + 0.5) * step + tabs.width / 2;
    pieces.push(slice(twice, cum2, a, a + step - tabs.width));
  }
  return pieces;
}

/** Even-odd point-in-ring test (ray along +x). */
function inside(p: Pt, ring: Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

const ON_EDGE = 1e-6; // mm

function onEdge(p: Pt, ring: Pt[]): boolean {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j];
    const dx = ring[i][0] - ax;
    const dy = ring[i][1] - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0;
    if (Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy) <= ON_EDGE) return true;
  }
  return false;
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function boxOf(ring: Pt[]): Box {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of ring) {
    b.minX = Math.min(b.minX, x);
    b.minY = Math.min(b.minY, y);
    b.maxX = Math.max(b.maxX, x);
    b.maxY = Math.max(b.maxY, y);
  }
  return b;
}

/**
 * Is ring `a` inside ring `b`? Decided by a majority of a's corners, ignoring corners that sit
 * on b's line, so parts that share an edge or touch at a corner don't count as nested.
 */
function ringInside(a: Pt[], ab: Box, b: Pt[], bb: Box): boolean {
  if (ab.minX < bb.minX - ON_EDGE || ab.maxX > bb.maxX + ON_EDGE || ab.minY < bb.minY - ON_EDGE || ab.maxY > bb.maxY + ON_EDGE) return false;
  let votes = 0;
  for (const p of a) {
    if (onEdge(p, b)) continue;
    votes += inside(p, b) ? 1 : -1;
  }
  return votes > 0;
}

/**
 * For each ring: is it a hole (inside an odd number of the others)? Works across separately drawn
 * shapes too, so a circle drawn on top of a square counts as a hole in it, and a part cut out of
 * that hole counts as an outline again.
 */
export function holeFlags(rings: Pt[][]): boolean[] {
  const boxes = rings.map(boxOf);
  return rings.map((r, i) => {
    if (!r.length) return false;
    let depth = 0;
    for (let j = 0; j < rings.length; j++) if (j !== i && rings[j].length >= 3 && ringInside(r, boxes[i], rings[j], boxes[j])) depth++;
    return depth % 2 === 1;
  });
}

/** Tabs on every outline of one shape's ring set; holes are returned whole. */
export function ringSetWithTabs(rings: Pt[][], tabs: TabOptions): Pt[][] {
  const holes = holeFlags(rings);
  return rings.flatMap((r, i) => (holes[i] ? [closeRing(r)] : loopWithTabs(r, tabs)));
}
