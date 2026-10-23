/** Turn importer output into scene objects and drop them onto the bed. */
import {
  boundsOfBox,
  boundsOfPoints,
  compose,
  emptyBounds,
  isEmptyBounds,
  translate,
  unionBounds,
  type Bounds,
  type Pt,
} from "../geometry";
import { newId, objectsBounds, type ImageObject, type SceneObject, type VectorObject } from "../scene";
import { ImportError, type ImportedDesign } from "./types";

/** Smallest natural box edge, so a perfectly straight line still has a selectable box. */
const MIN_EXTENT = 0.01;

/**
 * Vectors from one file become one object; each bitmap becomes its own object (so it gets its
 * own Engrave row). The returned objects sit with their combined top-left at (0, 0).
 */
export function designToObjects(design: ImportedDesign, name: string, idGen = newId): SceneObject[] {
  const vb = emptyBounds();
  for (const s of design.shapes) for (const p of s.paths) boundsOfPoints(p.points, vb);
  let all: Bounds = vb;
  for (const img of design.images) all = unionBounds(all, boundsOfBox(img.matrix, img.width, img.height));
  if (isEmptyBounds(all)) {
    throw new ImportError(`We couldn't find anything to cut or engrave in "${name}".`);
  }

  const objects: SceneObject[] = [];
  if (!isEmptyBounds(vb)) {
    const shift = ([x, y]: Pt): Pt => [x - vb.minX, y - vb.minY];
    const vector: VectorObject = {
      id: idGen(),
      kind: "vector",
      name,
      width: Math.max(MIN_EXTENT, vb.maxX - vb.minX),
      height: Math.max(MIN_EXTENT, vb.maxY - vb.minY),
      matrix: translate(vb.minX - all.minX, vb.minY - all.minY),
      shapes: design.shapes.map((s) => ({
        ...s,
        paths: s.paths.map((p) => ({ closed: p.closed, points: p.points.map(shift) })),
      })),
    };
    objects.push(vector);
  }
  design.images.forEach((img, i) => {
    const image: ImageObject = {
      id: idGen(),
      kind: "image",
      name: design.images.length > 1 || objects.length ? `${name} (image ${i + 1})` : name,
      src: img.src,
      pxWidth: img.pxWidth,
      pxHeight: img.pxHeight,
      width: img.width,
      height: img.height,
      matrix: compose(translate(-all.minX, -all.minY), img.matrix),
    };
    objects.push(image);
  });
  return objects;
}

export interface Placement {
  objects: SceneObject[];
  /** Set when the design is bigger than the bed. */
  warning?: string;
}

/**
 * Move a group of objects (top-left at 0,0) so it lands at `at` but stays fully inside the bed.
 * Larger-than-bed designs go to the top-left corner with a warning.
 */
export function placeOnBed(
  objects: SceneObject[],
  at: Pt,
  bed: { width: number; height: number },
  name: string,
): Placement {
  const b = objectsBounds(objects);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const clamp = (v: number, size: number, max: number) => Math.max(0, Math.min(v, max - size));
  const x = clamp(at[0], w, bed.width);
  const y = clamp(at[1], h, bed.height);
  const t = translate(x - b.minX, y - b.minY);
  const placed = objects.map((o) => ({ ...o, matrix: compose(t, o.matrix) }));
  const tooBig = w > bed.width + 1e-6 || h > bed.height + 1e-6;
  return {
    objects: placed,
    warning: tooBig
      ? `"${name}" is ${w.toFixed(0)} × ${h.toFixed(0)} mm — bigger than the ${bed.width} × ${bed.height} mm bed. Scale it down before cutting.`
      : undefined,
  };
}
