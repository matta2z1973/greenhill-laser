/**
 * Photo processing for image raster steps, baked into the PNG the agent receives (it rasters the
 * pixels as-is: docs/job-format.md). Pure functions on RGBA buffers so they run in the browser and
 * in tests alike.
 */

export type PhotoMode = "grayscale" | "dither";

/**
 * How "dither" mode turns gray into black/white dots. Absent = Floyd–Steinberg, the only algorithm
 * before this choice existed, so older saved scenes bake exactly as they did.
 */
export type DitherAlgorithm = "floyd-steinberg" | "atkinson" | "jarvis" | "stucki" | "sierra" | "ordered" | "threshold";

export const DEFAULT_DITHER: DitherAlgorithm = "floyd-steinberg";

export interface PhotoOptions {
  mode: PhotoMode;
  /** Only used when mode is "dither"; see DitherAlgorithm. */
  dither?: DitherAlgorithm;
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

/** Error-diffusion kernel: [dx, dy, weight] taps to the right/below, and the weights' divisor. */
interface Kernel {
  taps: readonly (readonly [number, number, number])[];
  divisor: number;
}

const KERNELS: Record<"floyd-steinberg" | "atkinson" | "jarvis" | "stucki" | "sierra", Kernel> = {
  // Tap order matters for byte-identical legacy output (float sums are order-dependent).
  "floyd-steinberg": { divisor: 16, taps: [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]] },
  // Spreads only 6/8 of the error: highlights and shadows clip to flat white/black, adding contrast.
  atkinson: { divisor: 8, taps: [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]] },
  // Jarvis–Judice–Ninke, Stucki, Sierra: wider kernels, smoother gradients, less "worm" texture.
  jarvis: {
    divisor: 48,
    taps: [[1, 0, 7], [2, 0, 5], [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3], [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1]],
  },
  stucki: {
    divisor: 42,
    taps: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2], [-2, 2, 1], [-1, 2, 2], [0, 2, 4], [1, 2, 2], [2, 2, 1]],
  },
  sierra: {
    divisor: 32,
    taps: [[1, 0, 5], [2, 0, 3], [-2, 1, 2], [-1, 1, 4], [0, 1, 5], [1, 1, 4], [2, 1, 2], [-1, 2, 2], [0, 2, 3], [1, 2, 2]],
  },
};

/**
 * Error diffusion to pure black/white (0 or 255 only). Plain left-to-right scanning (no serpentine)
 * to keep the legacy Floyd–Steinberg output unchanged; error pushed past the edge is dropped.
 */
export function errorDiffusion(gray: Float32Array, width: number, height: number, { taps, divisor }: Kernel): Uint8ClampedArray {
  const buf = Float32Array.from(gray);
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const old = buf[i];
      const v = old < 128 ? 0 : 255;
      out[i] = v;
      const err = old - v;
      for (const [dx, dy, w] of taps) {
        const nx = x + dx;
        if (nx >= 0 && nx < width && y + dy < height) buf[i + dy * width + dx] += (err * w) / divisor;
      }
    }
  }
  return out;
}

export const floydSteinberg = (gray: Float32Array, width: number, height: number) => errorDiffusion(gray, width, height, KERNELS["floyd-steinberg"]);

/** n×n Bayer index matrix (n a power of two), built by the usual recursive doubling. */
export function bayerMatrix(n: number): number[][] {
  let m = [[0]];
  while (m.length < n) {
    const s = m.length;
    m = Array.from({ length: s * 2 }, (_, y) => Array.from({ length: s * 2 }, (_, x) => 4 * m[y % s][x % s] + [0, 2, 3, 1][(y >= s ? 2 : 0) + (x >= s ? 1 : 0)]));
  }
  return m;
}

const BAYER8 = bayerMatrix(8);

/** Ordered (Bayer 8×8) dither: a fixed threshold tile, so flat tones become a regular pattern. */
export function orderedDither(gray: Float32Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = ((BAYER8[y % 8][x % 8] + 0.5) * 256) / 64; // 64 evenly spaced levels across 0…256
      out[y * width + x] = gray[y * width + x] < t ? 0 : 255;
    }
  }
  return out;
}

/** Plain 50 % cut (same split as the diffusers' quantizer): crisp logos and line art. */
export const threshold = (gray: Float32Array): Uint8ClampedArray => Uint8ClampedArray.from(gray, (v) => (v < 128 ? 0 : 255));

/** Black/white levels for one dither algorithm (absent = the legacy Floyd–Steinberg). */
export function dither(gray: Float32Array, width: number, height: number, algorithm: DitherAlgorithm = DEFAULT_DITHER): Uint8ClampedArray {
  if (algorithm === "ordered") return orderedDither(gray, width, height);
  if (algorithm === "threshold") return threshold(gray);
  // An unknown name (e.g. a scene saved by a newer app) falls back to the default rather than crashing.
  const kernel = (KERNELS as Partial<Record<DitherAlgorithm, Kernel>>)[algorithm] ?? KERNELS["floyd-steinberg"];
  return errorDiffusion(gray, width, height, kernel);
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
  const levels = o.mode === "dither" ? dither(gray, width, height, o.dither) : Uint8ClampedArray.from(gray, (v) => Math.round(v));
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
 * Dithered images (every DitherAlgorithm, threshold included) are baked at exactly this size so the agent's resize is a no-op and the dots survive.
 */
export function rasterGrid(widthMm: number, heightMm: number, pxsize: number, direction: RasterDirection = "horizontal"): { width: number; height: number } {
  const count = (len: number, step: number) => Math.max(1, Math.floor(len / step + 1e-9));
  return direction === "vertical"
    ? { width: count(widthMm, pxsize), height: count(heightMm, pxsize / 2) }
    : { width: count(widthMm, pxsize / 2), height: count(heightMm, pxsize) };
}
