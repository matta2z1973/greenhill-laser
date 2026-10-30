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

/** For each ring of an even-odd set: is it a hole (inside an odd number of the others)? */
export function holeFlags(rings: Pt[][]): boolean[] {
  return rings.map((r, i) => rings.reduce((n, other, j) => (j !== i && r.length && inside(r[0], other) ? n + 1 : n), 0) % 2 === 1);
}

/** Tabs on every outline of one shape's ring set; holes are returned whole. */
export function ringSetWithTabs(rings: Pt[][], tabs: TabOptions): Pt[][] {
  const holes = holeFlags(rings);
  return rings.flatMap((r, i) => (holes[i] ? [closeRing(r)] : loopWithTabs(r, tabs)));
}
