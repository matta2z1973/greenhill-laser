import { describe, expect, it } from "vitest";
import { translate } from "@/lib/geometry";
import { adjustLevel, bayerMatrix, dither, floydSteinberg, isDefaultPhoto, processPhoto, rasterGrid, toGray, type DitherAlgorithm } from "@/lib/image/photo";
import { buildJob, estimatePass, imagePlan, validateJob, type GreenhillJob, type ImageBaker } from "@/lib/job";
import { sceneFromJob } from "@/lib/job/rebuild";
import { LASERSAUR } from "@/lib/machine";
import { OPERATION_LABEL, stepSummary } from "@/lib/operations";
import type { ImageObject, OperationRow, VectorObject } from "@/lib/scene";

const solid = (w: number, h: number, v: number, a = 255) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? a : v));

describe("photo processing", () => {
  it("dithers to pure black and white, keeping the average tone", () => {
    const w = 64, h = 64;
    const gray = new Float32Array(w * h).fill(64); // 25% gray-ish → mostly black
    const out = floydSteinberg(gray, w, h);
    expect(new Set(out)).toEqual(new Set([0, 255]));
    const mean = out.reduce((s, v) => s + v, 0) / out.length;
    expect(mean).toBeGreaterThan(54);
    expect(mean).toBeLessThan(74);
    // processPhoto in dither mode: RGB channels only ever 0 or 255, opaque
    const rgba = processPhoto(solid(16, 8, 128), 16, 8, { mode: "dither" });
    for (let i = 0; i < rgba.length; i += 4) {
      expect([0, 255]).toContain(rgba[i]);
      expect(rgba[i + 3]).toBe(255);
    }
  });

  it("inverts", () => {
    expect(processPhoto(solid(2, 2, 255), 2, 2, { invert: true })[0]).toBe(0);
    expect(processPhoto(solid(2, 2, 0), 2, 2, { invert: true })[0]).toBe(255);
  });

  it("applies brightness and contrast around mid-gray", () => {
    expect(adjustLevel(128, 0, 0)).toBeCloseTo(128, 6);
    expect(adjustLevel(100, 20, 0)).toBeCloseTo(151, 6); // +20 → +51 levels
    expect(adjustLevel(100, 100, 0)).toBe(255); // clamped
    expect(adjustLevel(200, 0, 50)).toBeGreaterThan(200); // more contrast pushes away from 128
    expect(adjustLevel(60, 0, 50)).toBeLessThan(60);
    expect(adjustLevel(200, 0, -100)).toBeCloseTo(128, 6); // no contrast at all
  });

  it("composites transparency onto white and uses the agent's gray weights", () => {
    expect(toGray(solid(1, 1, 0, 0), 1)[0]).toBe(255); // transparent = laser off
    expect(toGray(Uint8ClampedArray.from([255, 0, 0, 255]), 1)[0]).toBeCloseTo(76.245, 3); // Pillow "L"
    expect(isDefaultPhoto(undefined)).toBe(true);
    expect(isDefaultPhoto({ brightness: 5 })).toBe(false);
  });

  // Left-to-right ramp 0…255, w × h, as RGBA.
  const ramp = (w: number, h: number) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : Math.round((((i >> 2) % w) * 255) / (w - 1))));
  const art = (rgba: Uint8ClampedArray, w: number, h: number) => Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (rgba[(y * w + x) * 4] ? "#" : ".")).join(""));
  const mean = (a: Uint8ClampedArray) => a.reduce((s, v) => s + v, 0) / a.length;
  const ALGORITHMS: DitherAlgorithm[] = ["floyd-steinberg", "atkinson", "jarvis", "stucki", "sierra", "ordered", "threshold"];

  it("keeps legacy dither (no algorithm) byte-identical to the pre-choice Floyd–Steinberg", () => {
    // Captured from the single-algorithm code before dither choices existed.
    const legacy = [".......#.#.#############", ".....#..#.#.#.##########", "......#..#.####.########", ".......#.#.#.###########", "....#..#.#.##.##########", "......#..#.#.###########"];
    const opts = { mode: "dither" as const, brightness: 10, contrast: 20 };
    expect(art(processPhoto(ramp(24, 6), 24, 6, opts), 24, 6)).toEqual(legacy);
    expect(processPhoto(ramp(24, 6), 24, 6, { ...opts, dither: "floyd-steinberg" })).toEqual(processPhoto(ramp(24, 6), 24, 6, opts));
  });

  it("every dither algorithm outputs only black and white", () => {
    for (const a of ALGORITHMS) {
      const rgba = processPhoto(ramp(40, 12), 40, 12, { mode: "dither", dither: a });
      for (let i = 0; i < rgba.length; i += 4) {
        expect([0, 255], a).toContain(rgba[i]);
        expect(rgba[i + 3]).toBe(255);
      }
      expect(mean(dither(new Float32Array(32 * 32).fill(128), 32, 32, a)), a).toBeGreaterThan(80); // roughly keeps mid-gray
    }
  });

  it("threshold splits a ramp at the midpoint", () => {
    const rows = art(processPhoto(ramp(16, 2), 16, 2, { mode: "dither", dither: "threshold" }), 16, 2);
    expect(rows).toEqual(["........########", "........########"]); // 0…119 black, 136…255 white
  });

  it("ordered dither turns flat 50 % gray into a regular half-black tile", () => {
    const w = 16, h = 16;
    const out = dither(new Float32Array(w * h).fill(128), w, h, "ordered");
    expect(out.filter((v) => v === 0).length).toBe((w * h) / 2);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) expect(out[y * w + x]).toBe(out[(y % 8) * w + (x % 8)]); // repeats every 8 px
    expect(new Set(bayerMatrix(8).flat()).size).toBe(64); // every level once
  });

  it("Atkinson drops some error, so near-black and near-white clip to solid", () => {
    const w = 64, h = 64;
    const dark = new Float32Array(w * h).fill(24), light = new Float32Array(w * h).fill(231);
    const whites = (a: Uint8ClampedArray) => a.filter((v) => v === 255).length;
    expect(whites(dither(dark, w, h, "atkinson"))).toBeLessThan(whites(floydSteinberg(dark, w, h)));
    expect(whites(dither(light, w, h, "atkinson"))).toBeGreaterThan(whites(floydSteinberg(light, w, h)));
  });

  it("bakes every dither pattern at the agent's raster grid", () => {
    for (const a of ALGORITHMS) expect(imagePlan(image, 0.2, { photo: { mode: "dither", dither: a } }).pixels).toEqual({ width: 200, height: 50 });
  });

  it("matches the agent's raster grid (pxsize/2 along a line, pxsize between lines)", () => {
    expect(rasterGrid(10, 5, 0.2)).toEqual({ width: 100, height: 25 });
    expect(rasterGrid(10, 5, 0.2, "vertical")).toEqual({ width: 50, height: 50 });
    expect(rasterGrid(0.3, 0.3, 0.1)).toEqual({ width: 6, height: 3 }); // no 2.999… → 2
  });
});

