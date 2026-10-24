import { describe, expect, it } from "vitest";
import { compose, rotate, translate } from "@/lib/geometry";
import { alignOnBed, moveTo, objectInfo, resize, rotateBy, setRotation } from "@/lib/editor/transformOps";
import { designToObjects, placeOnBed } from "@/lib/import/place";
import { getMaterial } from "@/lib/materials";
import { applyMaterial, moveRow, syncOperations } from "@/lib/operations";
import { objectBounds, type ImageObject, type SceneObject, type VectorObject } from "@/lib/scene";
import { seqIds } from "./helpers";

const box = (id: string, x: number, y: number, w = 10, h = 10, stroke: string | null = "#FF0000", fill: string | null = null): VectorObject => ({
  id, kind: "vector", name: id, width: w, height: h, matrix: translate(x, y),
  shapes: [{ stroke, fill, paths: [{ closed: true, points: [[0, 0], [w, 0], [w, h], [0, h], [0, 0]] }] }],
});
const bed = { width: 1220, height: 610 };
const at = (objs: SceneObject[], upd: Record<string, number[]>) => objs.map((o) => ({ ...o, matrix: upd[o.id] as typeof o.matrix }));

describe("transform ops", () => {
  it("centres a selection on the bed", () => {
    const objs = [box("a", 0, 0), box("b", 30, 20)];
    const b = objectBounds(at(objs, alignOnBed(objs, "center", bed))[0]);
    expect(b.minX).toBeCloseTo((1220 - 40) / 2);
    expect(b.minY).toBeCloseTo((610 - 30) / 2);
  });

  it("moves the bounding box top-left to X/Y", () => {
    const o = box("a", 5, 5);
    const moved = at([o], moveTo([o], 100, 200))[0];
    expect(objectInfo(moved)).toMatchObject({ x: 100, y: 200 });
  });

  it("sets rotation about the centre and resizes along the object's own axes", () => {
    const o = box("a", 100, 100, 20, 10);
    const r = at([o], setRotation(o, 90))[0];
    const info = objectInfo(r);
    expect(info.angle).toBeCloseTo(90);
    expect(info.x).toBeCloseTo(105); // centre (110,105) stays put
    const s = at([r], resize([r], 40, 10))[0];
    const si = objectInfo(s);
    expect(si.width).toBeCloseTo(40);
    expect(si.height).toBeCloseTo(10);
    expect(si.x).toBeCloseTo(105); // bbox top-left preserved
    expect(si.y).toBeCloseTo(info.y);
  });

  it("rotates several objects around their joint centre", () => {
    const objs = [box("a", 0, 0), box("b", 20, 0)];
    const b = objectBounds(at(objs, rotateBy(objs, 90))[1]);
    expect(b.minX).toBeCloseTo(10);
    expect(b.minY).toBeCloseTo(10);
  });
});

describe("import placement", () => {
  it("lands new designs inside the bed and warns when too big", () => {
    const objs = designToObjects({ shapes: [{ stroke: "#000000", fill: null, paths: [{ closed: false, points: [[50, 50], [2050, 60]] }] }], images: [], warnings: [] }, "big", seqIds());
    expect(objectBounds(objs[0]).minX).toBeCloseTo(0);
    const placed = placeOnBed(objs, [600, 300], bed, "big");
    expect(placed.warning).toMatch(/bigger than the 1220 × 610 mm bed/);
    const small = placeOnBed([box("s", 0, 0, 100, 100)], [1200, 600], bed, "s");
    const b = objectBounds(small.objects[0]);
    expect([b.maxX, b.maxY]).toEqual([1220, 610]);
    expect(small.warning).toBeUndefined();
  });
});

