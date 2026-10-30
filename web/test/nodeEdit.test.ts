import { describe, expect, it } from "vitest";
import { translate } from "@/lib/geometry";
import { deleteNode, insertNode, moveNode, nodeList, refit, simplifyObject, simplifyPoints } from "@/lib/editor/nodeEdit";
import { objectBounds, type VectorObject } from "@/lib/scene";
import { shapeObject } from "@/lib/shapes";

const square = (): VectorObject => ({
  id: "sq", kind: "vector", name: "sq", width: 10, height: 10, matrix: translate(100, 50),
  shapes: [{ stroke: "#FF0000", fill: null, paths: [{ closed: true, points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }] }],
});

describe("point editing", () => {
  it("lists a closed ring's points once and keeps it closed when the first point moves", () => {
    const o = square();
    expect(nodeList(o)).toHaveLength(4);
    const moved = moveNode(o, { shape: 0, path: 0, index: 0 }, [-5, -5]);
    const pts = moved.shapes[0].paths[0].points;
    expect(pts[0]).toEqual([-5, -5]);
    expect(pts[pts.length - 1]).toEqual([-5, -5]);
  });

  it("refits the box without moving anything on the bed", () => {
    const moved = refit(moveNode(square(), { shape: 0, path: 0, index: 0 }, [-5, -5]));
    const b = objectBounds(moved);
    expect([b.minX, b.minY, b.maxX, b.maxY]).toEqual([95, 45, 110, 60]);
    expect(moved.width).toBe(15);
    expect(moved.shapes[0].paths[0].points[0]).toEqual([0, 0]);
  });

  it("adds a point on the nearest line and deletes points", () => {
    const added = insertNode(square(), [5, 0.2], 0.5)!;
    expect(added.ref).toEqual({ shape: 0, path: 0, index: 1 });
    expect(nodeList(added.obj)).toHaveLength(5);
    expect(added.obj.shapes[0].paths[0].points[1]).toEqual([5, 0]);
    expect(insertNode(square(), [5, 5], 0.5)).toBeNull();
    let o = square();
    o = deleteNode(o, { shape: 0, path: 0, index: 3 });
    expect(nodeList(o)).toHaveLength(3);
    o = deleteNode(o, { shape: 0, path: 0, index: 0 });
    expect(o.shapes).toHaveLength(0); // two points can't make a closed shape
  });

  it("simplifies a flattened circle but keeps a square's corners", () => {
    expect(simplifyPoints([[0, 0], [5, 0.01], [10, 0], [10, 10]], 0.1)).toEqual([[0, 0], [10, 0], [10, 10]]);
    const sq = simplifyObject(square(), 0.1);
    expect(nodeList(sq)).toHaveLength(4);
    const circle = shapeObject({ kind: "ellipse", width: 50, height: 50 }, "#FF0000");
    const before = nodeList(circle).length;
    const after = nodeList(simplifyObject(circle, 0.5)).length;
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThanOrEqual(8);
  });
});
