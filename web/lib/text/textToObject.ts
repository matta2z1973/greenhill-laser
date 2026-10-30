/**
 * Text → one vector object the laser can cut, score or raster. Glyph curves are scaled into
 * millimetres *before* flattening, so the project's tolerance is a true physical one.
 *
 * Size convention: `sizeMm` is the cap height (a capital H is exactly that tall), because
 * students think "letters about 20 mm tall", not in ems. Lowercase descenders hang below it.
 */
import { DEFAULT_TOLERANCE_MM, flattenSubPath, IDENTITY, transformSubPath, type Mat, type Polyline } from "../geometry";
import { parseColor } from "../import/color";
import { newId, type TextSpec, type VectorObject } from "../scene";
import { vectorFromShapes } from "../sceneTree";
import type { Glyph, LoadedFont } from "./fonts";

export type { TextSpec } from "../scene";

export const DEFAULT_TEXT: Omit<TextSpec, "text" | "fontId" | "color"> = {
  sizeMm: 20,
  align: "left",
  lineSpacing: 1,
  letterSpacing: 0,
};

/** Shown verbatim to students. */
export class TextError extends Error {}

const NAME_MAX = 24;

/** "Happy birthday Sam!" → "Happy birthday Sam!", long or multi-line text is shortened. */
export function textName(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX - 1).join("").trimEnd()}…` : flat;
}

/** Characters in `text` this font can't draw (spaces and line breaks don't count). */
export function missingChars(text: string, font: LoadedFont): string[] {
  const out = new Set<string>();
  for (const ch of text) if (!/\s/.test(ch) && !font.glyph(ch)) out.add(ch);
  return [...out];
}

interface PlacedGlyph {
  glyph: Glyph;
  /** Pen position in mm, relative to the line start. */
  x: number;
}

/** Lay one line out left to right: advance + kerning (font units → mm) + letter spacing. */
function layoutLine(line: string, font: LoadedFont, scale: number, letterSpacing: number): { glyphs: PlacedGlyph[]; width: number } {
  const glyphs: PlacedGlyph[] = [];
  let x = 0;
  let prev: Glyph | null = null;
  // Spaces have no drawing in some fonts but still advance; fall back to a third of an em.
  const spaceAdvance = (font.glyph(" ")?.advance ?? font.unitsPerEm / 3) * scale;
  for (const ch of line) {
    const g = font.glyph(ch);
    if (!g) {
      // Missing letters are skipped rather than cut as boxes; whitespace still moves the pen.
      if (/\s/.test(ch)) x += spaceAdvance + letterSpacing;
      prev = null;
      continue;
    }
    if (prev) x += font.kerning(prev, g) * scale;
    glyphs.push({ glyph: g, x });
    x += g.advance * scale + letterSpacing;
    prev = g;
  }
  // No letter spacing after the last letter, so alignment uses the visible width.
  return { glyphs, width: Math.max(0, glyphs.length ? x - letterSpacing : x) };
}

function validate(spec: TextSpec): void {
  if (!spec.text.trim()) throw new TextError("Type some text first. Spaces on their own don't make any shapes.");
  if (!(spec.sizeMm > 0)) throw new TextError("Letter size must be more than 0 mm.");
  if (!(spec.lineSpacing > 0)) throw new TextError("Line spacing must be more than 0.");
  if (!Number.isFinite(spec.letterSpacing)) throw new TextError("Letter spacing must be a number.");
}

/** Flattened glyph polylines in mm, y down; the first line's cap tops sit near y = 0. */
export function textPolylines(spec: TextSpec, font: LoadedFont, tol = DEFAULT_TOLERANCE_MM): Polyline[] {
  validate(spec);
  const scale = spec.sizeMm / font.capHeight;
  const lineStep = font.lineHeight * scale * spec.lineSpacing;
  const lines = spec.text.split(/\r\n|\r|\n/).map((l) => layoutLine(l, font, scale, spec.letterSpacing));
  const widest = Math.max(...lines.map((l) => l.width));
  const shift = { left: 0, center: 0.5, right: 1 }[spec.align];

  const out: Polyline[] = [];
  lines.forEach((line, i) => {
    const x0 = (widest - line.width) * shift;
    const baseline = spec.sizeMm + i * lineStep;
    for (const { glyph, x } of line.glyphs) {
      const m: Mat = [scale, 0, 0, scale, x0 + x, baseline];
      for (const c of glyph.contours) {
        const pl = flattenSubPath(transformSubPath(c, m), tol);
        if (pl.points.length >= (pl.closed ? 4 : 2)) out.push(pl);
      }
    }
  });
  return out;
}

/**
 * The whole text as one vector object: every contour in a single shape, so the even-odd fill
 * keeps the holes in letters like "o" and "A". Outline fonts are filled *and* stroked in the
 * colour (cut, score and raster all work, as for imported filled shapes); single-line fonts
 * are open strokes only. The object's top-left is at (0, 0); the caller places it.
 */
export function textToObject(spec: TextSpec, font: LoadedFont, id: string = newId(), tol = DEFAULT_TOLERANCE_MM): VectorObject {
  const paths = textPolylines(spec, font, tol);
  if (!paths.length) throw new TextError(`${font.info.label} doesn't have any of these letters. Try another font.`);
  // Same "#RRGGBB" form the importers produce, so text joins an existing colour's step.
  const color = parseColor(spec.color) ?? "#000000";
  const outline = font.info.kind === "outline";
  const obj = vectorFromShapes([{ stroke: color, fill: outline ? color : null, paths }], textName(spec.text), id);
  return { ...obj, matrix: IDENTITY, text: { ...spec, color, fontId: font.info.id } };
}
