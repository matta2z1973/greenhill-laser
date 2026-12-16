import { describe, expect, it } from "vitest";
import { compose, polylineLength, rotate, scale, translate, type Mat, type Pt } from "@/lib/geometry";
import { booleanOp, combineObjects, offsetObjects, offsetPolygons, ringsArea, type Ring } from "@/lib/geometry/clip";
import { hatchPolygons } from "@/lib/geometry/hatch";
import { loopWithTabs, ringSetWithTabs } from "@/lib/geometry/tabs";
import { buildJob, estimateJob, validateJob, type ImageBaker, type VectorPass } from "@/lib/job";
import { LASERSAUR } from "@/lib/machine";
import { stepSummary } from "@/lib/operations";
import type { OperationRow, Scene, VectorObject, VectorShape } from "@/lib/scene";
import { worldView } from "@/lib/sceneTree";
import { seqIds } from "./helpers";

const sq = (x: number, y: number, s: number): Ring => [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]];
const closed = (points: Pt[]) => ({ closed: true, points });

function vector(id: string, shapes: VectorShape[], matrix: Mat = [1, 0, 0, 1, 0, 0], size = 10): VectorObject {
  return { id, kind: "vector", name: id, width: size, height: size, shapes, matrix };
}

const row = (color: string, operation: OperationRow["operation"], extra: Partial<OperationRow> = {}): OperationRow => ({
  id: `r-${color}-${operation}`,
  source: { kind: "color", color },
  operation,
  speed: 600,
  power: 80,
  passes: 1,
  pxsize: 0.2,
  ...extra,
});