const image: ImageObject = { id: "img", kind: "image", name: "photo", src: "data:image/png;base64,x", pxWidth: 100, pxHeight: 50, width: 100, height: 50, matrix: [0.2, 0, 0, 0.2, 10, 10] };

describe("baking plans", () => {
  it("bakes dithered photos at exactly the raster grid", () => {
    const plan = imagePlan(image, 0.2, { photo: { mode: "dither" } });
    expect(plan.box).toEqual({ x: 10, y: 10, width: 20, height: 10 });
    expect(plan.pixels).toEqual({ width: 200, height: 50 });
    expect(imagePlan(image, 0.2, { photo: { mode: "dither" }, direction: "vertical" }).pixels).toEqual({ width: 100, height: 100 });
  });

  it("only sends photo options that change something", () => {
    expect(imagePlan(image, 0.2)).not.toHaveProperty("photo");
    const g = imagePlan(image, 0.2, { photo: { brightness: 10 } });
    expect(g.photo).toMatchObject({ mode: "grayscale", brightness: 10 });
    expect(g).not.toHaveProperty("pixels");
  });
});

describe("raster options in jobs", () => {
  const sq: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const shape: VectorObject = { id: "v", kind: "vector", name: "v", width: 10, height: 10, matrix: translate(5, 5), shapes: [{ stroke: null, fill: "#0000FF", paths: [{ closed: true, points: sq }] }] };
  const row = (extra: Partial<OperationRow>): OperationRow => ({ id: "r", source: { kind: "color", color: "#0000FF" }, operation: "engrave", speed: 3000, power: 20, passes: 1, pxsize: 0.2, ...extra });
  const seen: unknown[] = [];
  const bake: ImageBaker = async (r) => (seen.push(r), "data:image/png;base64,QQ==");

  it("are omitted at their defaults and written otherwise", async () => {
    const plain = await buildJob({ name: "t", objects: [shape] }, [row({})], { bakeImage: bake });
    expect(plain.passes[0]).not.toHaveProperty("direction");
    expect(plain.passes[0]).not.toHaveProperty("bidirectional");
    expect(plain.passes[0].label).toBe("Raster – Blue");

    const custom = await buildJob({ name: "t", objects: [shape, image] }, [row({ direction: "vertical", bidirectional: false }), { ...row({ bidirectional: false, photo: { mode: "dither", invert: true } }), id: "i", source: { kind: "image", objectId: "img" } }], { bakeImage: bake });
    expect(custom.passes[0]).toMatchObject({ type: "engrave-fill", direction: "vertical", bidirectional: false });
    expect(custom.passes[1]).toMatchObject({ type: "engrave-image", bidirectional: false });
    expect(custom.passes[1]).not.toHaveProperty("direction");
    expect(seen.at(-1)).toMatchObject({ photo: { mode: "dither", invert: true }, pixels: { width: 200, height: 50 } }); // 20 mm ÷ 0.1, 10 mm ÷ 0.2
    expect(validateJob(custom, LASERSAUR)).toEqual([]);
  });

  it("survive the job → scene rebuild", async () => {
    const job = await buildJob({ name: "t", objects: [shape] }, [row({ direction: "vertical", bidirectional: false })], { bakeImage: bake });
    const scene = sceneFromJob(job, { materialId: "plywood-3mm" });
    expect(scene.operations[0]).toMatchObject({ direction: "vertical", bidirectional: false });
    expect((await buildJob(scene, scene.operations, { bakeImage: bake })).passes).toEqual(job.passes);
  });

  it("are validated like the agent does", () => {
    const job = { format: "greenhill-job", version: 1, name: "t", passes: [{ type: "engrave-fill", speed: 1, power: 1, pxsize: 1, polygons: [], direction: "diagonal", bidirectional: "yes" }] } as unknown as GreenhillJob;
    const errs = validateJob(job, LASERSAUR).join("\n");
    expect(errs).toMatch(/horizontal or vertical/);
    expect(errs).toMatch(/two-direction/);
  });

  it("change the time estimate: vertical swaps axes, one-direction adds the return moves", () => {
    const m = { seekRate: 6000, rasterLeadIn: 10 };
    const pass = { type: "engrave-image" as const, speed: 1000, power: 30, pxsize: 1, images: [{ data: "", x: 0, y: 0, width: 80, height: 10 }] };
    expect(estimatePass(pass, m)).toBeCloseTo(60, 6); // 10 lines × 100 mm
    expect(estimatePass({ ...pass, direction: "vertical" }, m)).toBeCloseTo(144, 6); // 80 lines × 30 mm
    expect(estimatePass({ ...pass, bidirectional: false }, m)).toBeCloseTo(60 + 10, 6); // + 10 × 100 mm at 6000
  });
});

describe("Raster naming", () => {
  it("calls engraving 'Raster' wherever students see it", () => {
    expect(OPERATION_LABEL.engrave).toBe("Raster");
    expect(stepSummary({ operation: "engrave", speed: 6000, power: 30, passes: 1, pxsize: 0.2, direction: "vertical", bidirectional: false, photo: { mode: "dither" } })).toBe(
      "Raster · 6000 mm/min · 30% · 0.2 mm gap · vertical · one-direction · dithered",
    );
  });
});
