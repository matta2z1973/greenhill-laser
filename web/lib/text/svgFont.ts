/**
 * Minimal SVG 1.1 font reader for single-line (Hershey) engraving fonts. These fonts are
 * strokes, not outlines, so opentype.js can't carry them; each glyph is just a path `d`.
 * Parsed with regexes (not DOMParser) so it runs the same in the browser, workers and tests.
 */
import { transformSubPath, type SubPath } from "../geometry";
import { parsePathData } from "../import/svgPath";

export interface SvgFontGlyph {
  advance: number;
  /** Font units, y down (flipped from the font's y up), origin on the baseline. */
  contours: SubPath[];
}

export interface SvgFont {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  defaultAdvance: number;
  glyphs: Map<string, SvgFontGlyph>;
}

const FLIP_Y = [1, 0, 0, -1, 0, 0] as const;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

/** Attributes of one start tag, e.g. `<glyph unicode="a" d="..."/>`. */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decodeEntities(m[2] ?? m[3] ?? "");
  return out;
}

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) ? n : fallback;
};

export function parseSvgFont(text: string): SvgFont {
  const fontTag = text.match(/<font\b[^>]*>/)?.[0];
  const faceTag = text.match(/<font-face\b[^>]*>/)?.[0];
  if (!fontTag || !faceTag) throw new Error("Not an SVG font");
  const font = attrs(fontTag);
  const face = attrs(faceTag);
  const defaultAdvance = num(font["horiz-adv-x"], 500);
  const glyphs = new Map<string, SvgFontGlyph>();
  for (const m of text.matchAll(/<glyph\b[^>]*>/g)) {
    const a = attrs(m[0]);
    // Only single characters: we don't do ligatures.
    if (!a.unicode || [...a.unicode].length !== 1) continue;
    const contours = a.d ? parsePathData(a.d).map((sp) => transformSubPath(sp, [...FLIP_Y])) : [];
    glyphs.set(a.unicode, { advance: num(a["horiz-adv-x"], defaultAdvance), contours });
  }
  return {
    unitsPerEm: num(face["units-per-em"], 1000),
    ascent: num(face.ascent, 800),
    descent: num(face.descent, -200),
    defaultAdvance,
    glyphs,
  };
}
