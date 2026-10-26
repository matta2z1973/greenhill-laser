/**
 * Photo processing for image raster steps, baked into the PNG the agent receives (it rasters the
 * pixels as-is: docs/job-format.md). Pure functions on RGBA buffers so they run in the browser and
 * in tests alike.
 */

export type PhotoMode = "grayscale" | "dither";

export interface PhotoOptions {
  mode: PhotoMode;
  /** −100 … 100, 0 = unchanged. */
  brightness: number;
  /** −100 … 100, 0 = unchanged. */
  contrast: number;
  invert: boolean;
}

export const DEFAULT_PHOTO: PhotoOptions = { mode: "grayscale", brightness: 0, contrast: 0, invert: false };

export const photoOf = (p: Partial<PhotoOptions> | undefined): PhotoOptions => ({ ...DEFAULT_PHOTO, ...(p ?? {}) });

export const isDefaultPhoto = (p: Partial<PhotoOptions> | undefined) => {
  const o = photoOf(p);
  return o.mode === "grayscale" && o.brightness === 0 && o.contrast === 0 && !o.invert;
};

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/**
 * RGBA → gray (0 = black = full power), alpha composited onto white first, using the same
 * ITU-R 601 weights as the agent's Pillow "L" conversion.
 */
export function toGray(rgba: ArrayLike<number>, count: number): Float32Array {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = rgba[i * 4 + 3] / 255;
    const r = rgba[i * 4] * a + 255 * (1 - a);
    const g = rgba[i * 4 + 1] * a + 255 * (1 - a);
    const b = rgba[i * 4 + 2] * a + 255 * (1 - a);
    out[i] = (r * 299 + g * 587 + b * 114) / 1000;
  }
  return out;
}

/** Brightness shifts every level by up to ±255; contrast is the usual factor around mid-gray. */
export function adjustLevel(v: number, brightness: number, contrast: number): number {
  const c = Math.max(-100, Math.min(100, contrast)) * 2.55;
  const factor = (259 * (c + 255)) / (255 * (259 - c));
  const bright = v + Math.max(-100, Math.min(100, brightness)) * 2.55;
  return clamp255(factor * (bright - 128) + 128);
}

/** Floyd–Steinberg error diffusion to pure black/white (0 or 255 only). */
export function floydSteinberg(gray: Float32Array, width: number, height: number): Uint8ClampedArray {
  const buf = Float32Array.from(gray);
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const old = buf[i];
      const v = old < 128 ? 0 : 255;
      out[i] = v;
      const err = old - v;
      if (x + 1 < width) buf[i + 1] += (err * 7) / 16;
      if (y + 1 < height) {
        if (x > 0) buf[i + width - 1] += (err * 3) / 16;
        buf[i + width] += (err * 5) / 16;
        if (x + 1 < width) buf[i + width + 1] += err / 16;
      }
    }
  }
  return out;
}

/** Apply the step's photo options; returns an opaque gray RGBA image of the same size. */
export function processPhoto(rgba: ArrayLike<number>, width: number, height: number, options: Partial<PhotoOptions> | undefined): Uint8ClampedArray {
  const o = photoOf(options);
  const n = width * height;
  const gray = toGray(rgba, n);
  for (let i = 0; i < n; i++) {
    let v = adjustLevel(gray[i], o.brightness, o.contrast);
    if (o.invert) v = 255 - v;
    gray[i] = v;
  }
  const levels = o.mode === "dither" ? floydSteinberg(gray, width, height) : Uint8ClampedArray.from(gray, (v) => Math.round(v));
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = levels[i];
    out[i * 4 + 3] = 255;
  }
  return out;
}

export type RasterDirection = "horizontal" | "vertical";

/**
 * The agent's pixel grid for an image placed width × height mm: lines are `pxsize` apart and
 * pixels along a line are `pxsize/2` (agent compiler/raster.py). Vertical lines swap the axes.
 * Dithered images are baked at exactly this size so the agent's resize is a no-op and the dots survive.
 */
export function rasterGrid(widthMm: number, heightMm: number, pxsize: number, direction: RasterDirection = "horizontal"): { width: number; height: number } {
  const count = (len: number, step: number) => Math.max(1, Math.floor(len / step + 1e-9));
  return direction === "vertical"
    ? { width: count(widthMm, pxsize), height: count(heightMm, pxsize / 2) }
    : { width: count(widthMm, pxsize / 2), height: count(heightMm, pxsize) };
}
