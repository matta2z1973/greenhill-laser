import { describe, expect, it } from "vitest";
import { parsePdf } from "@/lib/import/pdf";
import { ImportError } from "@/lib/import/types";
import { pdfjsNode, makePdf } from "./pdfHelper";
import { fixtureBytes, shapeBounds } from "./helpers";

const PT = 25.4 / 72;
const parse = (pages: Parameters<typeof makePdf>[0], name = "test.ai") => parsePdf(makePdf(pages), pdfjsNode, name);

describe("Illustrator .ai / PDF import", () => {
  it("converts points to mm and flips y (origin top-left of the artboard)", async () => {
    const d = await parse([{ content: "1 0 0 RG 0 0 m 72 0 l S", mediaBox: [0, 0, 144, 72] }]);
    expect(d.shapes).toHaveLength(1);
    const s = d.shapes[0];
    expect(s).toMatchObject({ stroke: "#FF0000", fill: null });
    // PDF y = 0 is the bottom edge → 72 pt (25.4 mm) down from the top in our space.
    expect(s.paths[0].points.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)])).toEqual([[0, 25.4], [25.4, 25.4]]);
    expect(s.paths[0].closed).toBe(false);
  });

  it("flattens Béziers within tolerance and keeps their end points", async () => {
    const d = await parse([{ content: "0 0 1 RG 10 10 m 10 60 60 60 60 10 c S", mediaBox: [0, 0, 100, 100] }]);
    const pts = d.shapes[0].paths[0].points;
    expect(d.shapes[0].stroke).toBe("#0000FF");
    expect(pts.length).toBeGreaterThan(10);
    expect(pts[0][0]).toBeCloseTo(10 * PT, 6);
    expect(pts[pts.length - 1][0]).toBeCloseTo(60 * PT, 6);
    // Curve peak at y = 47.5 pt (PDF, up) → (100 − 47.5) pt down.
    expect(Math.min(...pts.map((p) => p[1]))).toBeCloseTo((100 - 47.5) * PT, 1);
  });

  it("reads rectangles (re) as closed filled shapes", async () => {
    const d = await parse([{ content: "0 g 100 10 20 30 re f", mediaBox: [0, 0, 200, 100] }]);
    const s = d.shapes[0];
    expect(s).toMatchObject({ fill: "#000000", stroke: null });
    expect(s.paths[0].closed).toBe(true);
    const b = shapeBounds(s);
    expect([b.minX, b.minY, b.maxX, b.maxY].map((v) => +(v / PT).toFixed(4))).toEqual([100, 60, 120, 90]);
  });

  it("keeps an even-odd compound path (outer + hole) as one shape, with CMYK colour", async () => {
    const d = await parse([{ content: "0 0 0 1 k 0 0 50 50 re 10 10 30 30 re f*", mediaBox: [0, 0, 100, 100] }]);
    expect(d.shapes).toHaveLength(1);
    expect(d.shapes[0].paths).toHaveLength(2);
    expect(d.shapes[0].fill).toMatch(/^#[0-9A-F]{6}$/);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(d.shapes[0].fill!.slice(i, i + 2), 16));
    expect(Math.max(r, g, b)).toBeLessThan(80); // CMYK K=1 → (near) black
  });

  it("converts CMYK and RGB stroke colours", async () => {
    const d = await parse([{ content: "0 1 1 0 K 0 0 m 10 0 l S 0 1 0 RG 0 5 m 10 5 l S", mediaBox: [0, 0, 20, 20] }]);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(d.shapes[0].stroke!.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(200); // magenta + yellow = red
    expect(g).toBeLessThan(80);
    expect(b).toBeLessThan(80);
    expect(d.shapes[1].stroke).toBe("#00FF00");
  });

  it("applies cm transforms and save/restore", async () => {
    const d = await parse([{ content: "q 2 0 0 2 10 10 cm 0 0 m 10 0 l S Q 0 0 m 5 0 l S", mediaBox: [0, 0, 100, 100] }]);
    const [a, b] = d.shapes.map((s) => s.paths[0].points.map(([x, y]) => [+(x / PT).toFixed(4), +(y / PT).toFixed(4)]));
    expect(a).toEqual([[10, 90], [30, 90]]); // scaled ×2 and moved (10,10)
    expect(b).toEqual([[0, 100], [5, 100]]); // transform restored
  });

  it("uses the CropBox (artboard) as the origin", async () => {
    const d = await parse([{ content: "0 G 100 100 m 172 100 l S", mediaBox: [0, 0, 300, 300], cropBox: [100, 100, 244, 172] }]);
    const pts = d.shapes[0].paths[0].points;
    expect(pts[0][0]).toBeCloseTo(0, 6);
    expect(pts[0][1]).toBeCloseTo(72 * PT, 6); // bottom edge of the artboard
    expect(pts[1][0]).toBeCloseTo(72 * PT, 6);
  });

  it("imports embedded images at their placed size and warns about live text", async () => {
    const d = await parse([
      {
        content: "q 20 0 0 10 5 5 cm /Im1 Do Q BT /F1 12 Tf 10 50 Td (Hi) Tj ET",
        mediaBox: [0, 0, 100, 100],
        image: { width: 2, height: 1, rgb: [255, 0, 0, 0, 0, 255] },
      },
    ]);
    expect(d.images).toHaveLength(1);
    const img = d.images[0];
    expect(img.src.startsWith("data:image/png;base64,")).toBe(true);
    expect([img.pxWidth, img.pxHeight]).toEqual([2, 1]);
    // Local box (2×1 px) → 20×10 pt at (5, 5) pt from the bottom-left → top-left (5, 85) pt.
    const m = img.matrix;
    expect(m[4] / PT).toBeCloseTo(5, 6);
    expect(m[5] / PT).toBeCloseTo(85, 6);
    expect((m[0] * img.width) / PT).toBeCloseTo(20, 6);
    expect((m[3] * img.height) / PT).toBeCloseTo(10, 6);
    expect(d.warnings.join(" ")).toMatch(/Create Outlines/);
  });

  it("imports the first artboard of a multi-artboard file and says so", async () => {
    const d = await parse([{ content: "0 G 0 0 m 10 0 l S" }, { content: "0 G 0 0 m 20 0 l S" }]);
    expect(d.shapes).toHaveLength(1);
    expect(d.warnings[0]).toMatch(/Only the first artboard was imported; this file has 2/);
  });

  it("imports the sample .ai fixture with its group, colours, image and warnings", async () => {
    const d = await parsePdf(fixtureBytes("illustrator-pdf.ai"), pdfjsNode, "illustrator-pdf.ai");
    const colors = d.shapes.map((s) => [s.stroke, s.fill]);
    expect(colors).toContainEqual(["#0000FF", null]);
    expect(colors).toContainEqual(["#FF0000", null]);
    const ring = d.shapes.find((s) => s.fill)!;
    expect(ring.paths).toHaveLength(2); // f* compound: outer circle + hole
    expect(d.images).toHaveLength(1);
    // The form XObject (two squares) becomes a group node.
    const group = d.root!.find((n) => n.type === "group");
    expect(group?.type === "group" && group.children).toHaveLength(2);
    expect(d.warnings.join(" ")).toMatch(/Only the first artboard/);
    expect(d.warnings.join(" ")).toMatch(/Create Outlines/);
    // Artboard is 200 × 140 pt; the blue outline spans x 20…180 pt.
    const blue = shapeBounds(d.shapes.find((s) => s.stroke === "#0000FF")!);
    expect(blue.minX / PT).toBeCloseTo(20, 4);
    expect(blue.maxY / PT).toBeCloseTo(120, 4);
  });

  it("explains how to re-save an .ai without PDF compatibility", async () => {
    const ai = Uint8Array.from("%!PS-Adobe-3.0\n%%Creator: Adobe Illustrator(R) 24.0\n", (c) => c.charCodeAt(0));
    await expect(parsePdf(ai, pdfjsNode, "logo.ai")).rejects.toThrow(ImportError);
    await expect(parsePdf(ai, pdfjsNode, "logo.ai")).rejects.toThrow(/Create PDF Compatible File/);
  });
});
