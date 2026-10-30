// opentype.js 2.x ships no types (and @types/opentype.js describes 1.x), so declare only the
// small surface lib/text/fonts.ts uses.
declare module "opentype.js" {
  export type PathCommand =
    | { type: "M" | "L"; x: number; y: number }
    | { type: "Q"; x1: number; y1: number; x: number; y: number }
    | { type: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
    | { type: "Z" };

  export interface Glyph {
    index: number;
    advanceWidth?: number;
    /** Outline in font units, y up, origin on the baseline. */
    path: { commands: PathCommand[] };
    getBoundingBox(): { x1: number; y1: number; x2: number; y2: number };
  }

  export interface Font {
    unitsPerEm: number;
    ascender: number;
    descender: number;
    tables: { os2?: { sCapHeight?: number }; hhea?: { lineGap?: number } };
    charToGlyph(ch: string): Glyph;
    /** Accepts glyphs or glyph indexes. */
    getKerningValue(left: Glyph | number, right: Glyph | number): number;
  }

  export function parse(buffer: ArrayBuffer): Font;
}
