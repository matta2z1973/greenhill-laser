import { describe, expect, it } from "vitest";
import { apply, compose, rotate, scale, translate } from "@/lib/geometry";
import { parseDxf } from "@/lib/import/dxf";
import { designToObjects } from "@/lib/import/place";
import { parseSvg } from "@/lib/import/svg";
import { buildJob, type ImageBaker } from "@/lib/job";
import { getMaterial } from "@/lib/materials";
import { dropIndex, stepSummary, syncOperations } from "@/lib/operations";
import { leaves, migrateScene, objectBounds, type SceneObject, type VectorShape } from "@/lib/scene";
import { groupObjects, levelOf, makeGroup, replaceLevel, splitShape, toLocal, ungroupObjects, vectorFromShapes } from "@/lib/sceneTree";
import { fixture, seqIds } from "./helpers";

const bake: ImageBaker = async (r) => `data:image/png;base64,${r.object.id}`;
const ply = getMaterial("plywood-3mm");

async function jobFor(objects: SceneObject[]) {
  const rows = syncOperations([], objects, ply, false, seqIds("r"));
  return buildJob({ name: "t", objects }, rows, { bakeImage: bake });
}

/** Every leaf's world matrix applied to its first point — a fingerprint of "where things are". */
const fingerprint = (objects: SceneObject[]) =>
  leaves(objects)
    .map(({ obj, world }) => [obj.id, ...apply(world, obj.kind === "vector" ? obj.shapes[0].paths[0].points[0] : [0, 0]).map((v) => +v.toFixed(9))])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

const sq = (x: number, y: number, s: number, closed = true) => ({
  closed,
  points: (closed ? [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]] : [[x, y], [x + s, y]]) as [number, number][],
});

describe("group / ungroup", () => {
  const design = parseSvg(fixture("illustrator.svg"));
  const imported = designToObjects(design, "illustrator", seqIds("o"));

  it("imports a file as one object, keeping its structure", () => {
    expect(imported).toHaveLength(1);
    expect(imported[0].kind).toBe("group");
    expect(objectBounds(imported[0]).minX).toBeCloseTo(0, 9); // lands at the origin
  });

  it("ungroup then group gives the same job and positions", async () => {
    const before = await jobFor(imported);
    const un = ungroupObjects(imported, [imported[0].id]);
    expect(un.changed).toBe(true);
    expect(un.children.length).toBeGreaterThan(1);
    expect(await jobFor(un.children)).toEqual(before);
    expect(fingerprint(un.children)).toEqual(fingerprint(imported));

    const re = groupObjects(un.children, un.newIds, seqIds("g"));
    expect(re.children).toHaveLength(1);
    expect(await jobFor(re.children)).toEqual(before);
    expect(fingerprint(re.children)).toEqual(fingerprint(imported));
  });

  it("keeps positions exactly when the group itself is rotated and scaled", async () => {
    const turned = [{ ...imported[0], matrix: compose(translate(300, 200), rotate(33), scale(1.7, 0.6), imported[0].matrix) }];
    const before = await jobFor(turned);
    let level = turned as SceneObject[];
    // Ungroup all the way down, then group everything back.
    for (let i = 0; i < 4; i++) level = ungroupObjects(level, level.map((o) => o.id)).children;
    expect(level.every((o) => o.kind !== "group")).toBe(true);
    expect(await jobFor(level)).toEqual(before);
    const regrouped = groupObjects(level, level.map((o) => o.id)).children;
    expect(await jobFor(regrouped)).toEqual(before);
  });

  it("groups images with vectors and places the group where the top-most member was", () => {
    const a = vectorFromShapes([{ stroke: "#FF0000", fill: null, paths: [sq(0, 0, 10)] }], "a", "a");
    const b = vectorFromShapes([{ stroke: "#0000FF", fill: null, paths: [sq(20, 0, 10)] }], "b", "b");
    const img: SceneObject = { id: "i", kind: "image", name: "img", src: "", pxWidth: 1, pxHeight: 1, width: 5, height: 5, matrix: translate(40, 0) };
    const c = vectorFromShapes([{ stroke: "#000000", fill: null, paths: [sq(60, 0, 10)] }], "c", "c");
    const r = groupObjects([a, b, img, c], ["a", "i"], () => "g");
    expect(r.children.map((o) => o.id)).toEqual(["b", "g", "c"]);
    const g = r.children[1];
    expect(g.kind === "group" && g.children.map((o) => o.id)).toEqual(["a", "i"]);
    expect([g.width, g.height]).toEqual([45, 10]);
  });

  it("splits shapes at the bottom level: open lines alone, compound fills together", () => {
    const stroke: VectorShape = { stroke: "#000000", fill: null, paths: [sq(0, 0, 10), sq(2, 2, 3), sq(20, 0, 5, false), sq(30, 0, 5, false)] };
    expect(splitShape(stroke).map((s) => s.paths.length)).toEqual([2, 1, 1]);
    const filled: VectorShape = { ...stroke, fill: "#0000FF" };
    expect(splitShape(filled)).toHaveLength(1);
    const v = vectorFromShapes([stroke], "v", "v");
    const un = ungroupObjects([v], ["v"], seqIds("p"));
    expect(un.children).toHaveLength(3);
    expect(fingerprint(un.children).map((f) => f.slice(1))).toContainEqual([20, 0]);
  });

  it("edits inside a group in world coordinates and re-fits the group", () => {
    const a = vectorFromShapes([{ stroke: "#FF0000", fill: null, paths: [sq(0, 0, 10)] }], "a", "a");
    const b = vectorFromShapes([{ stroke: "#0000FF", fill: null, paths: [sq(20, 0, 10)] }], "b", "b");
    const g = { ...makeGroup([a, b], "g", "g"), matrix: compose(translate(100, 100), rotate(90)) };
    const level = levelOf([g], ["g"])!;
    // Move child "b" to bed position (500, 300) without changing its rotation.
    const bWorld = compose(level.parentWorld, level.children[1].matrix);
    const target = compose(translate(500 - bWorld[4], 300 - bWorld[5]), bWorld);
    const next = replaceLevel([g], ["g"], (ch) => ch.map((c) => (c.id === "b" ? { ...c, matrix: toLocal(target, level.parentWorld) } : c)));
    const lb = leaves(next).find((l) => l.obj.id === "b")!;
    expect(lb.world[4]).toBeCloseTo(500, 9);
    expect(lb.world[5]).toBeCloseTo(300, 9);
    // "a" didn't move, and the group's box still starts at (0,0) in its own space.
    expect(leaves(next).find((l) => l.obj.id === "a")!.world).toEqual(leaves([g]).find((l) => l.obj.id === "a")!.world.map((v) => expect.closeTo(v, 9)));
    const ng = next[0];
    expect(ng.kind === "group" && objectBounds({ ...ng, matrix: [1, 0, 0, 1, 0, 0] }).minX).toBeCloseTo(0, 9);
  });

  it("removes a group whose last child was deleted", () => {
    const a = vectorFromShapes([{ stroke: "#FF0000", fill: null, paths: [sq(0, 0, 10)] }], "a", "a");
    const g = makeGroup([a, { ...a, id: "a2" }], "g", "g");
    expect(replaceLevel([g], ["g"], () => [])).toEqual([]);
  });
});

