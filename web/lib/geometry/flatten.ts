/**
 * Curve model + flattening. Curves are kept as cubic Béziers until *after* they have been
 * transformed into millimetres, so the flattening tolerance is a true physical tolerance.
 */
import { apply, type Mat, type Pt } from "./matrix";
import { closeRing, dedupe } from "./polyline";

/** Default flattening tolerance in mm (max distance between curve and polyline). */
export const DEFAULT_TOLERANCE_MM = 0.05;

export type Seg = { t: "L"; p: Pt } | { t: "C"; c1: Pt; c2: Pt; p: Pt };

export interface SubPath {
  start: Pt;
  segs: Seg[];
  closed: boolean;
}

/** A flattened subpath. Closed rings repeat their first point at the end. */
export interface Polyline {
  points: Pt[];
  closed: boolean;
}

export function transformSubPath(sp: SubPath, m: Mat): SubPath {
  return {
    start: apply(m, sp.start),
    closed: sp.closed,
    segs: sp.segs.map((s) =>
      s.t === "L"
        ? { t: "L", p: apply(m, s.p) }
        : { t: "C", c1: apply(m, s.c1), c2: apply(m, s.c2), p: apply(m, s.p) },
    ),
  };
}

/**
 * Uniform subdivision with a provable bound: the chord error of a cubic sampled with n equal
 * parameter steps is ≤ max|B''| / (8n²), and max|B''| ≤ 6·max(|p0−2p1+p2|, |p1−2p2+p3|).
 */
export function flattenCubic(p0: Pt, c1: Pt, c2: Pt, p3: Pt, tol: number, out: Pt[]): void {
  const ddx1 = p0[0] - 2 * c1[0] + c2[0];
  const ddy1 = p0[1] - 2 * c1[1] + c2[1];
  const ddx2 = c1[0] - 2 * c2[0] + p3[0];
  const ddy2 = c1[1] - 2 * c2[1] + p3[1];
  const l = Math.max(Math.hypot(ddx1, ddy1), Math.hypot(ddx2, ddy2));
  const n = Math.min(4096, Math.max(1, Math.ceil(Math.sqrt((0.75 * l) / tol))));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const d = t * t * t;
    out.push([
      a * p0[0] + b * c1[0] + c * c2[0] + d * p3[0],
      a * p0[1] + b * c1[1] + c * c2[1] + d * p3[1],
    ]);
  }
}

export function flattenSubPath(sp: SubPath, tol = DEFAULT_TOLERANCE_MM): Polyline {
  const pts: Pt[] = [sp.start];
  let cur = sp.start;
  for (const s of sp.segs) {
    if (s.t === "L") pts.push(s.p);
    else flattenCubic(cur, s.c1, s.c2, s.p, tol, pts);
    cur = s.p;
  }
  const clean = dedupe(pts);
  return { points: sp.closed ? closeRing(clean) : clean, closed: sp.closed };
}

/** Quadratic → cubic (exact). */
export function quadToCubic(p0: Pt, q: Pt, p: Pt): Seg {
  return {
    t: "C",
    c1: [p0[0] + (2 / 3) * (q[0] - p0[0]), p0[1] + (2 / 3) * (q[1] - p0[1])],
    c2: [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])],
    p,
  };
}

/**
 * Cubic approximation of a centre-parameterised elliptical arc, split into ≤90° pieces
 * (error < 0.03% of the radius — far below the flattening tolerance).
 */
