/** `greenhill-job` v1 — see docs/job-format.md. Keep in lock-step with that document. */
export type JobPt = [number, number];

interface PassBase {
  speed: number;
  power: number;
  repeat?: number;
  label?: string;
}

export interface VectorPass extends PassBase {
  type: "cut" | "score";
  /** Closed shapes repeat the first point at the end. */
  polylines: JobPt[][];
  /** Cut everything inside a closed outline before the outline. Default false. */
  insideFirst?: boolean;
}

/** Optional raster options (docs/job-format.md § Raster options); omitted = the defaults. */
export interface RasterOptions {
  /** Default "horizontal". */
  direction?: "horizontal" | "vertical";
  /** Default true. */
  bidirectional?: boolean;
}

export interface EngraveFillPass extends PassBase, RasterOptions {
  type: "engrave-fill";
  pxsize: number;
  /** Each polygon is a list of closed rings; even-odd fill across its rings. */
  polygons: JobPt[][][];
}

export interface JobImage {
  data: string; // data:image/png;base64,...
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EngraveImagePass extends PassBase, RasterOptions {
  type: "engrave-image";
  pxsize: number;
  images: JobImage[];
}

export type Pass = VectorPass | EngraveFillPass | EngraveImagePass;

export interface GreenhillJob {
  format: "greenhill-job";
  version: 1;
  name: string;
  airAssist?: boolean;
  passes: Pass[];
}

/** Type guard: TypeScript can't narrow the "cut" | "score" member with a plain || check. */
export const isVectorPass = (p: Pass): p is VectorPass => p.type === "cut" || p.type === "score";
