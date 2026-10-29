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

/**
 * The file's own structure (SVG <g>, DXF layers/blocks, PDF form groups), referring to
 * `shapes` / `images` by index. Becomes the group hierarchy in the editor, so the first
 * Ungroup gives the designer's groups and the next gives individual shapes.
 */
export type ImportNode =
  | { type: "group"; name?: string; children: ImportNode[] }
  | { type: "shape"; index: number; name?: string }
  | { type: "image"; index: number; name?: string };

/** Importer output: everything already in millimetres, document coordinates (y down). */
export interface ImportedDesign {
  shapes: VectorShape[];
  images: ImportedImage[];
  /** Grouping; when absent every shape and image is its own object. */
  root?: ImportNode[];
  /** Friendly, student-readable notes (e.g. "text was skipped"). */
  warnings: string[];
  /** DXF only: the file's $INSUNITS code (0 = no units given). */
  dxfUnits?: number;
}

/** Thrown for problems we want to show to the student verbatim. */
export class ImportError extends Error {}
