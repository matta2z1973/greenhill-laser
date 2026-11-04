import { beforeEach, describe, expect, it } from "vitest";
import { translate } from "@/lib/geometry";
import { arrangeInSheet, packRects } from "@/lib/arrange/pack";
import { useEditor } from "@/lib/editor/store";
import { objectBounds, type SceneObject, type VectorObject } from "@/lib/scene";
import { DEFAULT_SHAPES, shapeObject, shapeRing } from "@/lib/shapes";
import { buildJob } from "@/lib/job";

const box = (id: string, x: number, y: number, w = 10, h = 10): VectorObject => ({
  id, kind: "vector", name: id, width: w, height: h, matrix: translate(x, y),
  shapes: [{ stroke: "#FF0000", fill: null, paths: [{ closed: true, points: [[0, 0], [w, 0], [w, h], [0, h], [0, 0]] }] }],
});
const bounds = (o: SceneObject) => objectBounds(o);
const disjoint = (objs: SceneObject[], gap: number) =>
  objs.every((a, i) => objs.every((b, j) => {
    if (i >= j) return true;
    const p = bounds(a), q = bounds(b);
    return p.maxX + gap - 1e-6 <= q.minX || q.maxX + gap - 1e-6 <= p.minX || p.maxY + gap - 1e-6 <= q.minY || q.maxY + gap - 1e-6 <= p.minY;
  }));

describe("packing", () => {
  it("fills an exact grid with spacing and reports what doesn't fit", () => {
    const items = Array.from({ length: 7 }, (_, i) => ({ id: `b${i}`, width: 40, height: 40 }));
    // 3 × 2 boxes of 40 with 5 mm gaps need 130 × 85
    const r = packRects(items, 130, 85, { spacing: 5 });
    expect(r.placed).toHaveLength(6);
    expect(r.unplaced).toHaveLength(1);
    for (const p of r.placed) {
      expect(p.x + 40).toBeLessThanOrEqual(130 + 1e-9);
      expect(p.y + 40).toBeLessThanOrEqual(85 + 1e-9);
    }
  });

  it("keeps pieces upright when they fit that way", () => {
    const r = packRects([{ id: "a", width: 100, height: 20 }, { id: "b", width: 30, height: 10 }], 300, 300, { allowRotate: true });
    expect(r.placed.every((p) => !p.rotated)).toBe(true);
  });

  it("groups only shapes inside another, not ones that merely overlap", () => {
    const objs: SceneObject[] = [box("a", 0, 0, 50, 50), box("b", 40, 40, 50, 50)];
    const r = arrangeInSheet(objs, { x: 0, y: 0, width: 300, height: 300 }, { spacing: 2, margin: 0, allowRotate: false });
    expect(r.grouped).toBe(0);
    expect(r.objects).toHaveLength(2);
  });

  it("turns a long piece to fit when allowed", () => {
    expect(packRects([{ id: "a", width: 100, height: 20 }], 30, 120).unplaced).toEqual(["a"]);
    const r = packRects([{ id: "a", width: 100, height: 20 }], 30, 120, { allowRotate: true });
    expect(r.placed[0]).toMatchObject({ rotated: true });
  });
});

describe("arrange inside the material", () => {
  const sheet = { x: 100, y: 50, width: 200, height: 100 };

  it("groups overlapping loose shapes into one part and packs everything inside, apart", () => {
    // a part drawn as an outline plus a separate hole, and two other boxes far away
    const objs: SceneObject[] = [box("outline", 500, 400, 60, 60), box("hole", 520, 420, 10, 10), box("a", 0, 0, 50, 30), box("b", 900, 0, 50, 30)];
    const r = arrangeInSheet(objs, sheet, { spacing: 4, margin: 5, allowRotate: true, idGen: () => "part" });
    expect(r.grouped).toBe(2);
    expect(r.unplaced).toBe(0);
    expect(r.objects).toHaveLength(3);
    const part = r.objects.find((o) => o.id === "part")!;
    expect(part.kind).toBe("group");
    for (const o of r.objects) {
      const b = bounds(o);
      expect(b.minX).toBeGreaterThanOrEqual(105 - 1e-6);
      expect(b.minY).toBeGreaterThanOrEqual(55 - 1e-6);
      expect(b.maxX).toBeLessThanOrEqual(295 + 1e-6);
      expect(b.maxY).toBeLessThanOrEqual(145 + 1e-6);
    }
    expect(disjoint(r.objects, 4)).toBe(true);
    // the hole kept its place inside the outline
    const [outline, hole] = (part as Extract<SceneObject, { kind: "group" }>).children;
    const ob = objectBounds(outline, part.matrix);
    const hb = objectBounds(hole, part.matrix);
    expect(hb.minX - ob.minX).toBeCloseTo(20);
    expect(hb.minY - ob.minY).toBeCloseTo(20);
  });

  it("only moves the selected designs when asked, and leaves ones that don't fit", () => {
    const objs: SceneObject[] = [box("a", 0, 0, 50, 30), box("big", 0, 300, 400, 30), box("c", 600, 0, 20, 20)];
    const r = arrangeInSheet(objs, sheet, { spacing: 2, margin: 0, allowRotate: false, only: new Set(["a", "big"]) });
    expect(r.unplaced).toBe(1);
    expect(r.objects.map((o) => o.id)).toEqual(["a", "big", "c"]);
    expect(bounds(r.objects[1]).minY).toBe(300); // didn't fit: unchanged
    expect(r.objects[2]).toBe(objs[2]); // not selected: untouched
    expect(bounds(r.objects[0]).minX).toBeCloseTo(100);
  });
});

