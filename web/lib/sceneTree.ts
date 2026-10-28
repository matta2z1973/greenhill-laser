/**
 * Group / ungroup and "editing inside a group" as pure tree operations.
 *
 * Invariant: a group's local box starts at (0,0) and tightly contains its children
 * (`normalizeGroup`). Every operation here preserves each leaf's world (bed) matrix exactly,
 * so grouping never moves anything or changes the job.
 */
import { boundsOfPoints, compose, emptyBounds, IDENTITY, invert, isEmptyBounds, multiply, translate, type Mat, type Polyline } from "./geometry";
import { newId, objectsBounds, type GroupObject, type SceneObject, type VectorObject, type VectorShape } from "./scene";

/** Smallest natural box edge, so a perfectly straight line still has a selectable box. */
export const MIN_EXTENT = 0.01;

/**
 * Wrap objects (matrices in some parent space) in a group whose box is their bounds.
 * Children keep their world positions: group = T(min), child' = T(-min)·child.
 */
export function makeGroup(children: SceneObject[], name: string, id: string = newId()): GroupObject {
  const b = objectsBounds(children);
  const minX = isEmptyBounds(b) ? 0 : b.minX;
  const minY = isEmptyBounds(b) ? 0 : b.minY;
  const shift = translate(-minX, -minY);
  return {
    id,
    kind: "group",
    name,
    width: Math.max(MIN_EXTENT, isEmptyBounds(b) ? 0 : b.maxX - b.minX),
    height: Math.max(MIN_EXTENT, isEmptyBounds(b) ? 0 : b.maxY - b.minY),
    matrix: translate(minX, minY),
    children: children.map((c) => ({ ...c, matrix: multiply(shift, c.matrix) })),
  };
}

/** Re-fit a group's box to its children after they changed (world positions unchanged). */
export function normalizeGroup(g: GroupObject): GroupObject {
  const fitted = makeGroup(g.children, g.name, g.id);
  return { ...fitted, matrix: multiply(g.matrix, fitted.matrix) };
}

/**
 * A vector leaf from flattened paths in some space: geometry is shifted so its box starts at
 * (0,0) and `parent` (default identity) is folded into the matrix.
 */
export function vectorFromShapes(shapes: VectorShape[], name: string, id: string = newId(), parent: Mat = IDENTITY): VectorObject {
  const b = emptyBounds();
  for (const s of shapes) for (const p of s.paths) boundsOfPoints(p.points, b);
  const minX = isEmptyBounds(b) ? 0 : b.minX;
  const minY = isEmptyBounds(b) ? 0 : b.minY;
  const shift = (p: Polyline): Polyline => ({ closed: p.closed, points: p.points.map(([x, y]) => [x - minX, y - minY]) });
  return {
    id,
    kind: "vector",
    name,
    width: Math.max(MIN_EXTENT, isEmptyBounds(b) ? 0 : b.maxX - b.minX),
    height: Math.max(MIN_EXTENT, isEmptyBounds(b) ? 0 : b.maxY - b.minY),
    matrix: multiply(parent, translate(minX, minY)),
    shapes: shapes.map((s) => ({ ...s, paths: s.paths.map(shift) })),
  };
}

/**
 * The bottom level: one shape = one object. Closed subpaths of a shape stay together
 * (a letter with its hole keeps filling correctly); each open line of an unfilled shape
 * becomes its own object. Filled shapes stay whole (SVG fills close open subpaths).
 */
export function splitShape(shape: VectorShape): VectorShape[] {
  if (shape.fill) return [shape];
  const closed = shape.paths.filter((p) => p.closed);
  const open = shape.paths.filter((p) => !p.closed);
  return [...(closed.length ? [{ ...shape, paths: closed }] : []), ...open.map((p) => ({ ...shape, paths: [p] }))];
}

/** Bottom-level pieces of a vector object (possibly just itself). */
export function splitVector(v: VectorObject, idGen: () => string = newId): VectorObject[] {
  const pieces = v.shapes.flatMap(splitShape);
  if (pieces.length <= 1) return [v];
  return pieces.map((s, i) => vectorFromShapes([s], pieceName(v.name, s, i), idGen(), v.matrix));
}

const pieceName = (base: string, s: VectorShape, i: number) =>
  `${s.paths.every((p) => !p.closed) ? "Line" : "Shape"} ${i + 1}${base ? ` (${base})` : ""}`;

/** Deep copy with fresh ids (for Duplicate). */
export function cloneWithNewIds(o: SceneObject, idGen: () => string = newId): SceneObject {
  if (o.kind === "group") return { ...o, id: idGen(), children: o.children.map((c) => cloneWithNewIds(c, idGen)) };
  return { ...o, id: idGen() };
}

// ---- levels (editing inside a group) --------------------------------------------------------

/** The objects being edited: top level, or the children of the group path `focus`. */
export function levelOf(objects: SceneObject[], focus: string[]): { children: SceneObject[]; parentWorld: Mat } | null {
  let children = objects;
  let parentWorld = IDENTITY;
  for (const id of focus) {
    const g = children.find((c) => c.id === id);
    if (!g || g.kind !== "group") return null;
    parentWorld = multiply(parentWorld, g.matrix);
    children = g.children;
  }
  return { children, parentWorld };
}

