import { readFileSync } from "node:fs";
import { join } from "node:path";
import { boundsOfPoints, emptyBounds, type Bounds } from "@/lib/geometry";
import type { VectorShape } from "@/lib/scene";

export const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
export const fixtureBytes = (name: string) => new Uint8Array(readFileSync(join(__dirname, "fixtures", name)));

export function shapeBounds(s: VectorShape | VectorShape[]): Bounds {
  const b = emptyBounds();
  for (const shape of Array.isArray(s) ? s : [s]) for (const p of shape.paths) boundsOfPoints(p.points, b);
  return b;
}

/** Deterministic ids for snapshot-friendly tests. */
export function seqIds(prefix = "id") {
  let n = 0;
  return () => `${prefix}${++n}`;
}

export const PT = 25.4 / 72;