describe("editor store: sheet, arrange, grid copies", () => {
  beforeEach(() => useEditor.getState().newDesign());

  it("keeps the sheet out of the job and undoes it", async () => {
    const s = useEditor.getState();
    s.addObjects([box("a", 10, 10)]);
    s.setSheet({ x: 0, y: 0, width: 300, height: 200 });
    expect(useEditor.getState().scene.sheet).toEqual({ x: 0, y: 0, width: 300, height: 200 });
    const job = await buildJob(useEditor.getState().scene, useEditor.getState().scene.operations);
    expect(job.passes.flatMap((p) => ("polylines" in p ? p.polylines : []))).toHaveLength(1);
    useEditor.getState().undo();
    expect(useEditor.getState().scene.sheet).toBeUndefined();
    useEditor.getState().redo();
    useEditor.getState().setSheet(null);
    expect("sheet" in useEditor.getState().scene).toBe(false);
  });

  it("arrangeInSheet selects the arranged pieces", () => {
    const s = useEditor.getState();
    s.addObjects([box("a", 700, 400), box("b", 800, 400)]);
    s.setSheet({ x: 0, y: 0, width: 100, height: 100 });
    s.setSelection([]);
    useEditor.getState().arrangeInSheet({ spacing: 2, margin: 2, allowRotate: false });
    const st = useEditor.getState();
    expect(st.selection.sort()).toEqual(["a", "b"]);
    for (const o of st.scene.objects) expect(bounds(o).maxX).toBeLessThanOrEqual(100);
  });

  it("copies the selection in a grid with the gap between copies", () => {
    const s = useEditor.getState();
    s.addObjects([box("a", 10, 20, 30, 10)]);
    useEditor.getState().copyInGrid(3, 2, 5, 4);
    const objs = useEditor.getState().scene.objects;
    expect(objs).toHaveLength(6);
    const xs = [...new Set(objs.map((o) => Math.round(bounds(o).minX)))].sort((a, b) => a - b);
    const ys = [...new Set(objs.map((o) => Math.round(bounds(o).minY)))].sort((a, b) => a - b);
    expect(xs).toEqual([10, 45, 80]);
    expect(ys).toEqual([20, 34]);
    expect(useEditor.getState().selection).toHaveLength(6);
    useEditor.getState().undo();
    expect(useEditor.getState().scene.objects).toHaveLength(1);
  });
});

describe("shapes", () => {
  it("makes closed outlines of the asked size", () => {
    for (const k of ["rect", "ellipse", "polygon", "star"] as const) {
      const o = shapeObject({ ...DEFAULT_SHAPES[k], width: 80, height: 40 }, "#FF0000");
      const b = objectBounds(o);
      expect(b.maxX - b.minX).toBeCloseTo(80, 1);
      expect(b.maxY - b.minY).toBeCloseTo(40, 1);
      expect(o.shapes[0].paths[0].closed).toBe(true);
    }
    expect(shapeRing({ kind: "polygon", width: 10, height: 10, sides: 6 })).toHaveLength(6);
    expect(shapeRing({ kind: "star", width: 10, height: 10, sides: 5 })).toHaveLength(10);
    const rounded = shapeRing({ kind: "rect", width: 40, height: 20, corner: 5 });
    expect(rounded.length).toBeGreaterThan(8);
    expect(Math.min(...rounded.map((p) => Math.hypot(p[0], p[1])))).toBeGreaterThan(1); // the corner is cut off
  });
});

describe("editing the material outline", () => {
  beforeEach(() => useEditor.getState().newDesign());

  it("changes size and can be removed, with undo bringing it back", () => {
    const s = useEditor.getState();
    s.setSheet({ x: 0, y: 0, width: 300, height: 200 });
    s.setSheet({ x: 10, y: 20, width: 150, height: 100 });
    expect(useEditor.getState().scene.sheet).toEqual({ x: 10, y: 20, width: 150, height: 100 });
    s.setSheet(null);
    expect(useEditor.getState().scene.sheet).toBeUndefined();
    s.undo();
    expect(useEditor.getState().scene.sheet).toEqual({ x: 10, y: 20, width: 150, height: 100 });
  });

  it("asking to edit it from the bed opens the right panel", async () => {
    const { useUi } = await import("@/lib/editor/uiStore");
    useUi.setState({ panels: { left: true, right: false } });
    const before = useUi.getState().sheetReveal;
    useUi.getState().revealSheet();
    expect(useUi.getState().panels.right).toBe(true);
    expect(useUi.getState().sheetReveal).toBe(before + 1);
  });
});
