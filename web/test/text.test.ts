import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cloneWithNewIds } from "@/lib/sceneTree";
import { FONTS, loadFont, type LoadedFont } from "@/lib/text/fonts";
import { missingChars, textName, textPolylines, textToObject, TextError, type TextSpec } from "@/lib/text/textToObject";
import { shapeBounds } from "./helpers";

const readFromDisk = async (file: string) => {
  const b = await readFile(join(__dirname, "..", "public", "fonts", file));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const font = (id: string) => loadFont(id, readFromDisk);

const spec = (over: Partial<TextSpec> = {}): TextSpec => ({
  text: "Hello",
  fontId: "sans",
  sizeMm: 20,
  align: "left",
  lineSpacing: 1,
  letterSpacing: 0,
  color: "#000000",
  ...over,
});

const size = (s: TextSpec, f: LoadedFont) => {
  const o = textToObject(s, f, "t");
  return { w: o.width, h: o.height };
};

describe("fonts", () => {
  it("every catalogue font loads and draws an H", async () => {
    for (const info of FONTS) {
      const f = await font(info.id);
      expect(f.glyph("H")?.contours.length, info.id).toBeGreaterThan(0);
      expect(f.capHeight, info.id).toBeGreaterThan(0);
    }
  });

  it("caches loads", async () => {
    expect(await font("sans")).toBe(await font("sans"));
  });
});

describe("textToObject", () => {
  it('"o" is two rings: the outside and the hole', async () => {
    const o = textToObject(spec({ text: "o" }), await font("sans"));
    expect(o.shapes).toHaveLength(1);
    expect(o.shapes[0].paths).toHaveLength(2);
    expect(o.shapes[0].paths.every((p) => p.closed)).toBe(true);
    // Filled and stroked in one colour, so cut, score and raster all pick it up.
    expect(o.shapes[0]).toMatchObject({ stroke: "#000000", fill: "#000000" });
  });

  it("a capital H is exactly sizeMm tall and the box is tight at (0,0)", async () => {
    const o = textToObject(spec({ text: "H", sizeMm: 20 }), await font("sans"));
    expect(o.height).toBeCloseTo(20, 2);
    const b = shapeBounds(o.shapes);
    expect(b.minX).toBeCloseTo(0, 9);
    expect(b.minY).toBeCloseTo(0, 9);
    expect(b.maxX).toBeCloseTo(o.width, 9);
    expect(o.matrix).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("bounds scale linearly with size", async () => {
    const f = await font("serif");
    const a = size(spec({ sizeMm: 10 }), f);
    const b = size(spec({ sizeMm: 30 }), f);
    expect(b.w / a.w).toBeCloseTo(3, 2);
    expect(b.h / a.h).toBeCloseTo(3, 2);
  });

  it("each extra line adds one line height", async () => {
    const f = await font("sans");
    const one = size(spec({ text: "H" }), f).h;
    const two = size(spec({ text: "H\nH" }), f).h;
    const three = size(spec({ text: "H\nH\nH" }), f).h;
    const step = f.lineHeight * (20 / f.capHeight);
    expect(two - one).toBeCloseTo(step, 2);
    expect(three - two).toBeCloseTo(step, 2);
    const loose = size(spec({ text: "H\nH", lineSpacing: 1.5 }), f).h;
    expect(loose - one).toBeCloseTo(step * 1.5, 2);
  });

  it("centre alignment puts a short line in the middle of a long one", async () => {
    const f = await font("sans");
    const s = spec({ text: "HHHHHH\nH", align: "center" });
    const lines = textPolylines(s, f);
    const all = shapeBounds([{ stroke: null, fill: null, paths: lines }]);
    const second = shapeBounds([{ stroke: null, fill: null, paths: lines.filter((p) => p.points[0][1] > 25) }]);
    expect((second.minX + second.maxX) / 2).toBeCloseTo((all.minX + all.maxX) / 2, 0);
    const right = textPolylines({ ...s, align: "right" }, f).filter((p) => p.points[0][1] > 25);
    expect(shapeBounds([{ stroke: null, fill: null, paths: right }]).maxX).toBeCloseTo(all.maxX, 0);
  });

  it("letter spacing widens by (letters - 1) × spacing", async () => {
    const f = await font("mono");
    const tight = size(spec({ text: "HHHH" }), f).w;
    const wide = size(spec({ text: "HHHH", letterSpacing: 2 }), f).w;
    expect(wide - tight).toBeCloseTo(6, 6);
  });

  it("applies kerning when the font has it", async () => {
    const f = await font("sans");
    const kerned = size(spec({ text: "AV" }), f).w;
    const a = size(spec({ text: "A" }), f).w;
    const v = size(spec({ text: "V" }), f).w;
    expect(f.kerning(f.glyph("A")!, f.glyph("V")!)).toBeLessThan(0);
    expect(kerned).toBeLessThan(a + v);
  });

  it("empty or whitespace text throws a friendly error", async () => {
    const f = await font("sans");
    for (const text of ["", "   ", "\n\t\n"]) expect(() => textToObject(spec({ text }), f)).toThrow(TextError);
    expect(() => textToObject(spec({ text: "   " }), f)).toThrow(/Type some text/);
  });

  it("skips letters the font lacks and reports them", async () => {
    const f = await font("stencil");
    expect(missingChars("Hi ✓", f)).toEqual(["✓"]);
    expect(() => textToObject(spec({ text: "✓✓" }), f)).toThrow(/doesn't have any of these letters/);
  });

  it("names the object after the text and keeps the spec for re-editing", async () => {
    const s = spec({ text: "Greenhill Robotics Club\nTeam 2026 entry", color: "#ff0000" });
    const o = textToObject(s, await font("sans"));
    expect(o.name).toBe(textName(s.text));
    expect([...o.name].length).toBeLessThanOrEqual(24);
    expect(o.text).toEqual({ ...s, color: "#FF0000" });
    expect(o.shapes[0].fill).toBe("#FF0000");
    expect((cloneWithNewIds(o) as typeof o).text).toEqual(o.text);
  });

  it("the single-line font gives open strokes only", async () => {
    const o = textToObject(spec({ text: "LT", fontId: "single-line" }), await font("single-line"));
    expect(o.shapes[0].fill).toBeNull();
    expect(o.shapes[0].stroke).toBe("#000000");
    expect(o.shapes[0].paths.length).toBe(4);
    expect(o.shapes[0].paths.every((p) => !p.closed)).toBe(true);
    expect(o.height).toBeCloseTo(20, 2);
  });
});
