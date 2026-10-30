/**
 * Node editing: move, add and delete the points of one vector object. Works on the stored
 * (flattened) polylines in the object's local space; curves are many short segments, so
 * "Simplify" thins them first when there are too many points to grab.
 */
import { isClosedPolyline, type Pt } from "../geometry";
import type { VectorObject, VectorShape } from "../scene";
import { vectorFromShapes } from "../sceneTree";

export interface NodeRef {
  shape: number;
  path: number;
  index: number;
}

export interface NodeInfo extends NodeRef {
  pt: Pt;
}

const ringOf = (pts: Pt[]) => (pts.length > 1 && isClosedPolyline(pts) ? pts.slice(0, -1) : pts);

/** Every grabbable point (a closed ring's repeated last point isn't a separate node). */
export function nodeList(obj: VectorObject): NodeInfo[] {
  const out: NodeInfo[] = [];
  obj.shapes.forEach((s, si) =>
    s.paths.forEach((p, pi) => {
      const pts = p.closed ? ringOf(p.points) : p.points;
      pts.forEach((pt, index) => out.push({ shape: si, path: pi, index, pt }));
    }),
  );
  return out;
}

function withPath(obj: VectorObject, ref: Pick<NodeRef, "shape" | "path">, fn: (pts: Pt[], closed: boolean) => Pt[] | null): VectorObject {
  const shapes: VectorShape[] = obj.shapes.map((s, si) => {
    if (si !== ref.shape) return s;
    const paths = s.paths.flatMap((p, pi) => {
      if (pi !== ref.path) return [p];
      const ring = p.closed ? ringOf(p.points) : p.points;
      const next = fn(ring.map((q) => [q[0], q[1]] as Pt), p.closed);
      if (!next) return [];
      return [{ closed: p.closed, points: p.closed ? [...next, next[0]] : next }];
    });
    return { ...s, paths };
  });
  return { ...obj, shapes: shapes.filter((s) => s.paths.length) };
}

export function moveNode(obj: VectorObject, ref: NodeRef, pt: Pt): VectorObject {
  return withPath(obj, ref, (pts) => {
    pts[ref.index] = pt;
    return pts;
  });
}

/** Remove a point; a line left with one point (or a closed shape with two) goes away. */
export function deleteNode(obj: VectorObject, ref: NodeRef): VectorObject {
  return withPath(obj, ref, (pts, closed) => {
    pts.splice(ref.index, 1);
    return pts.length >= (closed ? 3 : 2) ? pts : null;
  });
}

/** Closest point on segment ab to p, and how far along (0..1). */
function project(p: Pt, a: Pt, b: Pt): { pt: Pt; t: number; d: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  const pt: Pt = [a[0] + t * dx, a[1] + t * dy];
  return { pt, t, d: Math.hypot(p[0] - pt[0], p[1] - pt[1]) };
}

/** Add a point on the line nearest to `p` (within `tol`); returns the new node or null. */
export function insertNode(obj: VectorObject, p: Pt, tol: number): { obj: VectorObject; ref: NodeRef } | null {
  let best: { ref: NodeRef; pt: Pt; d: number } | null = null;
  obj.shapes.forEach((s, si) =>
    s.paths.forEach((path, pi) => {
      const pts = path.closed ? ringOf(path.points) : path.points;
      const n = path.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < n; i++) {
        const hit = project(p, pts[i], pts[(i + 1) % pts.length]);
        if (hit.d <= tol && (!best || hit.d < best.d)) best = { ref: { shape: si, path: pi, index: i + 1 }, pt: hit.pt, d: hit.d };
      }
    }),
  );
  if (!best) return null;
  const { ref, pt } = best as { ref: NodeRef; pt: Pt };
  return {
    obj: withPath(obj, ref, (pts) => {
      pts.splice(ref.index, 0, pt);
      return pts;
    }),
    ref,
  };
}

/** Douglas–Peucker: drop points that stay within `tol` of the simplified line. */
export function simplifyPoints(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let far = -1;
    let dmax = tol;
    for (let i = a + 1; i < b; i++) {
      const d = project(pts[i], pts[a], pts[b]).d;
      if (d > dmax) {
        dmax = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

export function simplifyObject(obj: VectorObject, tol: number): VectorObject {
  return {
    ...obj,
    shapes: obj.shapes.map((s) => ({
      ...s,
      paths: s.paths.map((p) => {
        if (!p.closed) return { ...p, points: simplifyPoints(p.points, tol) };
        // Split the ring at its farthest point from the start so both ends are kept as corners.
        const ring = ringOf(p.points);
        if (ring.length < 4) return p;
        let far = 1;
        for (let i = 1; i < ring.length; i++) if (Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]) > Math.hypot(ring[far][0] - ring[0][0], ring[far][1] - ring[0][1])) far = i;
        const a = simplifyPoints(ring.slice(0, far + 1), tol);
        const b = simplifyPoints([...ring.slice(far), ring[0]], tol);
        const merged = [...a, ...b.slice(1, -1)];
        return merged.length >= 3 ? { closed: true, points: [...merged, merged[0]] } : p;
      }),
    })),
  };
}

/**
 * Re-fit the object's box to its edited points without moving anything on the bed. The text it
 * was typed from no longer matches, so that goes.
 */
export function refit(obj: VectorObject): VectorObject {
  const fitted = vectorFromShapes(obj.shapes, obj.name, obj.id, obj.matrix);
  const rest = { ...obj } as VectorObject & { text?: unknown };
  delete rest.text;
  return { ...rest, shapes: fitted.shapes, width: fitted.width, height: fitted.height, matrix: fitted.matrix };
}
