/**
 * 2D affine matrices in the SVG / canvas convention:
 *   x' = a·x + c·y + e
 *   y' = b·x + d·y + f
 * `multiply(m1, m2)` returns the matrix that applies m2 first, then m1.
 */
export type Mat = [number, number, number, number, number, number];
export type Pt = [number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export function multiply(m1: Mat, m2: Mat): Mat {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/** Compose left-to-right as written: compose(A, B, C) = A·B·C (C applied first). */
export function compose(...ms: Mat[]): Mat {
  return ms.reduce((acc, m) => multiply(acc, m), IDENTITY);
}

export function apply(m: Mat, p: Pt): Pt {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

export function invert(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) throw new Error("Matrix is not invertible");
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export const translate = (tx: number, ty = 0): Mat => [1, 0, 0, 1, tx, ty];
export const scale = (sx: number, sy = sx): Mat => [sx, 0, 0, sy, 0, 0];

/** Rotation in degrees (positive = clockwise on screen, since y points down). */
export function rotate(deg: number, cx = 0, cy = 0): Mat {
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const rot: Mat = [cos, sin, -sin, cos, 0, 0];
  if (cx === 0 && cy === 0) return rot;
  return compose(translate(cx, cy), rot, translate(-cx, -cy));
}

export const skewX = (deg: number): Mat => [1, 0, Math.tan((deg * Math.PI) / 180), 1, 0, 0];
export const skewY = (deg: number): Mat => [1, Math.tan((deg * Math.PI) / 180), 0, 1, 0, 0];

/** Scale about a fixed point. */
export function scaleAbout(sx: number, sy: number, cx: number, cy: number): Mat {
  return compose(translate(cx, cy), scale(sx, sy), translate(-cx, -cy));
}

export function matricesEqual(m1: Mat, m2: Mat, eps = 1e-6): boolean {
  for (let i = 0; i < 6; i++) if (Math.abs(m1[i] - m2[i]) > eps) return false;
  return true;
}

/** True when the matrix has no rotation/skew and no flips (pure scale + translate). */
export function isAxisAligned(m: Mat, eps = 1e-9): boolean {
  return Math.abs(m[1]) < eps && Math.abs(m[2]) < eps && m[0] > 0 && m[3] > 0;
}

/** Rotation angle (deg) of the matrix's x axis. */
export function rotationOf(m: Mat): number {
  return (Math.atan2(m[1], m[0]) * 180) / Math.PI;
}

/** Length of the transformed unit x / y axes. */
export function axisScales(m: Mat): { sx: number; sy: number } {
  return { sx: Math.hypot(m[0], m[1]), sy: Math.hypot(m[2], m[3]) };
}