const scene = (objects: Scene["objects"]): Pick<Scene, "name" | "objects"> => ({ name: "test", objects });
const fakeBaker: ImageBaker = async () => "data:image/png;base64,AAAA";
const vectorPass = (p: unknown) => p as VectorPass;
const bounds = (rings: Ring[]) => {
  const xs = rings.flat().map((p) => p[0]);
  const ys = rings.flat().map((p) => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
};

/** 20 mm square at (0,0) with a 10 mm square hole in the middle: area 300 mm². */
const frame: Ring[] = [sq(0, 0, 20), sq(5, 5, 10)];

describe("offsetPolygons", () => {
  it("grows the outline and shrinks the hole (even-odd set)", () => {
    expect(ringsArea(frame)).toBeCloseTo(300, 6);
    const out = offsetPolygons(frame, 1, "miter");
    expect(out).toHaveLength(2);
    // Outline 22×22 = 484, hole 8×8 = 64 → 420.
    expect(ringsArea(out)).toBeCloseTo(420, 3);
    const outer = out.find((r) => bounds([r]).minX < 0)!;
    const hole = out.find((r) => r !== outer)!;
    expect(bounds([outer])).toEqual({ minX: -1, minY: -1, maxX: 21, maxY: 21 });
    expect(bounds([hole])).toEqual({ minX: 6, minY: 6, maxX: 14, maxY: 14 });
    // Rings come back closed.
    for (const r of out) expect(r[0]).toEqual(r[r.length - 1]);
  });

  it("round joins round the outer corners; ring direction doesn't matter", () => {
    const reversed = [frame[0], [...frame[1]].reverse()];
    const out = offsetPolygons(reversed, 1, "round");
    // 22×22 minus the four corner squares plus four quarter circles: 484 - 4 + π, minus 8×8 hole.
    expect(ringsArea(out)).toBeCloseTo(484 - 4 + Math.PI - 64, 1);
  });

  it("shrinking past the size removes the shape", () => {
    expect(offsetPolygons([sq(0, 0, 4)], -2.5, "miter")).toEqual([]);
  });
});

describe("booleanOp", () => {
  // Two 10 mm squares overlapping in a 5×5 corner.
  const a = [sq(0, 0, 10)];
  const b = [sq(5, 5, 10)];
  it.each([
    ["union", 175],
    ["difference", 75],
    ["intersection", 25],
    ["xor", 150],
  ] as const)("%s → %d mm²", (op, area) => {
    expect(ringsArea(booleanOp(op, a, b))).toBeCloseTo(area, 6);
  });
});

describe("offsetObjects / combineObjects", () => {
  const red = (id: string, ring: Ring, m?: Mat) => vector(id, [{ stroke: "#FF0000", fill: null, paths: [closed(ring)] }], m);

  it("offsets world-space objects into one outlined object at (0,0) + translate", () => {
    const objs = worldView([red("a", sq(0, 0, 10), translate(50, 20))], [1, 0, 0, 1, 0, 0]);
    const out = offsetObjects(objs, 2, "miter", { id: "o1" })!;
    expect(out.kind).toBe("vector");
    expect(out.id).toBe("o1");
    expect(out.matrix).toEqual([1, 0, 0, 1, 48, 18]);
    expect(out.width).toBeCloseTo(14, 6);
    expect(out.shapes[0].stroke).toBe("#FF0000");
    expect(out.shapes[0].fill).toBeNull();
    const local = out.shapes[0].paths.map((p) => p.points);
    expect(bounds(local)).toEqual({ minX: 0, minY: 0, maxX: 14, maxY: 14 });
  });

  it("merges overlapping offsets and ignores open lines", () => {
    const line = vector("l", [{ stroke: "#0000FF", fill: null, paths: [{ closed: false, points: [[0, 0], [100, 0]] }] }]);
    const out = offsetObjects([red("a", sq(0, 0, 10)), red("b", sq(11, 0, 10)), line], 1, "miter")!;
    expect(out.shapes[0].paths).toHaveLength(1); // the 1 mm gap closed up
    expect(offsetObjects([line], 1)).toBeNull();
  });

  it("combines in stacking order: difference cuts later objects out of the first", () => {
    const objs = [red("a", sq(0, 0, 10)), red("b", sq(5, 5, 10)), red("c", sq(-5, -5, 7))];
    const area = (v: VectorObject | null) => ringsArea(v!.shapes[0].paths.map((p) => p.points));
    expect(area(combineObjects("union", objs))).toBeCloseTo(175 + 49 - 4, 6);
    expect(area(combineObjects("difference", objs))).toBeCloseTo(100 - 25 - 4, 6);
    expect(area(combineObjects("intersection", objs.slice(0, 2)))).toBeCloseTo(25, 6);
    expect(area(combineObjects("xor", objs.slice(0, 2)))).toBeCloseTo(150, 6);
    expect(combineObjects("intersection", [red("a", sq(0, 0, 1)), red("b", sq(5, 5, 1))])).toBeNull();
  });

  it("applies the full world matrix (inside groups too)", () => {
    const inner = red("a", sq(0, 0, 10), scale(2));
    const group = { id: "g", kind: "group" as const, name: "g", width: 20, height: 20, matrix: translate(10, 10), children: [inner] };
    const out = combineObjects("union", [group])!;
    expect(out.matrix).toEqual([1, 0, 0, 1, 10, 10]);
    expect(out.width).toBeCloseTo(20, 6);
  });
});

describe("tabs", () => {
  it("splits a loop into evenly spaced pieces with gaps of the tab width", () => {
    const pieces = loopWithTabs(sq(0, 0, 20), { count: 4, width: 2 });
    expect(pieces).toHaveLength(4);
    const lengths = pieces.map(polylineLength);
    for (const l of lengths) expect(l).toBeCloseTo(18, 9);
    expect(lengths.reduce((s, l) => s + l, 0)).toBeCloseTo(80 - 4 * 2, 9);
    // Gaps sit between consecutive pieces and are 2 mm along the loop (straight here).
    for (let i = 0; i < 4; i++) {
      const end = pieces[i][pieces[i].length - 1];
      const next = pieces[(i + 1) % 4][0];
      expect(Math.hypot(next[0] - end[0], next[1] - end[1])).toBeCloseTo(2, 9);
    }
  });

  it("leaves short loops whole and holes uncut by tabs", () => {
    expect(loopWithTabs(sq(0, 0, 5), { count: 2, width: 3 })).toHaveLength(1); // 20 mm < 4·2·3
    const out = ringSetWithTabs(frame, { count: 2, width: 1 });
    expect(out).toHaveLength(3); // outline in 2 pieces + the hole whole
    expect(out[2]).toEqual(sq(5, 5, 10));
  });
});

describe("hatch", () => {
  const holeMin = 5;
  const holeMax = 15;
  it("fills inside the frame with lines at the spacing, never across the hole", () => {
    const lines = hatchPolygons([frame], "lines", 1, 0);
    // y = 0.5 … 19.5: 20 rows; rows through the hole (5.5 … 14.5) split in two → 10 + 2·10 = 30.
    expect(lines).toHaveLength(30);
    const ys = [...new Set(lines.map((l) => l[0][1]))].sort((a, b) => a - b);
    expect(ys).toHaveLength(20);
    for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeCloseTo(1, 9);
    for (const [a, b] of lines) {
      expect(a[1]).toBe(b[1]);
      const lo = Math.min(a[0], b[0]);
      const hi = Math.max(a[0], b[0]);
      const throughHole = a[1] > holeMin && a[1] < holeMax && lo < holeMax && hi > holeMin;
      expect(throughHole).toBe(false);
    }
    // Total burned length = area / spacing.
    expect(lines.reduce((s, l) => s + polylineLength(l), 0)).toBeCloseTo(300, 6);
  });

  it("alternates direction row by row", () => {
    const lines = hatchPolygons([[sq(0, 0, 4)]], "lines", 1, 0);
    expect(lines.map((l) => Math.sign(l[1][0] - l[0][0]))).toEqual([1, -1, 1, -1]);
  });

  it("crosshatch doubles the lines; angled lines stay inside", () => {
    const one = hatchPolygons([frame], "lines", 1, 0);
    const two = hatchPolygons([frame], "crosshatch", 1, 0);
    expect(two).toHaveLength(one.length * 2);
    expect(two.reduce((s, l) => s + polylineLength(l), 0)).toBeCloseTo(600, 6);
    const angled = hatchPolygons([frame], "lines", 0.5, 30);
    expect(angled.reduce((s, l) => s + polylineLength(l), 0)).toBeCloseTo(600, 0);
    for (const l of angled) for (const [x, y] of l) {
      expect(x).toBeGreaterThanOrEqual(-1e-9);
      expect(x).toBeLessThanOrEqual(20 + 1e-9);
      expect(y).toBeGreaterThanOrEqual(-1e-9);
      expect(y).toBeLessThanOrEqual(20 + 1e-9);
    }
  });
});

describe("buildJob with cut and fill options", () => {
  const part = vector("p", [{ stroke: "#FF0000", fill: null, paths: [closed(sq(0, 0, 20)), closed(sq(5, 5, 10)), { closed: false, points: [[0, 30], [20, 30]] }] }], translate(100, 100));

  it("kerf grows outlines and shrinks holes per shape; open lines stay", async () => {
    const job = await buildJob(scene([part]), [row("#FF0000", "cut", { kerf: 0.2 })], { bakeImage: fakeBaker });
    const pls = vectorPass(job.passes[0]).polylines;
    expect(pls).toHaveLength(3);
    const loops = pls.filter((p) => p.length > 2);
    expect(ringsArea(loops)).toBeCloseTo(20.2 * 20.2 - 9.8 * 9.8, 3);
    expect(bounds(loops)).toEqual({ minX: 99.9, minY: 99.9, maxX: 120.1, maxY: 120.1 });
    expect(pls).toContainEqual([[100, 130], [120, 130]]);
    expect(validateJob(job, LASERSAUR)).toEqual([]);
  });

  it("a minus kerf shrinks outlines and grows holes (looser fit)", async () => {
    const job = await buildJob(scene([part]), [row("#FF0000", "cut", { kerf: -0.2 })], { bakeImage: fakeBaker });
    const loops = vectorPass(job.passes[0]).polylines.filter((p) => p.length > 2);
    expect(ringsArea(loops)).toBeCloseTo(19.8 * 19.8 - 10.2 * 10.2, 3);
    expect(bounds(loops)).toEqual({ minX: 100.1, minY: 100.1, maxX: 119.9, maxY: 119.9 });
    expect(stepSummary(row("#F00", "cut", { kerf: -0.1 }))).toContain("kerf -0.1 mm");
  });

  it("a hole drawn as its own object is still a hole; a part cut from the hole is an outline", async () => {
    const plate = vector("plate", [{ stroke: "#FF0000", fill: null, paths: [closed(sq(0, 0, 40))] }], translate(100, 100));
    const hole = vector("hole", [{ stroke: "#FF0000", fill: null, paths: [closed(sq(10, 10, 20))] }], translate(100, 100));
    const coin = vector("coin", [{ stroke: "#FF0000", fill: null, paths: [closed(sq(15, 15, 10))] }], translate(100, 100));
    const job = await buildJob(scene([plate, hole, coin]), [row("#FF0000", "cut", { kerf: 0.2, tabs: { count: 2, width: 1 } })], { bakeImage: fakeBaker });
    const pls = vectorPass(job.passes[0]).polylines;
    // Plate and coin get 2 tabs each; the hole is cut whole.
    expect(pls).toHaveLength(5);
    const whole = pls.filter((p) => p.length === 5);
    expect(whole).toHaveLength(1);
    expect(bounds([whole[0]])).toEqual({ minX: 110.1, minY: 110.1, maxX: 129.9, maxY: 129.9 });
    expect(bounds(pls)).toEqual({ minX: 99.9, minY: 99.9, maxX: 140.1, maxY: 140.1 });
    const total = pls.reduce((s, p) => s + polylineLength(p), 0);
    expect(total).toBeCloseTo(4 * 40.2 - 2 + 4 * 19.8 + 4 * 10.2 - 2, 2);
  });

  it("parts that share an edge both grow; overlapping parts keep their own lines", async () => {
    const a = vector("a", [{ stroke: "#FF0000", fill: null, paths: [closed(sq(0, 0, 10))] }], translate(100, 100));
    const b = vector("b", [{ stroke: "#FF0000", fill: null, paths: [closed(sq(10, 0, 10))] }], translate(100, 100));
    const c = vector("c", [{ stroke: "#FF0000", fill: null, paths: [closed(sq(15, 5, 10))] }], translate(100, 100));
    const job = await buildJob(scene([a, b, c]), [row("#FF0000", "cut", { kerf: 0.2 })], { bakeImage: fakeBaker });
    const pls = vectorPass(job.passes[0]).polylines;
    expect(pls).toHaveLength(3);
    for (const p of pls) expect(polylineLength(p)).toBeCloseTo(4 * 10.2, 3);
  });

  it("tabs are applied after kerf", async () => {
    const job = await buildJob(scene([part]), [row("#FF0000", "cut", { kerf: 0.2, tabs: { count: 4, width: 1 } })], { bakeImage: fakeBaker });
    const pls = vectorPass(job.passes[0]).polylines;
    // Outline in 4 pieces + hole + open line.
    expect(pls).toHaveLength(6);
    const total = pls.reduce((s, p) => s + polylineLength(p), 0);
    expect(total).toBeCloseTo(4 * 20.2 - 4 + 4 * 9.8 + 20, 2);
  });

  it("kerf and tabs only touch cut steps", async () => {
    const plain = await buildJob(scene([part]), [row("#FF0000", "score")], { bakeImage: fakeBaker });
    const withOpts = await buildJob(scene([part]), [row("#FF0000", "score", { kerf: 0.2, tabs: { count: 2, width: 1 } })], { bakeImage: fakeBaker });
    expect(JSON.stringify(withOpts)).toBe(JSON.stringify(plain));
  });

  it("line fill becomes a score pass of lines clipped to the shapes", async () => {
    const filled = vector("f", [{ stroke: null, fill: "#000000", paths: [closed(sq(0, 0, 20)), closed(sq(5, 5, 10))] }], translate(10, 10));
    const job = await buildJob(scene([filled]), [row("#000000", "engrave", { speed: 3000, power: 20, fillStyle: "crosshatch", hatchSpacing: 1 })], { bakeImage: fakeBaker });
    expect(job.passes).toHaveLength(1);
    const pass = vectorPass(job.passes[0]);
    expect(pass.type).toBe("score");
    expect(pass.label).toBe("Crosshatch – Black");
    expect(pass.speed).toBe(3000);
    expect(pass.polylines.reduce((s, p) => s + polylineLength(p), 0)).toBeCloseTo(600, 6);
    expect(validateJob(job, LASERSAUR)).toEqual([]);
    expect(estimateJob(job, LASERSAUR).totalSeconds).toBeGreaterThan((600 / 3000) * 60);
  });

  it("step summaries mention the new options", () => {
    expect(stepSummary(row("#F00", "cut", { kerf: 0.15, tabs: { count: 3, width: 1 } }))).toBe("Cut · 600 mm/min · 80% · kerf 0.15 mm · 3 tabs");
    expect(stepSummary(row("#F00", "engrave", { fillStyle: "lines", hatchAngle: 45 }))).toBe("Raster · 600 mm/min · 80% · line fill 0.3 mm · 45°");
  });
});

describe("rows without the new fields", () => {
  const ids = seqIds();
  const objects = [
    vector(ids(), [{ stroke: "#FF0000", fill: null, paths: [closed(sq(0, 0, 20)), closed(sq(5, 5, 10)), { closed: false, points: [[0, 30], [20, 30]] }] }], compose(translate(100, 50), rotate(30), scale(1.5))),
    vector(ids(), [{ stroke: "#0000FF", fill: "#000000", paths: [closed([[0, 0], [10, 0], [5, 8]]), { closed: false, points: [[0, 9], [10, 9], [10, 12]] }] }], translate(200, 200)),
  ];
  const rows = [
    row("#000000", "engrave", { speed: 3000, power: 20, direction: "vertical", bidirectional: false }),
    row("#0000FF", "score", { speed: 1500, power: 30 }),
    row("#FF0000", "cut", { passes: 2 }),
  ];

  it("build byte-identical jobs to before (golden)", async () => {
    const job = await buildJob(scene(objects), rows, { bakeImage: fakeBaker });
    // insideFirst (cut order, tested in job.test.ts) arrived after this golden was recorded.
    expect(job.passes.find((p) => p.type === "cut")).toMatchObject({ insideFirst: true });
    expect(JSON.stringify(job, (k, v) => (k === "insideFirst" ? undefined : v))).toBe(GOLDEN);
  });

  it("match rows with every new option explicitly off", async () => {
    const off: Partial<OperationRow> = { kerf: 0, tabs: { count: 0, width: 1 }, fillStyle: "raster", hatchSpacing: 0.5, hatchAngle: 10 };
    const a = await buildJob(scene(objects), rows, { bakeImage: fakeBaker });
    const b = await buildJob(scene(objects), rows.map((r) => ({ ...r, ...off })), { bakeImage: fakeBaker });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });
});

// Built by the pre-change lib/job/build.ts (commit 5541b91) from the scene above.
const GOLDEN =
  "{\"format\":\"greenhill-job\",\"version\":1,\"name\":\"test\",\"airAssist\":true,\"passes\":[{\"type\":\"engrave-fill\",\"speed\":3000,\"power\":20,\"repeat\":1,\"label\":\"Raster \u2013 Black\",\"pxsize\":0.2,\"direction\":\"vertical\",\"bidirectional\":false,\"polygons\":[[[[200,200],[210,200],[205,208],[200,200]],[[200,209],[210,209],[210,212],[200,209]]]]},{\"type\":\"score\",\"speed\":1500,\"power\":30,\"repeat\":1,\"label\":\"Score \u2013 Blue\",\"polylines\":[[[200,200],[210,200],[205,208],[200,200]],[[200,209],[210,209],[210,212]]]},{\"type\":\"cut\",\"speed\":600,\"power\":80,\"repeat\":2,\"label\":\"Cut \u2013 Red\",\"polylines\":[[[100,50],[125.981,65],[110.981,90.981],[85,75.981],[100,50]],[[102.745,60.245],[115.736,67.745],[108.236,80.736],[95.245,73.236],[102.745,60.245]],[[77.5,88.971],[103.481,103.971]]]}]}";
