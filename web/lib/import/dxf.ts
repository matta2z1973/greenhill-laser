/**
 * DXF → millimetre polylines. Honors $INSUNITS, flips DXF's y-up into our y-down bed space,
 * and colours entities by their own colour or their layer's (AutoCAD Color Index or true colour).
 * All entities of one colour become one shape so nested closed loops engrave as holes (even-odd).
 */
import DxfParser from "dxf-parser";
import {
  apply,
  boundsOfPoints,
  bulgePoints,
  circularArcPoints,
  closeRing,
  compose,
  dedupe,
  DEFAULT_TOLERANCE_MM,
  rotate,
  scale,
  translate,
  type Mat,
  type Polyline,
  type Pt,
} from "../geometry";
import type { VectorShape } from "../scene";
import { ImportError, type ImportedDesign, type ImportNode } from "./types";

/** mm per drawing unit for each $INSUNITS code. 0 (unitless) is treated as mm. */
export const INSUNITS_MM: Record<number, number> = {
  0: 1, 1: 25.4, 2: 304.8, 3: 1609344, 4: 1, 5: 10, 6: 1000, 7: 1e6, 8: 2.54e-5, 9: 0.0254,
  10: 914.4, 11: 1e-7, 12: 1e-6, 13: 1e-3, 14: 100, 15: 1e4, 16: 1e5, 17: 1e12, 18: 1.495978707e14,
  19: 9.4607e18, 20: 3.0857e19, 21: 304.8006096, 22: 25.40005080, 23: 914.4018288, 24: 1609347.219,
};

/** Short names for the units students are likely to meet; others show as "file units". */
export const INSUNITS_NAME: Record<number, string> = { 1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m", 10: "yd", 14: "dm" };

export interface DxfImportOptions {
  tolerance?: number;
  /** mm per drawing unit, overriding the file's $INSUNITS (the student's choice in the units box). */
  unitMm?: number;
}

// Minimal structural types for the parts of dxf-parser's output we use.
interface P3 { x: number; y: number }
interface Entity {
  type: string;
  layer?: string;
  colorIndex?: number;
  color?: number;
  inPaperSpace?: boolean;
  visible?: boolean;
  vertices?: (P3 & { bulge?: number })[];
  shape?: boolean;
  center?: P3;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  majorAxisEndPoint?: P3;
  axisRatio?: number;
  controlPoints?: P3[];
  fitPoints?: P3[];
  knotValues?: number[];
  degreeOfSplineCurve?: number;
  closed?: boolean;
  name?: string;
  position?: P3;
  xScale?: number;
  yScale?: number;
  rotation?: number;
  columnCount?: number;
  rowCount?: number;
  columnSpacing?: number;
  rowSpacing?: number;
}
interface Layer { color?: number; colorIndex?: number; visible?: boolean; frozen?: boolean }
interface Block { entities?: Entity[]; position?: P3 }

const hex = (n: number) => `#${(n & 0xffffff).toString(16).padStart(6, "0").toUpperCase()}`;

/** ACI 7 / pure white is "black on a white background" — show it as black so it's visible. */
const displayColor = (c: string) => (c === "#FFFFFF" ? "#000000" : c);

/** Evaluate a (non-rational) B-spline with de Boor's algorithm. */
function deBoor(t: number, degree: number, ctrl: Pt[], knots: number[]): Pt {
  let k = degree;
  while (k < ctrl.length - 1 && t >= knots[k + 1]) k++;
  const d: Pt[] = [];
  for (let j = 0; j <= degree; j++) d.push([...ctrl[j + k - degree]] as Pt);
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = j + k - degree;
      const den = knots[i + degree - r + 1] - knots[i];
      const a = den === 0 ? 0 : (t - knots[i]) / den;
      d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1]];
    }
  }
  return d[degree];
}

function splinePoints(e: Entity, tolUnits: number): Pt[] {
  const ctrl = (e.controlPoints ?? []).map((p) => [p.x, p.y] as Pt);
  const degree = e.degreeOfSplineCurve ?? 3;
  const knots = e.knotValues ?? [];
  if (ctrl.length > degree && knots.length === ctrl.length + degree + 1) {
    let polyLen = 0;
    for (let i = 1; i < ctrl.length; i++) polyLen += Math.hypot(ctrl[i][0] - ctrl[i - 1][0], ctrl[i][1] - ctrl[i - 1][1]);
    // Sample densely relative to the tolerance; approximation, not a strict bound.
    const n = Math.min(5000, Math.max(ctrl.length * 8, Math.ceil(polyLen / (tolUnits * 10))));
    const t0 = knots[degree];
    const t1 = knots[knots.length - degree - 1];
    const pts: Pt[] = [];
    for (let i = 0; i <= n; i++) pts.push(deBoor(t0 + ((t1 - t0) * i) / n, degree, ctrl, knots));
    return pts;
  }
  return (e.fitPoints ?? []).map((p) => [p.x, p.y] as Pt);
}

