import type { Mat } from "../geometry";
import type { VectorShape } from "../scene";

/** A bitmap found in a file. Its local box (0..width, 0..height) maps to document mm via `matrix`. */
export interface ImportedImage {
  src: string;
  pxWidth: number;
  pxHeight: number;
  width: number;
  height: number;
  matrix: Mat;
}

/** Importer output: everything already in millimetres, document coordinates (y down). */
export interface ImportedDesign {
  shapes: VectorShape[];
  images: ImportedImage[];
  /** Friendly, student-readable notes (e.g. "text was skipped"). */
  warnings: string[];
}

/** Thrown for problems we want to show to the student verbatim. */
export class ImportError extends Error {}
