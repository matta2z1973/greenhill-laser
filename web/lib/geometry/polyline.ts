import { apply, type Mat, type Pt } from "./matrix";

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const emptyBounds = (): Bounds => ({
  minX: Infinity,
  minY: Infinity,
  maxX: -Infinity,
  maxY: -Infinity,
});

export const isEmptyBounds = (b: Bounds) => !(b.maxX >= b.minX && b.maxY >= b.minY);

export function extendBounds(b: Bounds, p: Pt): Bounds {
  if (p[0] < b.minX) b.minX = p[0];
  if (p[1] < b.minY) b.minY = p[1];
  if (p[0] > b.maxX) b.maxX = p[0];
  if (p[1] > b.maxY) b.maxY = p[1];
  return b;
}

export function unionBounds(a: Bounds, b: Bounds): Bounds {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function boundsOfPoints(pts: Iterable<Pt>, into: Bounds = emptyBounds()): Bounds {
  for (const p of pts) extendBounds(into, p);
  return into;
}

/** Bounds of a w×h box after transforming it by m (its 4 corners). */
export function boundsOfBox(m: Mat, w: number, h: number): Bounds {
  return boundsOfPoints([
    apply(m, [0, 0]),
    apply(m, [w, 0]),
    apply(m, [w, h]),
    apply(m, [0, h]),
  ]);
}

export const transformPoints = (m: Mat, pts: Pt[]): Pt[] => pts.map((p) => apply(m, p));

export const dist = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

export function polylineLength(pts: Pt[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  return len;
}

const samePoint = (a: Pt, b: Pt, eps = 1e-9) =>
  Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;

/** Returns the ring with its first point repeated at the end (job format convention). */
export function closeRing(pts: Pt[]): Pt[] {
  if (pts.length === 0) return pts;
  return samePoint(pts[0], pts[pts.length - 1]) ? pts : [...pts, pts[0]];
}

export function isClosedPolyline(pts: Pt[], eps = 1e-6): boolean {
  return pts.length > 2 && samePoint(pts[0], pts[pts.length - 1], eps);
}

/** Drop consecutive duplicate points (common after flattening tiny segments). */
export function dedupe(pts: Pt[], eps = 1e-9): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) if (!out.length || !samePoint(out[out.length - 1], p, eps)) out.push(p);
  return out;
}

/** Round to micrometres: keeps job JSON small and removes -1e-15 style noise. */
export const roundMm = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return r === 0 ? 0 : r; // normalise -0
};

export const roundPt = (p: Pt): Pt => [roundMm(p[0]), roundMm(p[1])];
