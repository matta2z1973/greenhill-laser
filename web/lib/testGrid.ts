/**
 * Material test card: a grid of small squares, each with its own speed × power, so one run on
 * a new material shows which settings cut, score or raster best. Every square gets its own
 * colour (= its own step) and the step settings are filled in to match.
 */
import { translate } from "./geometry";
import { unusedColor } from "./operations";
import { newId, type SceneObject, type VectorObject } from "./scene";
import { makeGroup, vectorFromShapes } from "./sceneTree";

export type TestOperation = "cut" | "score" | "engrave";

export interface TestGridSpec {
  operation: TestOperation;
  /** Columns go from the first to the last speed (mm/min). */
  speeds: [number, number];
  /** Rows go from the first to the last power (%). */
  powers: [number, number];
  cols: number;
  rows: number;
  /** Square size and gap, mm. */
  cell: number;
  gap: number;
  passes: number;
}

export const DEFAULT_TEST_GRID: TestGridSpec = { operation: "cut", speeds: [300, 1500], powers: [30, 90], cols: 5, rows: 4, cell: 10, gap: 3, passes: 1 };

export interface CellSetting {
  color: string;
  operation: TestOperation | "score";
  speed: number;
  power: number;
  passes: number;
}

/** Text → outlines (the text tool), when available: labels are skipped without it. */
export type LabelMaker = (text: string, heightMm: number, color: string) => VectorObject | null;

/** Evenly spaced values from a to b, rounded to `step`. */
export function steps(a: number, b: number, n: number, step: number): number[] {
  if (n <= 1) return [Math.round(a / step) * step];
  return Array.from({ length: n }, (_, i) => Math.round((a + ((b - a) * i) / (n - 1)) / step) * step);
}

const square = (size: number, color: string, filled: boolean, name: string): VectorObject =>
  vectorFromShapes(
    [{ stroke: color, fill: filled ? color : null, paths: [{ closed: true, points: [[0, 0], [size, 0], [size, size], [0, size], [0, 0]] }] }],
    name,
    newId(),
  );

const placed = (o: SceneObject, x: number, y: number): SceneObject => ({ ...o, matrix: translate(x, y) });

/**
 * The card as one group (top-left at 0,0) plus the step settings for each colour. Labels (speeds
 * along the top, powers down the side) are scored in their own colour.
 */
export function testGrid(spec: TestGridSpec, existing: SceneObject[], label?: LabelMaker): { group: SceneObject; settings: CellSetting[] } {
  const cols = Math.max(1, Math.min(10, Math.round(spec.cols)));
  const rows = Math.max(1, Math.min(10, Math.round(spec.rows)));
  const speeds = steps(spec.speeds[0], spec.speeds[1], cols, 10);
  const powers = steps(spec.powers[0], spec.powers[1], rows, 1);
  const pitch = spec.cell + spec.gap;
  const used: SceneObject[] = [...existing];
  const take = () => {
    const c = unusedColor(used);
    used.push(square(1, c, false, "")); // reserve it
    return c;
  };

  const labelColor = label ? take() : null;
  const labelH = Math.max(2.5, Math.min(5, spec.cell * 0.35));
  const left = label ? labelH * 3.6 + spec.gap : 0;
  const top = label ? labelH * 1.8 + spec.gap : 0;

  const children: SceneObject[] = [];
  const settings: CellSetting[] = [];
  if (labelColor) settings.push({ color: labelColor, operation: "score", speed: 0, power: 0, passes: 1 }); // 0 = material preset
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const color = take();
      const name = `${speeds[c]} mm/min, ${powers[r]}%`;
      children.push(placed(square(spec.cell, color, spec.operation === "engrave", name), left + c * pitch, top + r * pitch));
      settings.push({ color, operation: spec.operation, speed: speeds[c], power: powers[r], passes: spec.passes });
    }
  }
  if (label && labelColor) {
    const put = (text: string, x: number, y: number, alignRight = false) => {
      const t = label(text, labelH, labelColor);
      if (!t) return;
      children.push(placed(t, alignRight ? x - t.width : x - t.width / 2, y));
    };
    speeds.forEach((s, c) => put(String(s), left + c * pitch + spec.cell / 2, 0));
    powers.forEach((p, r) => put(`${p}%`, left - spec.gap, top + r * pitch + (spec.cell - labelH) / 2, true));
  }
  return { group: makeGroup(children, `Material test (${spec.operation === "engrave" ? "raster" : spec.operation})`), settings };
}
