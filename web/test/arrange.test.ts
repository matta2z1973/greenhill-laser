import { describe, expect, it } from "vitest";
import { IDENTITY, rotate } from "@/lib/geometry";
import { hitsObject } from "@/lib/hitTest";
import type { SceneObject, VectorShape } from "@/lib/scene";
import { restack, vectorFromShapes } from "@/lib/sceneTree";

const line = (x1: number, y1: number, x2: number, y2: number): VectorShape => ({ stroke: "#000000", fill: null, paths: [{ closed: false, points: [[x1, y1], [x2, y2]] }] });
const box = (x: number, y: number, s: number, fill: string | null = null): VectorShape => ({
  stroke: "#000000",
  fill,
  paths: [{ closed: true, points: [[x, y], [x + s, y], [x + s, y + s], [x, y + s]] }],
});
/** A square made of four separate lines, like an imported drawing. */
const fourLines = (id: string, x: number, y: number, s: number) =>
  [line(x, y, x + s, y), line(x + s, y, x + s, y + s), line(x + s, y + s, x, y + s), line(x, y + s, x, y)].map((sh, i) => vectorFromShapes([sh], `${id}${i}`, `${id}${i}`));

describe("hit test", () => {
  const big = vectorFromShapes([box(0, 0, 100)], "big", "big");
  it("hits an outline on its lines, not in its empty middle", () => {
    expect(hitsObject(big, big.matrix, [50, 0.5], 1)).toBe(true);
    expect(hitsObject(big, big.matrix, [0.5, 50], 1)).toBe(true); // closing edge
    expect(hitsObject(big, big.matrix, [50, 50], 1)).toBe(false);
    expect(hitsObject(big, big.matrix, [50, 3], 1)).toBe(false);
  });
  it("hits a filled shape anywhere inside", () => {
    const filled = vectorFromShapes([box(0, 0, 100, "#ff0000")], "f", "f");
    expect(hitsObject(filled, filled.matrix, [50, 50], 1)).toBe(true);
    expect(hitsObject(filled, filled.matrix, [150, 50], 1)).toBe(false);
  });
  it("finds a perfectly straight line within the tolerance", () => {
    const l = vectorFromShapes([line(0, 10, 100, 10)], "l", "l");
    expect(hitsObject(l, l.matrix, [40, 10.8], 1)).toBe(true);
    expect(hitsObject(l, l.matrix, [40, 12], 1)).toBe(false);
  });
  it("follows group and world transforms, and images are solid", () => {
    const sq = vectorFromShapes([box(0, 0, 10)], "s", "s");
    const group: SceneObject = { id: "g", kind: "group", name: "g", width: 10, height: 10, matrix: IDENTITY, children: [sq] };
    const turned = rotate(90); // (5, 0) on the top edge → (0, 5)
    expect(hitsObject(group, turned, [0, 5], 0.2)).toBe(true);
    expect(hitsObject(group, turned, [5, 0], 0.2)).toBe(false);
    const img: SceneObject = { id: "i", kind: "image", name: "i", width: 20, height: 10, matrix: IDENTITY, src: "data:" } as SceneObject;
    expect(hitsObject(img, img.matrix, [10, 5], 0)).toBe(true);
    expect(hitsObject(img, img.matrix, [25, 5], 0)).toBe(false);
  });
});

describe("stacking order", () => {
  const objs = ["a", "b", "c", "d", "e"].map((id) => ({ id }) as SceneObject);
  const ids = (list: SceneObject[]) => list.map((o) => o.id).join("");
  it("brings to front / sends to back, keeping relative order", () => {
    expect(ids(restack(objs, ["b", "d"], "front"))).toBe("acebd");
    expect(ids(restack(objs, ["b", "d"], "back"))).toBe("bdace");
  });
  it("steps forward / backward past one neighbour", () => {
    expect(ids(restack(objs, ["b"], "forward"))).toBe("acbde");
    expect(ids(restack(objs, ["d", "e"], "forward"))).toBe("abcde");
    expect(ids(restack(objs, ["b", "c"], "backward"))).toBe("bcade");
  });
  it("returns the same list when nothing moves", () => {
    expect(restack(objs, ["e"], "front")).toBe(objs);
    expect(restack(objs, ["a"], "backward")).toBe(objs);
  });
});

describe("nested groups in the editor", () => {
  it("groups two squares of four lines, then both; ungroup peels one level at a time", async () => {
    const { useEditor } = await import("@/lib/editor/store");
    const ed = () => useEditor.getState();
    const small = fourLines("s", 40, 40, 20);
    const large = fourLines("l", 0, 0, 100);
    ed().loadScene({ ...ed().scene, objects: [...large, ...small], operations: [] });

    ed().setSelection(small.map((o) => o.id));
    ed().groupSelected();
    const smallGroup = ed().selection[0];
    ed().setSelection(large.map((o) => o.id));
    ed().groupSelected();
    const largeGroup = ed().selection[0];
    ed().setSelection([smallGroup, largeGroup]);
    ed().groupSelected();
    const top = ed().scene.objects;
    expect(top).toHaveLength(1);
    expect(top[0].kind === "group" && top[0].children.map((c) => c.id).sort()).toEqual([largeGroup, smallGroup].sort());

    ed().ungroupSelected(); // the assembly → two squares
    expect(ed().scene.objects.map((o) => o.id).sort()).toEqual([largeGroup, smallGroup].sort());
    expect(ed().scene.objects.every((o) => o.kind === "group")).toBe(true);

    ed().setSelection([smallGroup]);
    ed().ungroupSelected(); // the small square → its four lines
    expect(ed().scene.objects).toHaveLength(5);
    expect(ed().selection.sort()).toEqual(small.map((o) => o.id).sort());

    ed().restackSelected("back");
    expect(ed().scene.objects.slice(0, 4).map((o) => o.id).sort()).toEqual(small.map((o) => o.id).sort());
    ed().undo();
    expect(ed().scene.objects[0].id).toBe(largeGroup);
  });
});
