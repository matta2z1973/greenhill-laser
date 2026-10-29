import { describe, expect, it } from "vitest";
import { parseDxf } from "@/lib/import/dxf";
import { importRaster, physicalSizeMm, rasterInfo } from "@/lib/import/raster";
import { fixture, fixtureBytes, shapeBounds } from "./helpers";

describe("DXF import", () => {
  const design = parseDxf(fixture("inches.dxf"));

  it("converts $INSUNITS inches to mm and flips y", () => {
    const red = design.shapes.find((s) => s.stroke === "#FF0000")!; // LINE on layer CUTS (ACI 1)
    expect(red.paths[0].points).toEqual([[0, 0], [25.4, 0]]);
    // ARC centre (0,2in) r 1in from 0° to 90°: ends at (0, 3in) → y = -76.2 mm after flip
    const black = design.shapes.filter((s) => s.stroke === "#000000");
    const ys = black.flatMap((s) => s.paths.flatMap((p) => p.points.map((q) => q[1])));
    expect(Math.min(...ys)).toBeCloseTo(-76.2, 6);
  });

  it("uses entity ACI colour over layer colour", () => {
    const blue = design.shapes.find((s) => s.stroke === "#0000FF")!; // CIRCLE, ACI 5
    const b = shapeBounds(blue);
    expect(b.maxX - b.minX).toBeCloseTo(25.4, 2);
    expect(blue.paths[0].closed).toBe(true);
  });

  it("turns a closed 2-vertex bulge polyline into a circle", () => {
    const circle = design.shapes.filter((s) => s.stroke === "#000000").flatMap((s) => s.paths).find((p) => p.closed)!;
    const cx = 4.5 * 25.4;
    for (const [x, y] of circle.points) expect(Math.hypot(x - cx, y)).toBeCloseTo(12.7, 3);
  });

  it("reports the file's units (0 when missing, then mm) and takes an override", () => {
    expect(design.dxfUnits).toBe(1);
    const text = "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF\n";
    const d = parseDxf(text);
    expect(d.dxfUnits).toBe(0);
    expect(d.shapes[0].paths[0].points).toEqual([[0, 0], [10, 0]]);
    expect(d.warnings).toEqual([]); // the units box asks instead
    expect(parseDxf(text, { unitMm: 25.4 }).shapes[0].paths[0].points).toEqual([[0, 0], [254, 0]]);
  });
});

describe("raster import", () => {
  it("reads PNG pHYs DPI", () => {
    const info = rasterInfo(fixtureBytes("dpi300.png"))!;
    expect([info.width, info.height]).toEqual([30, 15]);
    expect(info.dpiX).toBeCloseTo(300, 0);
    const d = importRaster(fixtureBytes("dpi300.png"), "dpi300.png");
    expect(d.images[0].width).toBeCloseTo(2.54, 2);
    expect(d.warnings).toHaveLength(0);
  });

  it("falls back to 96 dpi without metadata", () => {
    const d = importRaster(fixtureBytes("nodpi.png"), "nodpi.png");
    expect(d.images[0].width).toBeCloseTo((4 * 25.4) / 96, 6);
    expect(d.warnings).toHaveLength(1);
  });

  it("reads JPEG JFIF density and size", () => {
    // SOI, APP0 JFIF (units=1 dpi, 200×200), SOF0 (h=100, w=50)
    const bytes = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0xc8, 0x00, 0xc8, 0x00, 0x00,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x64, 0x00, 0x32, 0x01, 0x01, 0x11, 0x00,
    ]);
    const info = rasterInfo(bytes)!;
    expect(info).toMatchObject({ mime: "image/jpeg", width: 50, height: 100, dpiX: 200 });
    expect(physicalSizeMm(info).width).toBeCloseTo(6.35, 6);
  });
});