describe("operations rows", () => {
  const ply = getMaterial("plywood-3mm");
  const image: ImageObject = { id: "img", kind: "image", name: "photo", src: "", pxWidth: 1, pxHeight: 1, width: 1, height: 1, matrix: compose(translate(0, 0), rotate(0)) };

  it("creates one row per colour plus one per image, ordered engrave → score → cut", () => {
    const objs: SceneObject[] = [box("a", 0, 0, 10, 10, "#FF0000"), box("b", 0, 0, 10, 10, null, "#0000FF"), image];
    const rows = syncOperations([], objs, ply, false, seqIds("r"));
    expect(rows.map((r) => [r.source.kind === "color" ? r.source.color : "image", r.operation])).toEqual([
      ["#0000FF", "engrave"],
      ["image", "engrave"],
      ["#FF0000", "cut"],
    ]);
    expect(rows[2]).toMatchObject({ speed: ply.cut.speed, power: ply.cut.power });
    expect(rows[1]).toMatchObject({ pxsize: ply.image.pxsize });
  });

  it("keeps a manual order and user settings when the design changes", () => {
    const objs: SceneObject[] = [box("a", 0, 0, 10, 10, "#FF0000"), box("b", 0, 0, 10, 10, null, "#0000FF")];
    let rows = syncOperations([], objs, ply, false, seqIds("r"));
    rows = moveRow(rows, 1, 0).map((r) => (r.operation === "cut" ? { ...r, speed: 123 } : r));
    const next = syncOperations(rows, [...objs, box("c", 0, 0, 1, 1, "#000000")], ply, true, seqIds("n"));
    expect(next.map((r) => r.operation)).toEqual(["cut", "engrave", "cut"]);
    expect(next[0].speed).toBe(123);
    // removing a colour drops its row
    expect(syncOperations(next, [objs[0]], ply, true).length).toBe(1);
  });

  it("applies a material preset to every active row", () => {
    const acrylic = getMaterial("acrylic-3mm");
    const rows = syncOperations([], [box("a", 0, 0)], ply, false, seqIds());
    expect(applyMaterial(rows, acrylic)[0]).toMatchObject({ speed: acrylic.cut.speed, power: acrylic.cut.power });
  });
});

describe("moving shapes to another step", () => {
  const ply = getMaterial("plywood-3mm");

  it("gives selected shapes a new step that starts with the old step's settings", async () => {
    const { useEditor } = await import("@/lib/editor/store");
    const ed = useEditor.getState();
    ed.loadScene({ ...useEditor.getState().scene, objects: [], operations: [] });
    ed.addObjects([box("a", 0, 0), box("b", 20, 0), box("c", 40, 0)]);
    const red = useEditor.getState().scene.operations[0];
    useEditor.getState().setRow(red.id, { power: 42 }, "power");
    useEditor.getState().setSelection(["b"]);
    useEditor.getState().moveSelectionToStep(null);

    const s = useEditor.getState().scene;
    expect(s.operations).toHaveLength(2);
    const [first, second] = s.operations;
    expect(first.source).toEqual({ kind: "color", color: "#FF0000" });
    expect(second.source).toEqual({ kind: "color", color: "#0000FF" }); // red is taken
    expect(second).toMatchObject({ operation: "cut", power: 42, speed: first.speed });
    const b = s.objects.find((o) => o.id === "b") as VectorObject;
    expect(b.shapes[0].stroke).toBe("#0000FF");

    // One undo puts it back.
    useEditor.getState().undo();
    expect(useEditor.getState().scene.operations).toHaveLength(1);
    expect((useEditor.getState().scene.objects[1] as VectorObject).shapes[0].stroke).toBe("#FF0000");
  });

  it("moves shapes into an existing step, dropping the emptied one", async () => {
    const { useEditor } = await import("@/lib/editor/store");
    const ed = useEditor.getState();
    ed.loadScene({ ...ed.scene, objects: [], operations: [] });
    ed.addObjects([box("a", 0, 0), box("b", 20, 0, 10, 10, "#0000FF")]);
    useEditor.getState().setSelection(["b"]);
    useEditor.getState().moveSelectionToStep("#FF0000");
    const s = useEditor.getState().scene;
    expect(s.operations.map((r) => r.source)).toEqual([{ kind: "color", color: "#FF0000" }]);
    expect(syncOperations(s.operations, s.objects, ply, false)).toHaveLength(1);
  });
});