export function ellipticalArcCubics(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  phi: number,
  theta1: number,
  dTheta: number,
): Seg[] {
  const segs: Seg[] = [];
  const n = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2) - 1e-9));
  const delta = dTheta / n;
  const k = (4 / 3) * Math.tan(delta / 4);
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const pt = (x: number, y: number): Pt => [
    cx + x * cosPhi - y * sinPhi,
    cy + x * sinPhi + y * cosPhi,
  ];
  let t = theta1;
  for (let i = 0; i < n; i++) {
    const t2 = t + delta;
    const cos1 = Math.cos(t);
    const sin1 = Math.sin(t);
    const cos2 = Math.cos(t2);
    const sin2 = Math.sin(t2);
    segs.push({
      t: "C",
      c1: pt(rx * (cos1 - k * sin1), ry * (sin1 + k * cos1)),
      c2: pt(rx * (cos2 + k * sin2), ry * (sin2 - k * cos2)),
      p: pt(rx * cos2, ry * sin2),
    });
    t = t2;
  }
  return segs;
}

/** SVG endpoint arc (the `A` command) → cubic segments. Implements SVG spec F.6.5/F.6.6. */
export function svgArcToCubics(
  p1: Pt,
  rxIn: number,
  ryIn: number,
  phiDeg: number,
  largeArc: boolean,
  sweep: boolean,
  p2: Pt,
): Seg[] {
  if (p1[0] === p2[0] && p1[1] === p2[1]) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return [{ t: "L", p: p2 }];
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (p1[0] - p2[0]) / 2;
  const dy = (p1[1] - p2[1]) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  // Scale radii up if they are too small to reach the end point.
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let coef = Math.sqrt(Math.max(0, num / den));
  if (largeArc === sweep) coef = -coef;
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (p1[0] + p2[0]) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (p1[1] + p2[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const theta1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;
  const segs = ellipticalArcCubics(cx, cy, rx, ry, phi, theta1, dTheta);
  // Snap the final point exactly onto the requested end point.
  if (segs.length) segs[segs.length - 1].p = p2;
  return segs;
}

/** Closed ellipse as a subpath (starts at the rightmost point, like SVG). */
export function ellipseSubPath(cx: number, cy: number, rx: number, ry: number): SubPath {
  const segs = ellipticalArcCubics(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
  segs[segs.length - 1].p = [cx + rx, cy];
  return { start: [cx + rx, cy], segs, closed: true };
}

/**
 * Points along a circular arc, spaced so the sagitta stays ≤ tol. Angles in radians,
 * positive sweep = counter-clockwise in a y-up system (DXF convention). Includes both ends.
 */
export function circularArcPoints(
  cx: number,
  cy: number,
  r: number,
  start: number,
  sweep: number,
  tol: number,
): Pt[] {
  const maxStep = r > tol ? 2 * Math.acos(1 - tol / r) : Math.PI / 2;
  const n = Math.min(4096, Math.max(2, Math.ceil(Math.abs(sweep) / Math.min(maxStep, Math.PI / 4))));
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = start + (sweep * i) / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/**
 * DXF polyline bulge segment p1→p2 (bulge = tan(θ/4), positive = CCW in y-up coords).
 * Returns the intermediate + end points (not p1).
 */
export function bulgePoints(p1: Pt, p2: Pt, bulge: number, tol: number): Pt[] {
  if (Math.abs(bulge) < 1e-12) return [p2];
  const theta = 4 * Math.atan(bulge);
  const chord = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  if (chord < 1e-12) return [p2];
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  // Centre lies on the chord's perpendicular bisector, left of p1→p2 for a CCW arc < 180°.
  // cos(|θ|/2) turns negative for arcs > 180°, which moves the centre to the other side.
  const mx = (p1[0] + p2[0]) / 2;
  const my = (p1[1] + p2[1]) / 2;
  const h = Math.sign(bulge) * r * Math.cos(Math.abs(theta) / 2);
  const ux = -(p2[1] - p1[1]) / chord;
  const uy = (p2[0] - p1[0]) / chord;
  const cx = mx + ux * h;
  const cy = my + uy * h;
  const start = Math.atan2(p1[1] - cy, p1[0] - cx);
  const pts = circularArcPoints(cx, cy, r, start, theta, tol);
  pts[pts.length - 1] = p2;
  return pts.slice(1);
}