function ellipsePoints(e: Entity, tolUnits: number): { pts: Pt[]; full: boolean } {
  const c = e.center!;
  const maj = e.majorAxisEndPoint!;
  const ratio = e.axisRatio ?? 1;
  const minor: Pt = [-maj.y * ratio, maj.x * ratio];
  const start = e.startAngle ?? 0;
  let end = e.endAngle ?? 2 * Math.PI;
  if (end <= start) end += 2 * Math.PI;
  const sweep = end - start;
  const r = Math.hypot(maj.x, maj.y);
  const step = r > tolUnits ? 2 * Math.acos(1 - tolUnits / r) : Math.PI / 4;
  const n = Math.min(4096, Math.max(8, Math.ceil(sweep / step)));
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = start + (sweep * i) / n;
    pts.push([c.x + Math.cos(t) * maj.x + Math.sin(t) * minor[0], c.y + Math.cos(t) * maj.y + Math.sin(t) * minor[1]]);
  }
  return { pts, full: Math.abs(sweep - 2 * Math.PI) < 1e-6 };
}

export function parseDxf(text: string, opts: DxfImportOptions = {}): ImportedDesign {
  let dxf: { header?: Record<string, unknown>; entities?: Entity[]; blocks?: Record<string, Block>; tables?: { layer?: { layers?: Record<string, Layer> } } } | null;
  try {
    dxf = new DxfParser().parseSync(text) as unknown as typeof dxf;
  } catch {
    throw new ImportError("This DXF file couldn't be read — it may be damaged or a binary DXF. Try saving it as an ASCII DXF.");
  }
  if (!dxf) throw new ImportError("This DXF file couldn't be read.");

  const insUnits = Number(dxf.header?.["$INSUNITS"] ?? 0);
  const unitMm = opts.unitMm ?? INSUNITS_MM[insUnits] ?? 1;
  const tol = opts.tolerance ?? DEFAULT_TOLERANCE_MM;
  const layers = dxf.tables?.layer?.layers ?? {};
  const warnings = new Set<string>();
  // Layers (top level) and block inserts become groups; see finalize() for the leaves.
  const layerContainers = new Map<string, Container>();
  const topLevel: Container[] = [];
  const containerFor = (layer: string | undefined): Container => {
    const name = layer ?? "0";
    let c = layerContainers.get(name);
    if (!c) {
      c = { name: `Layer ${name}`, entries: [] };
      layerContainers.set(name, c);
      topLevel.push(c);
    }
    return c;
  };

  // Drawing units (y up) → mm (y down).
  const toMm: Mat = scale(unitMm, -unitMm);

  const layerColor = (name?: string): string => {
    const l = name ? layers[name] : undefined;
    return l?.color != null ? hex(l.color) : "#000000";
  };
  const entityColor = (e: Entity, blockColor: string): string => {
    if (e.colorIndex === 0) return blockColor; // BYBLOCK
    if (e.colorIndex === 256 || e.color == null) return layerColor(e.layer);
    return hex(e.color);
  };

  const visit = (entities: Entity[], m: Mat, blockColor: string, depth: number, into: Container | null) => {
    if (depth > 16) return;
    // Tolerance in drawing units, accounting for the overall scale of this block reference.
    const tolUnits = tol / Math.max(1e-9, Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])));
    for (const e of entities) {
      if (e.inPaperSpace || e.visible === false) continue;
      const layer = e.layer ? layers[e.layer] : undefined;
      if (layer && (layer.visible === false || layer.frozen)) continue;
      const color = displayColor(entityColor(e, blockColor));
      const target = into ?? containerFor(e.layer);
      const emit = (color: string, pts: Pt[], closed: boolean, m: Mat) => {
        const mm = dedupe(pts.map((p) => apply(m, p)));
        if (mm.length < 2) return;
        target.entries.push({ color, poly: { points: closed ? closeRing(mm) : mm, closed } });
      };
      switch (e.type) {
        case "LINE":
          if (e.vertices?.length === 2) emit(color, e.vertices.map((v) => [v.x, v.y] as Pt), false, m);
          break;
        case "LWPOLYLINE":
        case "POLYLINE": {
          const vs = e.vertices ?? [];
          if (vs.length < 2) break;
          const pts: Pt[] = [[vs[0].x, vs[0].y]];
          const count = e.shape ? vs.length : vs.length - 1;
          for (let i = 0; i < count; i++) {
            const a = vs[i];
            const b = vs[(i + 1) % vs.length];
            pts.push(...bulgePoints([a.x, a.y], [b.x, b.y], a.bulge ?? 0, tolUnits));
          }
          emit(color, pts, !!e.shape, m);
          break;
        }
        case "CIRCLE":
          if (e.center && e.radius) emit(color, circularArcPoints(e.center.x, e.center.y, e.radius, 0, 2 * Math.PI, tolUnits), true, m);
          break;
        case "ARC": {
          if (!e.center || !e.radius) break;
          const start = e.startAngle ?? 0;
          let sweep = (e.endAngle ?? 0) - start;
          while (sweep <= 0) sweep += 2 * Math.PI;
          emit(color, circularArcPoints(e.center.x, e.center.y, e.radius, start, sweep, tolUnits), false, m);
          break;
        }
        case "ELLIPSE": {
          if (!e.center || !e.majorAxisEndPoint) break;
          const { pts, full } = ellipsePoints(e, tolUnits);
          emit(color, pts, full, m);
          break;
        }
        case "SPLINE": {
          const pts = splinePoints(e, tolUnits);
          if (pts.length >= 2) emit(color, pts, !!e.closed, m);
          break;
        }
        case "INSERT": {
          const block = e.name ? dxf!.blocks?.[e.name] : undefined;
          if (!block?.entities) break;
          const base = block.position ?? { x: 0, y: 0 };
          const cols = Math.max(1, e.columnCount ?? 1);
          const rows = Math.max(1, e.rowCount ?? 1);
          const sub: Container = { name: e.name ?? "Block", entries: [] };
          target.entries.push({ sub });
          for (let r = 0; r < rows; r++)
            for (let c = 0; c < cols; c++) {
              const pos = e.position ?? { x: 0, y: 0 };
              // DXF rotation is CCW in y-up space; our rotate() helper is the same formula.
              const im = compose(
                m,
                translate(pos.x, pos.y),
                rotate(e.rotation ?? 0),
                translate(c * (e.columnSpacing ?? 0), r * (e.rowSpacing ?? 0)),
                scale(e.xScale ?? 1, e.yScale ?? 1),
                translate(-base.x, -base.y),
              );
              visit(block.entities, im, color, depth + 1, sub);
            }
          break;
        }
        case "TEXT":
        case "MTEXT":
        case "ATTDEF":
        case "DIMENSION":
          warnings.add("Text and dimensions in the DXF were skipped. Convert text to outlines/curves in your CAD program to cut it.");
          break;
        default:
          break; // points, solids, 3D faces: nothing to cut
      }
    }
  };

  visit(dxf.entities ?? [], toMm, "#000000", 0, null);

  const shapes: VectorShape[] = [];
  const root = topLevel.map((c) => finalize(c, shapes)).filter((n) => n.children.length);
  return { shapes, images: [], root, warnings: [...warnings], dxfUnits: insUnits in INSUNITS_MM ? insUnits : 0 };
}

