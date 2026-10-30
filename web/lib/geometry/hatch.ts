/**
 * Line fill ("hatch") for filled shapes: parallel lines `spacing` mm apart at `angle` degrees,
 * clipped to each polygon with the even-odd rule, so holes stay empty. Burned as vector lines,
 * which is much faster than a raster for large, simple shapes.
 */
import { apply, rotate, type Pt } from "./matrix";
import { closeRing } from "./polyline";

export type FillStyle = "raster" | "lines" | "crosshatch";

export const DEFAULT_HATCH_SPACING = 0.3;
export const DEFAULT_HATCH_ANGLE = 0;
/** Never hatch finer than this (mm): it would only burn the same spot twice and take ages. */
export const MIN_HATCH_SPACING = 0.05;

type Edge = [Pt, Pt];

function edgesOf(rings: Pt[][]): Edge[] {
  const out: Edge[] = [];
  for (const r of rings) {
    const loop = closeRing(r);
    for (let i = 1; i < loop.length; i++) out.push([loop[i - 1], loop[i]]);
  }
  return out;
}

/**
 * Horizontal fill lines for one polygon (already in the hatch frame). Lines sit on a global grid
 * at (k + ½)·spacing so neighbouring shapes' lines line up, and alternate direction row by row
 * (boustrophedon) to keep laser-off travel short.
 */
function horizontalHatch(rings: Pt[][], spacing: number): Pt[][] {
  const edges = edgesOf(rings);
  if (!edges.length) return [];
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [a, b] of edges) {
    minY = Math.min(minY, a[1], b[1]);
    maxY = Math.max(maxY, a[1], b[1]);
  }
  const out: Pt[][] = [];
  let row = 0;
  for (let k = Math.ceil(minY / spacing - 0.5); (k + 0.5) * spacing <= maxY; k++) {
    const y = (k + 0.5) * spacing;
    const xs: number[] = [];
    // Half-open rule: a vertex exactly on the line is counted once, so pairs stay matched.
    for (const [a, b] of edges) {
      if (a[1] <= y !== b[1] <= y) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    const segs: Pt[][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > 1e-9) segs.push([[xs[i], y], [xs[i + 1], y]]);
    if (!segs.length) continue;
    out.push(...(row++ % 2 === 0 ? segs : segs.reverse().map((s) => [s[1], s[0]])));
  }
  return out;
}

/** Fill lines for one even-odd polygon at `angle` degrees (0 = along x, clockwise on screen). */
export function hatchPolygon(rings: Pt[][], spacing: number, angle: number): Pt[][] {
  const toFrame = rotate(-angle);
  const toWorld = rotate(angle);
  const framed = rings.map((r) => r.map((p) => apply(toFrame, p)));
  return horizontalHatch(framed, spacing).map((line) => line.map((p) => apply(toWorld, p)));
}

/** Lines (or crosshatch: lines plus a second set at angle + 90°) for every polygon, shape by shape. */
export function hatchPolygons(polygons: Pt[][][], style: Exclude<FillStyle, "raster">, spacing: number, angle: number): Pt[][] {
  const s = Math.max(MIN_HATCH_SPACING, spacing);
  const angles = style === "crosshatch" ? [angle, angle + 90] : [angle];
  return polygons.flatMap((poly) => angles.flatMap((a) => hatchPolygon(poly, s, a)));
}
