import { describe, expect, it } from "vitest";
import { IDENTITY, translate } from "@/lib/geometry";
import { connectedIds, sameColorIds } from "@/lib/selectRelated";
import type { VectorObject } from "@/lib/scene";

const rect = (id: string, x: number, y: number, w: number, h: number, color = "#FF0000", fill = false): VectorObject => ({
  id, kind: "vector", name: id, width: w, height: h, matrix: translate(x, y),
  shapes: [{ stroke: color, fill: fill ? color : null, paths: [{ closed: true, points: [[0, 0], [w, 0], [w, h], [0, h]] }] }],
});
const line = (id: string, a: [number, number], b: [number, number], color = "#FF0000"): VectorObject => ({
  id, kind: "vector", name: id, width: 1, height: 1, matrix: IDENTITY,
  shapes: [{ stroke: color, fill: null, paths: [{ closed: false, points: [a, b] }] }],
});

describe("select all connected", () => {
  it("follows a chain of touching shapes but not separate ones", () => {
    const objs = [rect("a", 0, 0, 10, 10), rect("b", 10, 0, 10, 10), rect("c", 20, 5, 10, 10), rect("far", 100, 100, 5, 5)];
    expect(connectedIds(objs, IDENTITY, ["a"])).toEqual(["a", "b", "c"]);
  });

  it("counts lines that cross in the middle, and a near miss under the tolerance", () => {
    const objs = [line("h", [0, 5], [10, 5]), line("v", [5, 0], [5, 10]), line("near", [10.03, 5], [20, 5]), line("gap", [21, 5], [30, 5])];
    expect(connectedIds(objs, IDENTITY, ["h"])).toEqual(["h", "v", "near"]);
  });

  it("an outline inside another without touching isn't connected, unless the outer one is filled", () => {
    expect(connectedIds([rect("outer", 0, 0, 50, 50), rect("inner", 10, 10, 5, 5)], IDENTITY, ["outer"])).toEqual(["outer"]);
    expect(connectedIds([rect("outer", 0, 0, 50, 50, "#000000", true), rect("inner", 10, 10, 5, 5)], IDENTITY, ["inner"])).toEqual(["outer", "inner"]);
  });

  it("keeps the order of the level and the existing selection", () => {
    const objs = [rect("x", 0, 0, 10, 10), rect("y", 10, 0, 10, 10), rect("z", 200, 0, 10, 10)];
    expect(connectedIds(objs, IDENTITY, ["z", "y"])).toEqual(["x", "y", "z"]);
  });
});

describe("select all of same path", () => {
  it("adds every object drawn in the same color", () => {
    const objs = [rect("r1", 0, 0, 5, 5), rect("b1", 10, 0, 5, 5, "#0000FF"), rect("r2", 20, 0, 5, 5), rect("b2", 30, 0, 5, 5, "#0000FF")];
    expect(sameColorIds(objs, ["r1"])).toEqual(["r1", "r2"]);
    expect(sameColorIds(objs, ["b2"])).toEqual(["b1", "b2"]);
  });
});
