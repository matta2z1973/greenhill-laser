import { describe, expect, it } from "vitest";
import { parseSvg, parseLengthMm, isIllustratorSvg } from "@/lib/import/svg";
import { parsePathData } from "@/lib/import/svgPath";
import { parseNumberList } from "@/lib/import/numbers";
import { parseColor } from "@/lib/import/color";
import { fixture, PT, shapeBounds } from "./helpers";

const svg = (attrs: string, body: string, prefix = "") =>
  `${prefix}<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
const RECT_10 = '<rect x="0" y="0" width="10" height="10" fill="none" stroke="#000"/>';

describe("SVG physical size", () => {
  it.each([
    ["mm", 10],
    ["cm", 100],
    ["in", 254],
    ["pt", 10 * PT],
    ["px", (10 * 25.4) / 96],
    ["", (10 * 25.4) / 96],
  ])("honours width/height in %s", (unit, expectedMm) => {
    const d = parseSvg(svg(`width="10${unit}" height="10${unit}" viewBox="0 0 10 10"`, RECT_10));
    const b = shapeBounds(d.shapes);
    expect(b.maxX - b.minX).toBeCloseTo(expectedMm, 6);
    expect(b.maxY - b.minY).toBeCloseTo(expectedMm, 6);
  });

  it("uses 96 dpi for unitless files from other tools", () => {
    const d = parseSvg(svg('viewBox="0 0 96 96"', '<rect width="96" height="96" fill="red"/>'));
    expect(shapeBounds(d.shapes).maxX).toBeCloseTo(25.4, 6);
  });

  it("uses 72 dpi for unitless Illustrator files", () => {
    const comment = "<!-- Generator: Adobe Illustrator 28.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->\n";
    const text = svg('width="72px" height="72px" viewBox="0 0 72 72"', '<rect width="72" height="72" fill="red"/>', comment);
    expect(isIllustratorSvg(text)).toBe(true);
    expect(shapeBounds(parseSvg(text).shapes).maxX).toBeCloseTo(25.4, 6);
  });

  it("detects Illustrator Export As files (no generator comment) and uses 72 dpi", () => {
    const exportAs =
      '<svg id="Layer_1" data-name="Layer 1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 36">' +
      "<defs><style>.cls-1{fill:none;stroke:#ff0000;stroke-miterlimit:10;}.cls-2{fill:#00f;}</style></defs>" +
      '<rect class="cls-1" x="0" y="0" width="72" height="36"/><circle class="cls-2" cx="10" cy="10" r="5"/></svg>';
    expect(isIllustratorSvg(exportAs)).toBe(true);
    const d = parseSvg(exportAs);
    const red = d.shapes.find((s) => s.stroke === "#FF0000")!;
    expect(shapeBounds(red).maxX).toBeCloseTo(25.4, 6); // 72 pt = 1 in
    expect(d.shapes.find((s) => s.fill === "#0000FF")).toBeTruthy();

    // CSS classes alone (other tools) are not enough: stays at 96 dpi.
    const otherTool = exportAs.replace(' id="Layer_1" data-name="Layer 1"', "");
    expect(isIllustratorSvg(otherTool)).toBe(false);
    expect(shapeBounds(parseSvg(otherTool).shapes.find((s) => s.stroke === "#FF0000")!).maxX).toBeCloseTo(19.05, 6);
    // …and a data-name without Illustrator's cls-N style block isn't either.
    expect(isIllustratorSvg('<svg data-name="x" xmlns="http://www.w3.org/2000/svg"><style>.a{fill:red}</style></svg>')).toBe(false);
  });

  it("maps the viewBox to the physical size (and nested transforms)", () => {
    const d = parseSvg(fixture("inkscape-mm.svg"));
    const green = d.shapes.find((s) => s.stroke === "#00FF00")!;
    const b = shapeBounds(green);
    // translate(20,10) scale(2) of a 10×5 rect, at 0.5 mm per user unit
    expect([b.minX, b.minY, b.maxX, b.maxY].map((v) => +v.toFixed(6))).toEqual([10, 5, 20, 10]);
    const red = d.shapes.find((s) => s.fill === "#FF0000")!;
    const rb = shapeBounds(red);
    expect((rb.minX + rb.maxX) / 2).toBeCloseTo(60, 2);
    expect(rb.maxX - rb.minX).toBeCloseTo(20, 2);
  });

  it("applies preserveAspectRatio meet when the viewBox aspect differs", () => {
    const d = parseSvg(svg('width="200mm" height="100mm" viewBox="0 0 10 10"', RECT_10));
    const b = shapeBounds(d.shapes);
    expect(b.maxX - b.minX).toBeCloseTo(100, 6); // uniform scale 10
    expect(b.minX).toBeCloseTo(50, 6); // centred (xMidYMid)
  });

  it("parses lengths", () => {
    expect(parseLengthMm("2in", 1)).toBeCloseTo(50.8);
    expect(parseLengthMm("100%", 1)).toBeNull();
    expect(parseLengthMm("3", 2)).toBe(6);
  });
});

describe("Illustrator compatibility", () => {
  const design = parseSvg(fixture("illustrator.svg"));

  it("parses compact numbers like .5.075", () => {
    expect(parseNumberList(".5.075")).toEqual([0.5, 0.075]);
    expect(parseNumberList("10-5.5.5e1")).toEqual([10, -5.5, 5]);
    const [sp] = parsePathData("M.5.5l10.5.5-.5.5z");
    expect(sp.start).toEqual([0.5, 0.5]);
    expect(sp.segs.map((s) => s.p)).toEqual([[11, 1], [10.5, 1.5]]);
    expect(sp.closed).toBe(true);
  });

  it("parses compact arc flags", () => {
    const [sp] = parsePathData("M0 0a5 5 0 105 5");
    expect(sp.segs[sp.segs.length - 1].p).toEqual([5, 5]);
  });

  it("resolves colours from <style> CSS classes", () => {
    const colors = design.shapes.map((s) => [s.stroke, s.fill]);
    expect(colors).toContainEqual(["#FF0000", null]); // .st0 rect
    expect(colors).toContainEqual([null, "#0000FF"]); // .st1 compound path
    expect(colors).toContainEqual(["#000000", null]); // .st2 compact path
  });

  it("uses 72 dpi and the viewBox (pt units)", () => {
    const rect = design.shapes.find((s) => s.stroke === "#FF0000")!;
    const b = shapeBounds(rect);
    expect(b.minX).toBeCloseTo(9 * PT, 6);
    expect(b.maxX).toBeCloseTo(81 * PT, 6);
    expect(b.maxY).toBeCloseTo(45 * PT, 6);
  });

  it("keeps compound-path holes as separate rings", () => {
    const blue = design.shapes.find((s) => s.fill === "#0000FF")!;
    expect(blue.paths).toHaveLength(2);
    expect(blue.paths.every((p) => p.closed)).toBe(true);
  });

  it("skips display:none layers and warns about text", () => {
    // The hidden group holds another .st1 rect; only the compound path remains blue.
    expect(design.shapes.filter((s) => s.fill === "#0000FF")).toHaveLength(1);
    expect(design.warnings.join(" ")).toMatch(/Create Outlines/);
  });

  it("imports embedded images from both xlink:href and href", () => {
    expect(design.images).toHaveLength(2);
    const [a, b] = design.images;
    expect(a.src.startsWith("data:image/png;base64,")).toBe(true);
    expect([a.pxWidth, a.pxHeight]).toEqual([4, 2]);
    // transform="matrix(3 0 0 3 90 40)" on a 4×2 image, in pt
    expect(a.matrix[4]).toBeCloseTo(90 * PT, 6);
    expect(a.matrix[0] * a.width).toBeCloseTo(12 * PT, 6);
    expect([b.pxWidth, b.pxHeight]).toEqual([8, 4]);
    expect(b.matrix[4]).toBeCloseTo(20 * PT, 6);
    expect(b.matrix[5]).toBeCloseTo(50 * PT, 6);
  });

  it("prefers style attribute over class over presentation attribute", () => {
    const text = svg(
      'width="10mm" height="10mm" viewBox="0 0 10 10"',
      `<style>.a{stroke:#00FF00}</style>
       <rect class="a" stroke="#FF0000" fill="none" width="1" height="1"/>
       <rect class="a" style="stroke:#0000FF" fill="none" width="1" height="1"/>
       <g fill="#123456"><rect width="1" height="1"/></g>`,
    );
    const d = parseSvg(text);
    expect(d.shapes.map((s) => s.stroke)).toEqual(["#00FF00", "#0000FF", null]);
    expect(d.shapes[2].fill).toBe("#123456"); // inherited
  });
});

describe("colours", () => {
  it("normalises notations", () => {
    expect(parseColor("#f00")).toBe("#FF0000");
    expect(parseColor("rgb(0, 0, 255)")).toBe("#0000FF");
    expect(parseColor("Red")).toBe("#FF0000");
    expect(parseColor("none")).toBeNull();
    expect(parseColor("#ff000000")).toBeNull();
  });
});

describe("colour names", () => {
  it("names exact colours plainly and near-misses with their code", async () => {
    const { colorName } = await import("@/lib/import/color");
    expect(colorName("#FF0000")).toBe("Red");
    expect(colorName("#2C2E35")).toBe("Black (#2C2E35)"); // what pdf.js makes of CMYK 0/0/0/100
    expect(colorName("#ED1C24")).toBe("Red (#ED1C24)");
  });
});