// ---- grouping ---------------------------------------------------------------------------------

interface Container {
  name: string;
  entries: ({ color: string; poly: Polyline } | { sub: Container })[];
}

/** Even-odd ring test (ray casting). */
function pointInRing([x, y]: Pt, ring: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const ringArea = (r: Pt[]) => Math.abs(r.reduce((s, [x, y], i) => { const [x2, y2] = r[(i + 1) % r.length]; return s + x * y2 - x2 * y; }, 0)) / 2;

/**
 * Bottom-level objects of one layer/block: each open entity alone; closed loops of the same
 * colour that nest inside each other stay together (a part with its holes), so engraving keeps
 * the holes (even-odd) as before. Order follows the drawing order.
 */
function finalize(c: Container, shapes: VectorShape[]): Extract<ImportNode, { type: "group" }> {
  type Item = { order: number; node: ImportNode | null; color?: string; paths?: Polyline[] };
  const items: Item[] = [];
  const closedByColor = new Map<string, { order: number; poly: Polyline }[]>();
  c.entries.forEach((e, order) => {
    if ("sub" in e) items.push({ order, node: finalize(e.sub, shapes) });
    else if (!e.poly.closed) items.push({ order, node: null, color: e.color, paths: [e.poly] });
    else {
      const list = closedByColor.get(e.color) ?? [];
      list.push({ order, poly: e.poly });
      closedByColor.set(e.color, list);
    }
  });

  for (const [color, rings] of closedByColor) {
    const info = rings.map((r) => ({ ...r, area: ringArea(r.poly.points), box: boundsOfPoints(r.poly.points) }));
    const parent = info.map(() => -1);
    if (info.length <= 2000) {
      info.forEach((a, i) => {
        let best = -1;
        info.forEach((b, j) => {
          if (i === j || b.area <= a.area) return;
          const inBox = a.box.minX >= b.box.minX && a.box.maxX <= b.box.maxX && a.box.minY >= b.box.minY && a.box.maxY <= b.box.maxY;
          if (inBox && pointInRing(a.poly.points[0], b.poly.points) && (best < 0 || b.area < info[best].area)) best = j;
        });
        parent[i] = best;
      });
    }
    const rootOf = (i: number): number => (parent[i] < 0 ? i : rootOf(parent[i]));
    const clusters = new Map<number, number[]>();
    info.forEach((_, i) => clusters.set(rootOf(i), [...(clusters.get(rootOf(i)) ?? []), i]));
    for (const members of clusters.values()) {
      items.push({ order: Math.min(...members.map((i) => info[i].order)), node: null, color, paths: members.sort((a, b) => info[a].order - info[b].order).map((i) => info[i].poly) });
    }
  }

  items.sort((a, b) => a.order - b.order);
  const children = items.map((it): ImportNode => {
    if (it.node) return it.node;
    shapes.push({ stroke: it.color!, fill: null, paths: it.paths! });
    return { type: "shape", index: shapes.length - 1 };
  });
  return { type: "group", name: c.name, children: children.filter((n) => n.type !== "group" || n.children.length) };
}

