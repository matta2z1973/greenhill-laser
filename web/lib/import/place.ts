/** Turn importer output into scene objects (keeping the file's grouping) and drop them onto the bed. */
import { compose, isEmptyBounds, translate, type Pt } from "../geometry";
import { newId, objectsBounds, type ImageObject, type SceneObject } from "../scene";
import { makeGroup, splitShape, vectorFromShapes } from "../sceneTree";
import { ImportError, type ImportedDesign, type ImportNode } from "./types";

/**
 * One file → usually one object: a group named after the file holding the designer's groups,
 * down to one object per shape. Groups with a single child are unwrapped so Ungroup never
 * produces a pointless level. The returned objects sit with their combined top-left at (0, 0).
 */
export function designToObjects(design: ImportedDesign, name: string, idGen: () => string = newId): SceneObject[] {
  const root: ImportNode[] =
    design.root ?? [
      ...design.shapes.map((_, index): ImportNode => ({ type: "shape", index })),
      ...design.images.map((_, index): ImportNode => ({ type: "image", index })),
    ];
  const multiImage = design.images.length > 1 || design.shapes.length > 0;

  const build = (node: ImportNode): SceneObject[] => {
    if (node.type === "shape") {
      const shape = design.shapes[node.index];
      if (!shape) return [];
      return splitShape(shape).map((s) => {
        const open = s.paths.every((p) => !p.closed);
        return vectorFromShapes([s], node.name ?? (open ? "Line" : "Shape"), idGen());
      });
    }
    if (node.type === "image") {
      const img = design.images[node.index];
      if (!img) return [];
      const image: ImageObject = {
        id: idGen(),
        kind: "image",
        // Same naming as before groups existed, so step labels stay stable.
        name: node.name ?? (multiImage ? `${name} (image ${node.index + 1})` : name),
        src: img.src,
        pxWidth: img.pxWidth,
        pxHeight: img.pxHeight,
        width: img.width,
        height: img.height,
        matrix: img.matrix,
      };
      return [image];
    }
    const children = node.children.flatMap(build);
    if (children.length <= 1) return children; // unwrap trivial groups
    return [makeGroup(children, node.name ?? "Group", idGen())];
  };

  let objects = root.flatMap(build);
  // Unwrap a lone top-level group (e.g. Illustrator's single "Layer 1") so the file group's
  // first Ungroup shows the designer's groups.
  while (objects.length === 1 && objects[0].kind === "group") {
    const g = objects[0];
    objects = g.children.map((c) => ({ ...c, matrix: compose(g.matrix, c.matrix) }));
  }
  if (!objects.length || isEmptyBounds(objectsBounds(objects))) {
    throw new ImportError(`We couldn't find anything for the laser to cut or raster in "${name}".`);
  }
  const top = objects.length === 1 ? { ...objects[0], name } : makeGroup(objects, name, idGen());
  const b = objectsBounds([top]);
  return [{ ...top, matrix: compose(translate(-b.minX, -b.minY), top.matrix) }];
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
