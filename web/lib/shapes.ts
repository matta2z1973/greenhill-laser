/** Basic shapes drawn in the editor (rectangle, ellipse, polygon, star) as vector objects. */
import { circularArcPoints, closeRing, DEFAULT_TOLERANCE_MM, ellipseSubPath, flattenSubPath, type Pt } from "./geometry";
import { newId, type VectorObject } from "./scene";
import { vectorFromShapes } from "./sceneTree";

export type ShapeKind = "rect" | "ellipse" | "polygon" | "star";

export interface ShapeSpec {
  kind: ShapeKind;
  /** Outer box, mm. */
  width: number;
  height: number;
  /** Rectangle corner radius, mm (clamped to half the shorter side). */
  corner?: number;
  /** Polygon sides / star points. */
  sides?: number;
  /** Star inner radius as a fraction of the outer one. */
  inner?: number;
}

export const SHAPE_LABEL: Record<ShapeKind, string> = { rect: "Rectangle", ellipse: "Circle", polygon: "Polygon", star: "Star" };

export const DEFAULT_SHAPES: Record<ShapeKind, ShapeSpec> = {
  rect: { kind: "rect", width: 50, height: 50, corner: 0 },
  ellipse: { kind: "ellipse", width: 50, height: 50 },
  polygon: { kind: "polygon", width: 50, height: 50, sides: 6 },
  star: { kind: "star", width: 50, height: 50, sides: 5, inner: 0.45 },
};

function rectRing(w: number, h: number, corner: number): Pt[] {
  const r = Math.max(0, Math.min(corner, w / 2, h / 2));
  if (r <= 0) return [[0, 0], [w, 0], [w, h], [0, h]];
  const pts: Pt[] = [];
  // Clockwise on screen (y down) from the top edge; each corner arc is a quarter turn.
  const arc = (cx: number, cy: number, from: number) => pts.push(...circularArcPoints(cx, cy, r, from, Math.PI / 2, DEFAULT_TOLERANCE_MM));
  arc(w - r, r, -Math.PI / 2);
  arc(w - r, h - r, 0);
  arc(r, h - r, Math.PI / 2);
  arc(r, r, Math.PI);
  return pts;
}

/** Regular polygon / star points on the unit circle, first vertex at the top, scaled into w × h. */
function radialRing(n: number, w: number, h: number, inner: number | null): Pt[] {
  const count = inner === null ? n : 2 * n;
  const raw: Pt[] = Array.from({ length: count }, (_, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / count;
    const r = inner !== null && i % 2 ? inner : 1;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  // Fit the actual points into the box (a pentagon is shorter than it is wide).
  const xs = raw.map((p) => p[0]);
  const ys = raw.map((p) => p[1]);
  const [minX, minY] = [Math.min(...xs), Math.min(...ys)];
  const sx = w / (Math.max(...xs) - minX);
  const sy = h / (Math.max(...ys) - minY);
  return raw.map(([x, y]) => [(x - minX) * sx, (y - minY) * sy]);
}

export function shapeRing(spec: ShapeSpec): Pt[] {
  const w = Math.max(0.1, spec.width);
  const h = Math.max(0.1, spec.height);
  switch (spec.kind) {
    case "rect":
      return rectRing(w, h, spec.corner ?? 0);
    case "ellipse":
      return flattenSubPath(ellipseSubPath(w / 2, h / 2, w / 2, h / 2)).points;
    case "polygon":
      return radialRing(Math.max(3, Math.round(spec.sides ?? 6)), w, h, null);
    case "star":
      return radialRing(Math.max(3, Math.round(spec.sides ?? 5)), w, h, Math.min(0.95, Math.max(0.05, spec.inner ?? 0.45)));
  }
}

/** One closed outline in `color` (stroke only: it cuts or scores; pick Raster to fill it). */
export function shapeObject(spec: ShapeSpec, color: string, id: string = newId()): VectorObject {
  const points = closeRing(shapeRing(spec));
  return vectorFromShapes([{ stroke: color, fill: null, paths: [{ closed: true, points }] }], SHAPE_LABEL[spec.kind], id);
}