/** Copies of a level's objects with matrices expressed in bed space. */
export const worldView = (children: SceneObject[], parentWorld: Mat): SceneObject[] =>
  children.map((c) => ({ ...c, matrix: multiply(parentWorld, c.matrix) }));

/** World matrix → the local matrix a child of `parentWorld` needs. */
export const toLocal = (world: Mat, parentWorld: Mat): Mat => multiply(invert(parentWorld), world);

/**
 * Replace the children at `focus` and re-fit every group on the way back up. A focused group
 * left empty is removed from its parent (the caller should then leave that group).
 */
export function replaceLevel(objects: SceneObject[], focus: string[], fn: (children: SceneObject[]) => SceneObject[]): SceneObject[] {
  if (!focus.length) return fn(objects);
  const [head, ...rest] = focus;
  return objects.flatMap((o) => {
    if (o.id !== head || o.kind !== "group") return [o];
    const children = replaceLevel(o.children, rest, fn);
    return children.length ? [normalizeGroup({ ...o, children })] : [];
  });
}

/** Everything drawn but not editable while inside a group: siblings along the focus path. */
export function contextObjects(objects: SceneObject[], focus: string[]): SceneObject[] {
  const out: SceneObject[] = [];
  let children = objects;
  let parentWorld = IDENTITY;
  for (const id of focus) {
    const g = children.find((c) => c.id === id);
    if (!g || g.kind !== "group") break;
    out.push(...worldView(children.filter((c) => c.id !== id), parentWorld));
    parentWorld = multiply(parentWorld, g.matrix);
    children = g.children;
  }
  return out;
}

// ---- group / ungroup -----------------------------------------------------------------------

/**
 * Combine the selected siblings into one group, placed where the top-most selected object was
 * in the stacking order. Returns the new children and the group id (null if < 2 selected).
 */
export function groupObjects(children: SceneObject[], ids: string[], idGen: () => string = newId, name = "Group"): { children: SceneObject[]; groupId: string | null } {
  const selected = new Set(ids);
  const members = children.filter((c) => selected.has(c.id));
  if (members.length < 2) return { children, groupId: null };
  const group = makeGroup(members, name, idGen());
  const lastIndex = Math.max(...members.map((m) => children.indexOf(m)));
  const out: SceneObject[] = [];
  children.forEach((c, i) => {
    if (i === lastIndex) out.push(group);
    else if (!selected.has(c.id)) out.push(c);
  });
  return { children: out, groupId: group.id };
}

/**
 * Split each selected object one level: a group into its children, a multi-shape vector into
 * its bottom-level shapes. Returns the new children and the ids to select afterwards.
 */
export function ungroupObjects(children: SceneObject[], ids: string[], idGen: () => string = newId): { children: SceneObject[]; newIds: string[]; changed: boolean } {
  const selected = new Set(ids);
  const newIds: string[] = [];
  let changed = false;
  const out = children.flatMap((c) => {
    if (!selected.has(c.id)) return [c];
    let parts: SceneObject[] = [c];
    if (c.kind === "group") parts = c.children.map((k) => ({ ...k, matrix: compose(c.matrix, k.matrix) }));
    else if (c.kind === "vector") parts = splitVector(c, idGen);
    if (parts.length > 1 || parts[0] !== c) changed = true;
    newIds.push(...parts.map((p) => p.id));
    return parts;
  });
  return { children: out, newIds, changed };
}

/** True if Ungroup would do something for this object. */
export const canUngroup = (o: SceneObject) => o.kind === "group" || (o.kind === "vector" && o.shapes.flatMap(splitShape).length > 1);

// ---- stacking order -------------------------------------------------------------------------

export type Restack = "front" | "forward" | "backward" | "back";

/**
 * Move the selected siblings in the stacking order (later = drawn on top). Forward/backward
 * step each selected object past one unselected neighbour. Returns `children` itself when
 * nothing would move.
 */
export function restack(children: SceneObject[], ids: string[], where: Restack): SceneObject[] {
  const sel = new Set(ids);
  let out: SceneObject[];
  if (where === "front") out = [...children.filter((c) => !sel.has(c.id)), ...children.filter((c) => sel.has(c.id))];
  else if (where === "back") out = [...children.filter((c) => sel.has(c.id)), ...children.filter((c) => !sel.has(c.id))];
  else {
    out = [...children];
    const swap = (i: number, j: number) => ([out[i], out[j]] = [out[j], out[i]]);
    if (where === "forward") {
      for (let i = out.length - 2; i >= 0; i--) if (sel.has(out[i].id) && !sel.has(out[i + 1].id)) swap(i, i + 1);
    } else {
      for (let i = 1; i < out.length; i++) if (sel.has(out[i].id) && !sel.has(out[i - 1].id)) swap(i, i - 1);
    }
  }
  return out.every((c, i) => c === children[i]) ? children : out;
}
