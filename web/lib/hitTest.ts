/**
 * What's under the pointer, judged by the drawing rather than the bounding box: a shape is hit
 * on its lines (within a tolerance) or inside its fill, an image anywhere on it. So a small
 * square inside a big one can be clicked, and a thin line doesn't need pixel-perfect aim.
 */
import { apply, boundsOfBox, invert, type Mat, type Pt } from "./geometry";
import { leaves, type SceneObject } from "./scene";

function segDist2(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  const ex = a[0] + t * dx - p[0];
  const ey = a[1] + t * dy - p[1];
  return ex * ex + ey * ey;
}

/** Even-odd, like the job format fills. */
function insideEvenOdd(p: Pt, rings: Pt[][]): boolean {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

/** True if bed point `p` touches `obj` drawn with world matrix `world`; `tol` in bed mm. */
export function hitsObject(obj: SceneObject, world: Mat, p: Pt, tol: number): boolean {
  const b = boundsOfBox(world, obj.width, obj.height);
  if (p[0] < b.minX - tol || p[0] > b.maxX + tol || p[1] < b.minY - tol || p[1] > b.maxY + tol) return false;
  const tol2 = tol * tol;
  for (const { obj: leaf, world: m } of leaves([{ ...obj, matrix: world }])) {
    if (leaf.kind === "image") {
      const [x, y] = apply(invert(m), p);
      if (x >= 0 && y >= 0 && x <= leaf.width && y <= leaf.height) return true;
      continue;
    }
    for (const shape of leaf.shapes) {
      const rings = shape.paths.map((path) => path.points.map((q) => apply(m, q)));
      for (let r = 0; r < rings.length; r++) {
        const pts = rings[r];
        if (pts.length === 1 && segDist2(p, pts[0], pts[0]) <= tol2) return true;
        for (let i = 1; i < pts.length; i++) if (segDist2(p, pts[i - 1], pts[i]) <= tol2) return true;
        if (shape.paths[r].closed && pts.length > 2 && segDist2(p, pts[pts.length - 1], pts[0]) <= tol2) return true;
      }
      if (shape.fill && insideEvenOdd(p, rings)) return true;
    }
  }
  return false;
}
