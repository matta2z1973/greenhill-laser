import { describe, expect, it } from "vitest";
import {
  apply,
  bulgePoints,
  compose,
  flattenCubic,
  invert,
  multiply,
  rotate,
  scale,
  svgArcToCubics,
  flattenSubPath,
  translate,
  type Pt,
} from "@/lib/geometry";

describe("matrix", () => {
  it("applies the right-hand matrix first", () => {
    const m = multiply(translate(10, 0), scale(2)); // scale, then translate
    expect(apply(m, [1, 1])).toEqual([12, 2]);
  });

  it("rotates clockwise on screen (y down) for positive angles", () => {
    const p = apply(rotate(90), [1, 0]);
    expect(p[0]).toBeCloseTo(0, 12);
    expect(p[1]).toBeCloseTo(1, 12);
  });

  it("inverts", () => {
    const m = compose(translate(5, 7), rotate(30), scale(2, 3));
    const p: Pt = [3, -4];
    const back = apply(invert(m), apply(m, p));
    expect(back[0]).toBeCloseTo(3, 10);
    expect(back[1]).toBeCloseTo(-4, 10);
  });
});

describe("flattening", () => {
  it("keeps a cubic within tolerance", () => {
    const p0: Pt = [0, 0], c1: Pt = [0, 100], c2: Pt = [100, 100], p3: Pt = [100, 0];
    const pts: Pt[] = [p0];
    const tol = 0.05;
    flattenCubic(p0, c1, c2, p3, tol, pts);
    // Compare densely sampled true curve points against the polyline.
    const bez = (t: number): Pt => {
      const mt = 1 - t;
      return [3 * mt * t * t * 100 + t ** 3 * 100, 3 * mt * mt * t * 100 + 3 * mt * t * t * 100];
    };
    const distToPolyline = (q: Pt) => {
      let best = Infinity;
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy)));
        best = Math.min(best, Math.hypot(a[0] + t * dx - q[0], a[1] + t * dy - q[1]));
      }
      return best;
    };
    for (let i = 0; i <= 1000; i++) expect(distToPolyline(bez(i / 1000))).toBeLessThanOrEqual(tol);
  });

  it("approximates an SVG arc (semicircle) accurately", () => {
    const segs = svgArcToCubics([0, 0], 10, 10, 0, false, true, [20, 0]);
    const pl = flattenSubPath({ start: [0, 0], segs, closed: false }, 0.01);
    for (const [x, y] of pl.points) expect(Math.abs(Math.hypot(x - 10, y) - 10)).toBeLessThan(0.02);
    // sweep=1 goes clockwise on screen → through negative y (above the chord)
    expect(Math.min(...pl.points.map((p) => p[1]))).toBeCloseTo(-10, 1);
  });

  it("turns a DXF bulge of 1 into a semicircle (CCW in y-up)", () => {
    const pts = bulgePoints([0, 0], [2, 0], 1, 0.001);
    expect(pts[pts.length - 1]).toEqual([2, 0]);
    for (const [x, y] of pts) expect(Math.hypot(x - 1, y)).toBeCloseTo(1, 6);
    // CCW from (0,0) to (2,0) around (1,0) passes below the chord in y-up space
    expect(Math.min(...pts.map((p) => p[1]))).toBeCloseTo(-1, 3);
  });
});