describe("import hierarchy", () => {
  it("SVG: first ungroup gives the designer's groups, the next gives shapes", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
      <g id="Layer_1">
        <g id="wheel"><circle cx="10" cy="10" r="5" stroke="#000" fill="none"/><circle cx="10" cy="10" r="2" stroke="#000" fill="none"/></g>
        <g id="body"><rect x="30" y="0" width="20" height="10" stroke="red" fill="none"/><line x1="30" y1="20" x2="50" y2="20" stroke="red"/></g>
      </g></svg>`;
    const [file] = designToObjects(parseSvg(svg), "car", seqIds());
    expect(file.kind).toBe("group");
    const level1 = ungroupObjects([file], [file.id]).children;
    expect(level1.map((o) => [o.name, o.kind])).toEqual([["wheel", "group"], ["body", "group"]]); // lone Layer 1 unwrapped
    const level2 = ungroupObjects(level1, level1.map((o) => o.id)).children;
    expect(level2.map((o) => o.kind)).toEqual(["vector", "vector", "vector", "vector"]);
  });

  it("DXF: layers become groups; nested loops of one colour stay together", () => {
    const dxf = [
      "0", "SECTION", "2", "ENTITIES",
      ...["0", "CIRCLE", "8", "PARTS", "10", "50", "20", "50", "40", "40"],
      ...["0", "CIRCLE", "8", "PARTS", "10", "50", "20", "50", "40", "10"], // hole in the big circle
      ...["0", "CIRCLE", "8", "PARTS", "10", "200", "20", "50", "40", "10"], // separate part
      ...["0", "LINE", "8", "MARKS", "10", "0", "20", "0", "11", "10", "21", "0"],
      "0", "ENDSEC", "0", "EOF", "",
    ].join("\n");
    const d = parseDxf(dxf);
    expect(d.root!.map((n) => n.type === "group" && n.name)).toEqual(["Layer PARTS", "Layer MARKS"]);
    const parts = d.root![0];
    expect(parts.type === "group" && parts.children.length).toBe(2); // ring+hole, and the separate circle
    expect(d.shapes[0].paths).toHaveLength(2);
  });
});

describe("scene format", () => {
  it("migrates v1 scenes and rejects other things", () => {
    const v1 = { format: "greenhill-scene", version: 1, id: "s", name: "n", materialId: "m", objects: [], operations: [], manualOrder: false };
    expect(migrateScene(v1)?.version).toBe(2);
    expect(migrateScene({ ...v1, version: 3 })).toBeNull();
    expect(migrateScene({ format: "x" })).toBeNull();
  });
});

describe("steps panel helpers", () => {
  it("summarises a collapsed step", () => {
    expect(stepSummary({ operation: "cut", speed: 900, power: 90, passes: 1, pxsize: 0.2 })).toBe("Cut · 900 mm/min · 90%");
    expect(stepSummary({ operation: "engrave", speed: 6000, power: 30, passes: 2, pxsize: 0.15 })).toBe("Engrave · 6000 mm/min · 30% · 0.15 mm gap · 2 passes");
    expect(stepSummary({ operation: "ignore", speed: 1, power: 1, passes: 1, pxsize: 1 })).toMatch(/^Ignore/);
  });

  it("finds the drop slot from tile midpoints", () => {
    const mids = [10, 30, 50, 70];
    expect(dropIndex(mids, 0, 5)).toBe(0);
    expect(dropIndex(mids, 0, 55)).toBe(2); // past tiles 1 and 2
    expect(dropIndex(mids, 3, 25)).toBe(1);
    expect(dropIndex(mids, 1, 1000)).toBe(3);
  });
});
