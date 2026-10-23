/**
 * Selection transforms as pure functions. Each returns new matrices: M' = A · M where A is an
 * affine map in bed space — so move/rotate/scale/align compose exactly and are easy to test.
 */
import {
  apply,
  axisScales,
  compose,
  multiply,
  rotate,
  rotationOf,
  scale,
  scaleAbout,
  translate,
  type Mat,
} from "../geometry";
import { objectBounds, objectsBounds, type SceneObject } from "../scene";

export type MatrixUpdate = Record<string, Mat>;

export function transformAll(objs: SceneObject[], a: Mat): MatrixUpdate {
  return Object.fromEntries(objs.map((o) => [o.id, multiply(a, o.matrix)]));
}

export const nudge = (objs: SceneObject[], dx: number, dy: number) => transformAll(objs, translate(dx, dy));

/** Move so the selection's bounding box top-left is at (x, y). */
export function moveTo(objs: SceneObject[], x: number, y: number): MatrixUpdate {
  const b = objectsBounds(objs);
  return transformAll(objs, translate(x - b.minX, y - b.minY));
}

export type AlignMode = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom" | "center";

/** Align the selection (as one unit) to the bed edges or centre. */
export function alignOnBed(objs: SceneObject[], mode: AlignMode, bed: { width: number; height: number }): MatrixUpdate {
  const b = objectsBounds(objs);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  let dx = 0;
  let dy = 0;
  if (mode === "left") dx = -b.minX;
  if (mode === "right") dx = bed.width - b.maxX;
  if (mode === "hcenter" || mode === "center") dx = (bed.width - w) / 2 - b.minX;
  if (mode === "top") dy = -b.minY;
  if (mode === "bottom") dy = bed.height - b.maxY;
  if (mode === "vcenter" || mode === "center") dy = (bed.height - h) / 2 - b.minY;
  return transformAll(objs, translate(dx, dy));
}

/** Rotate the whole selection about its bounding-box centre. */
export function rotateBy(objs: SceneObject[], deg: number): MatrixUpdate {
  const b = objectsBounds(objs);
  return transformAll(objs, rotate(deg, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2));
}

export function flip(objs: SceneObject[], axis: "x" | "y"): MatrixUpdate {
  const b = objectsBounds(objs);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  return transformAll(objs, axis === "x" ? scaleAbout(-1, 1, cx, cy) : scaleAbout(1, -1, cx, cy));
}

export const objectCenter = (o: SceneObject) => apply(o.matrix, [o.width / 2, o.height / 2]);

/** A single object's own (unrotated) size and angle, as shown in the numeric panel. */
export function objectInfo(o: SceneObject) {
  const { sx, sy } = axisScales(o.matrix);
  const b = objectBounds(o);
  return { x: b.minX, y: b.minY, width: o.width * sx, height: o.height * sy, angle: normalizeAngle(rotationOf(o.matrix)) };
}

export function selectionInfo(objs: SceneObject[]) {
  if (objs.length === 1) return objectInfo(objs[0]);
  const b = objectsBounds(objs);
  return { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY, angle: 0 };
}

export function normalizeAngle(deg: number): number {
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return Math.abs(a) < 1e-9 ? 0 : Math.round(a * 1e6) / 1e6;
}

/** Set an object's absolute rotation, turning about its own centre. */
export function setRotation(o: SceneObject, deg: number): MatrixUpdate {
  const [cx, cy] = objectCenter(o);
  return { [o.id]: multiply(rotate(deg - rotationOf(o.matrix), cx, cy), o.matrix) };
}

/**
 * Resize to width × height (mm). One object: along its own axes (so a rotated rectangle keeps
 * its shape). Several: the group's bounding box scales. The bounding box top-left stays put.
 */
export function resize(objs: SceneObject[], width: number, height: number): MatrixUpdate {
  if (!(width > 0 && height > 0)) return {};
  const before = objectsBounds(objs);
  let next: MatrixUpdate;
  if (objs.length === 1) {
    const o = objs[0];
    const info = objectInfo(o);
    next = { [o.id]: compose(o.matrix, scale(width / info.width, height / info.height)) };
  } else {
    const kx = width / (before.maxX - before.minX);
    const ky = height / (before.maxY - before.minY);
    next = transformAll(objs, scaleAbout(kx, ky, before.minX, before.minY));
  }
  const moved = objs.map((o) => ({ ...o, matrix: next[o.id] }));
  const after = objectsBounds(moved);
  return transformAll(moved, translate(before.minX - after.minX, before.minY - after.minY));
}
