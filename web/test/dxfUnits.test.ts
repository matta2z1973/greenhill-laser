import { beforeEach, describe, expect, it } from "vitest";
import { formatSize, unitChoices, useDxfUnits } from "@/lib/editor/dxfUnitsStore";
import { useEditor } from "@/lib/editor/store";
import { parseDxf } from "@/lib/import/dxf";
import { designToObjects, placeOnBed } from "@/lib/import/place";
import { objectsBounds } from "@/lib/scene";

// A unitless 40 × 20 rectangle.
const rect = (units?: number) =>
  (units === undefined ? "" : `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n${units}\n0\nENDSEC\n`) +
  "0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n8\n0\n90\n4\n70\n1\n10\n0\n20\n0\n10\n40\n20\n0\n10\n40\n20\n20\n10\n0\n20\n20\n0\nENDSEC\n0\nEOF\n";

function importRect(text: string) {
  const design = parseDxf(text);
  const [obj] = placeOnBed(designToObjects(design, "rect"), [590, 295], { width: 1220, height: 610 }, "rect.dxf").objects;
  useEditor.getState().addObjects([obj]);
  useDxfUnits.getState().push({ objectId: obj.id, fileName: "rect.dxf", text, fileUnits: design.dxfUnits!, unitMm: 1 });
  return obj.id;
}

const size = (id: string) => {
  const b = objectsBounds(useEditor.getState().scene.objects.filter((o) => o.id === id));
  return { w: b.maxX - b.minX, h: b.maxY - b.minY, cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2 };
};

describe("DXF units box", () => {
  beforeEach(() => {
    useEditor.getState().newDesign();
    useDxfUnits.setState({ queue: [] });
  });

  it("offers mm and in, plus the file's own unit when it's another one", () => {
    expect(unitChoices(0).map((c) => c.label)).toEqual(["mm", "in"]);
    expect(unitChoices(1).map((c) => c.label)).toEqual(["mm", "in"]);
    expect(unitChoices(5).map((c) => c.label)).toEqual(["mm", "in", "cm"]);
    expect(formatSize(101.6, 50.8, 25.4, "in")).toBe("4.00 × 2.00 in");
    expect(formatSize(40, 20, 1, "mm")).toBe("40.0 × 20.0 mm");
  });

  it("rescales live about the centre, keeps the id and selection, and undoes in one step", () => {
    const id = importRect(rect());
    const before = size(id);
    expect(before.w).toBeCloseTo(40);
    useDxfUnits.getState().setUnits(25.4);
    const after = size(id);
    expect(after.w).toBeCloseTo(1016);
    expect(after.h).toBeCloseTo(508);
    expect(after.cx).toBeCloseTo(before.cx); // still fits the bed, so not clamped
    expect(after.cy).toBeCloseTo(before.cy);
    expect(useEditor.getState().selection).toEqual([id]);
    useDxfUnits.getState().setUnits(1);
    expect(size(id).w).toBeCloseTo(40);
    useDxfUnits.getState().setUnits(25.4);
    useEditor.getState().undo(); // the toggles merge into one step
    expect(size(id).w).toBeCloseTo(40);
  });

  it("Accept moves on to the next DXF; a removed design closes its box", () => {
    importRect(rect(4));
    const second = importRect(rect(1));
    expect(useDxfUnits.getState().queue).toHaveLength(2);
    useDxfUnits.getState().done();
    expect(useDxfUnits.getState().queue[0].objectId).toBe(second);
    useEditor.getState().newDesign();
    useDxfUnits.getState().setUnits(25.4); // its design is gone
    expect(useDxfUnits.getState().queue).toEqual([]);
  });
});
