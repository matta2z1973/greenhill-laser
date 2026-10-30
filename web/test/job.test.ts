import { describe, expect, it } from "vitest";
import { compose, rotate, scale, translate, type Mat } from "@/lib/geometry";
import { buildJob, estimateJob, imagePlan, validateJob, type GreenhillJob, type ImageBaker } from "@/lib/job";
import { LASERSAUR } from "@/lib/machine";
import type { ImageObject, OperationRow, Scene, VectorObject, VectorShape } from "@/lib/scene";

const square = (x: number, y: number, s: number) => ({
  closed: true,
  points: [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]] as [number, number][],
});

function vector(id: string, shapes: VectorShape[], matrix: Mat, size = 10): VectorObject {
  return { id, kind: "vector", name: id, width: size, height: size, shapes, matrix };
}

const row = (id: string, color: string, operation: OperationRow["operation"], extra: Partial<OperationRow> = {}): OperationRow => ({
  id,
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

describe("buildJob", () => {
  it("applies the full matrix: rotate 90° then scale ×2, then move", async () => {
    // Local 10×10 square; M = translate(100,50) · scale(2) · rotate(90)
    const m = compose(translate(100, 50), scale(2), rotate(90));
    const obj = vector("a", [{ stroke: "#FF0000", fill: null, paths: [square(0, 0, 10)] }], m);
    const job = await buildJob(scene([obj]), [row("r", "#FF0000", "cut")], { bakeImage: fakeBaker });
    expect(job.passes).toHaveLength(1);
    const pass = job.passes[0];
    expect(pass.type).toBe("cut");
    if (pass.type !== "cut") return;
    // (0,0)→(100,50); (10,0) rotates to (0,10) → ×2 (0,20) → (100,70); (10,10) → (-10,10)·2 → (80,70)
    expect(pass.polylines[0]).toEqual([[100, 50], [100, 70], [80, 70], [80, 50], [100, 50]]);
  });

  it("emits even-odd polygons with closed rings for engrave-fill", async () => {
    const donut: VectorShape = { stroke: null, fill: "#0000FF", paths: [square(0, 0, 10), square(3, 3, 4)] };
    const obj = vector("a", [donut], translate(20, 20));
    const job = await buildJob(scene([obj]), [row("r", "#0000FF", "engrave", { speed: 3000, power: 20 })], { bakeImage: fakeBaker });
    const pass = job.passes[0];
    expect(pass.type).toBe("engrave-fill");
    if (pass.type !== "engrave-fill") return;
    expect(pass.pxsize).toBe(0.2);
    expect(pass.polygons).toHaveLength(1); // one polygon…
    expect(pass.polygons[0]).toHaveLength(2); // …with the hole as a second ring
    for (const ring of pass.polygons[0]) expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(pass.polygons[0][1][0]).toEqual([23, 23]);
  });

  it("closes open subpaths of filled shapes but skips open strokes in engrave-fill", async () => {
    const openFilled: VectorShape = { stroke: null, fill: "#00FF00", paths: [{ closed: false, points: [[0, 0], [10, 0], [10, 10]] }] };
    const openStroke: VectorShape = { stroke: "#00FF00", fill: null, paths: [{ closed: false, points: [[0, 0], [5, 5]] }] };
    const job = await buildJob(scene([vector("a", [openFilled, openStroke], translate(1, 1))]), [row("r", "#00FF00", "engrave")], { bakeImage: fakeBaker });
    const pass = job.passes[0];
    if (pass.type !== "engrave-fill") throw new Error("expected engrave-fill");
    expect(pass.polygons).toEqual([[[[1, 1], [11, 1], [11, 11], [1, 1]]]]);
  });

  it("follows row order, maps passes→repeat, and skips ignored rows", async () => {
    const shapes: VectorShape[] = [
      { stroke: "#FF0000", fill: null, paths: [square(0, 0, 5)] },
      { stroke: "#000000", fill: null, paths: [square(1, 1, 2)] },
      { stroke: "#00FF00", fill: null, paths: [square(2, 2, 1)] },
    ];
    const rows = [row("1", "#000000", "score", { passes: 2 }), row("2", "#00FF00", "ignore"), row("3", "#FF0000", "cut")];
    const job = await buildJob(scene([vector("a", shapes, translate(10, 10))]), rows, { bakeImage: fakeBaker });
    expect(job.passes.map((p) => [p.type, p.repeat])).toEqual([["score", 2], ["cut", 1]]);
    expect(job).toMatchObject({ format: "greenhill-job", version: 1, name: "test", airAssist: true });
  });

  it("asks for inside-first order on cut passes only", async () => {
    const shape: VectorShape = { stroke: "#FF0000", fill: null, paths: [square(0, 0, 10), square(3, 3, 4)] };
    const lines: VectorShape = { stroke: "#0000FF", fill: null, paths: [square(0, 0, 10)] };
    const obj = vector("a", [shape, lines], translate(20, 20));
    const job = await buildJob(scene([obj]), [row("c", "#FF0000", "cut"), row("s", "#0000FF", "score")], { bakeImage: fakeBaker });
    expect(job.passes.map((p) => [p.type, "insideFirst" in p ? p.insideFirst : undefined])).toEqual([
      ["cut", true],
      ["score", undefined],
    ]);
  });

  it("bakes rotated images into their axis-aligned bounding box", async () => {
    const img: ImageObject = {
      id: "img", kind: "image", name: "photo", src: "data:image/png;base64,xx",
      pxWidth: 200, pxHeight: 100, width: 20, height: 10,
      matrix: compose(translate(100, 100), rotate(90)),
    };
    const plan = imagePlan(img, 0.1);
    // A 20×10 image rotated 90° about its top-left occupies x∈[90,100], y∈[100,120]
    expect(plan.box).toEqual({ x: 90, y: 100, width: 10, height: 20 });
    expect(plan.pxPerMm).toBeCloseTo(10, 6);

    const seen: unknown[] = [];
    const job = await buildJob(
      scene([img]),
      [{ id: "r", source: { kind: "image", objectId: "img" }, operation: "engrave", speed: 3000, power: 40, passes: 1, pxsize: 0.1 }],
      { bakeImage: async (req) => { seen.push(req.box); return "data:image/png;base64,BAKED"; } },
    );
    expect(seen).toEqual([{ x: 90, y: 100, width: 10, height: 20 }]);
    expect(job.passes[0]).toMatchObject({ type: "engrave-image", pxsize: 0.1, images: [{ data: "data:image/png;base64,BAKED", x: 90, y: 100, width: 10, height: 20 }] });
  });
});

describe("validateJob", () => {
  const base = (passes: GreenhillJob["passes"]): GreenhillJob => ({ format: "greenhill-job", version: 1, name: "t", passes });

  it("accepts the example from docs/job-format.md", () => {
    const job = base([
      { type: "engrave-fill", speed: 3000, power: 20, pxsize: 0.2, polygons: [[[[20, 20], [40, 20], [40, 40], [20, 40], [20, 20]]]] },
      { type: "cut", speed: 600, power: 80, repeat: 1, polylines: [[[10, 10], [50, 10], [50, 50], [10, 50], [10, 10]]] },
    ]);
    expect(validateJob(job, LASERSAUR)).toEqual([]);
  });

  it("rejects geometry outside the bed with a readable message", () => {
    const errors = validateJob(base([{ type: "cut", speed: 600, power: 80, label: "Cut – Red", polylines: [[[1200, 10], [1230.5, 10]]] }]), LASERSAUR);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/Step 1 \(Cut – Red\): part of the design is outside the 1220 × 610 mm bed/);
    expect(errors[0]).toMatch(/x 1230\.5/);
  });

  it("checks the optional inside-first flag", () => {
    const cut = (insideFirst: unknown) => base([{ type: "cut", speed: 600, power: 80, insideFirst, polylines: [[[0, 0], [5, 5]]] } as never]);
    expect(validateJob(cut(true), LASERSAUR)).toEqual([]);
    expect(validateJob(cut("yes"), LASERSAUR)[0]).toMatch(/inside-first must be on or off/);
  });

  it("accepts points exactly on the bed edge", () => {
    expect(validateJob(base([{ type: "cut", speed: 1, power: 0, polylines: [[[0, 0], [1220, 610]]] }]), LASERSAUR)).toEqual([]);
  });

  it("rejects images that hang off the bed, and negative coordinates", () => {
    const errs = validateJob(base([
      { type: "engrave-image", speed: 3000, power: 40, pxsize: 0.1, images: [{ data: "data:image/png;base64,x", x: 1200, y: 0, width: 30, height: 10 }] },
      { type: "score", speed: 600, power: 10, polylines: [[[-0.5, 5], [5, 5]]] },
    ]), LASERSAUR);
    expect(errs).toHaveLength(2);
  });

  it("checks speed, power, pxsize, format and pass types", () => {
    const errs = validateJob(base([
      { type: "cut", speed: 0, power: 101, polylines: [] },
      { type: "engrave-fill", speed: 100, power: 50, pxsize: 0, polygons: [] },
    ]), LASERSAUR);
    expect(errs.join("\n")).toMatch(/speed must be more than 0/);
    expect(errs.join("\n")).toMatch(/power must be between 0 and 100/);
    expect(errs.join("\n")).toMatch(/pxsize/);
    expect(validateJob({ ...base([]), version: 2 } as unknown as GreenhillJob, LASERSAUR)).toHaveLength(1);
    expect(validateJob(base([{ type: "laser", speed: 1, power: 1 } as never]), LASERSAUR)[0]).toMatch(/unknown operation/);
  });
});

describe("estimateJob", () => {
  it("adds cutting length/speed, travel/seek and raster lines", () => {
    const job: GreenhillJob = {
      format: "greenhill-job", version: 1, name: "t",
      passes: [
        { type: "cut", speed: 600, power: 80, repeat: 2, polylines: [[[0, 0], [600, 0]]] }, // 1 min ×2
        { type: "engrave-image", speed: 1000, power: 30, pxsize: 1, images: [{ data: "", x: 0, y: 0, width: 80, height: 10 }] }, // 10 lines × 100 mm
      ],
    };
    const est = estimateJob(job, { seekRate: 6000, rasterLeadIn: 10 });
    expect(est.passes[0].seconds).toBeCloseTo(120, 6);
    expect(est.passes[1].seconds).toBeCloseTo(60, 6);
  });
});
