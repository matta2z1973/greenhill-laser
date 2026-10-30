/**
 * Bundled fonts (web/public/fonts, licences in LICENSES.md) and a cached loader that turns
 * either an OpenType/TrueType file (via opentype.js) or a single-line SVG font into one
 * small interface: glyph contours in font units, y down, origin on the baseline.
 */
import { parse as parseOpenType, type Font as OtFont, type PathCommand } from "opentype.js";
import type { Pt, Seg, SubPath } from "../geometry";
import { quadToCubic } from "../geometry";
import { parseSvgFont } from "./svgFont";

/** "outline": closed letter shapes (cut, score or raster). "single-line": open strokes for fast scoring. */
export type FontKind = "outline" | "single-line";

export interface FontInfo {
  id: string;
  label: string;
  /** File name under /fonts. */
  file: string;
  kind: FontKind;
  /** CSS weight of this face, for the @font-face that previews its name. */
  weight?: number;
  /** One line telling students what the font is good for. */
  hint: string;
}

export const FONTS: readonly FontInfo[] = [
  { id: "sans", label: "Atkinson Hyperlegible", file: "AtkinsonHyperlegible-Regular.ttf", kind: "outline", hint: "Clear, easy-to-read letters" },
  { id: "sans-bold", label: "Atkinson Hyperlegible Bold", file: "AtkinsonHyperlegible-Bold.ttf", kind: "outline", weight: 700, hint: "Chunky letters, sturdy when cut" },
  { id: "serif", label: "Crimson Text", file: "CrimsonText-Regular.ttf", kind: "outline", hint: "Classic book style" },
  { id: "serif-bold", label: "Crimson Text Bold", file: "CrimsonText-Bold.ttf", kind: "outline", weight: 700, hint: "Classic book style, bold" },
  { id: "rounded", label: "Varela Round", file: "VarelaRound-Regular.ttf", kind: "outline", hint: "Friendly, rounded ends" },
  { id: "stencil", label: "Allerta Stencil", file: "AllertaStencil-Regular.ttf", kind: "outline", hint: "Stencil: the middles of o, a, e stay attached when cut out" },
  { id: "stencil-serif", label: "Stardos Stencil Bold", file: "StardosStencil-Bold.ttf", kind: "outline", weight: 700, hint: "Stencil with serifs" },
  { id: "handwriting", label: "Patrick Hand", file: "PatrickHand-Regular.ttf", kind: "outline", hint: "Handwritten look" },
  { id: "mono", label: "Space Mono", file: "SpaceMono-Regular.ttf", kind: "outline", hint: "Typewriter style, every letter the same width" },
  { id: "single-line", label: "Hershey Sans (single line)", file: "HersheySans1.svg", kind: "single-line", hint: "Single-line letters: fast, crisp scoring and engraving" },
];

export const DEFAULT_FONT_ID = "sans";

export const fontInfo = (id: string): FontInfo | undefined => FONTS.find((f) => f.id === id);

export interface Glyph {
  /** Stable per font; used for kerning lookups. */
  id: number;
  advance: number;
  /** Font units, y down, origin on the baseline. Outline contours are closed. */
  contours: SubPath[];
}

export interface LoadedFont {
  info: FontInfo;
  unitsPerEm: number;
  /** Height of a capital H in font units: what "size" means in the text tool. */
  capHeight: number;
  /** Baseline-to-baseline distance at line spacing 1, in font units. */
  lineHeight: number;
  /** null when the font has no drawing for this character. */
  glyph(ch: string): Glyph | null;
  /** Extra advance between two glyphs (usually negative), in font units. */
  kerning(left: Glyph, right: Glyph): number;
}

/** How far a glyph's drawing rises above the baseline (0 if it has none). */
function inkTop(g: Glyph | null): number {
  let top = 0;
  for (const c of g?.contours ?? []) for (const p of [c.start, ...c.segs.map((s) => s.p)]) top = Math.max(top, -p[1]);
  return top;
}

// ---- OpenType ---------------------------------------------------------------------------------

/** opentype.js path (y up) → line/cubic subpaths (y down) the project's flattener understands. */
function otContours(commands: PathCommand[]): SubPath[] {
  const out: SubPath[] = [];
  let sp: SubPath | null = null;
  let cur: Pt = [0, 0];
  const push = (seg: Seg) => {
    if (!sp) return;
    sp.segs.push(seg);
    cur = seg.p;
  };
  for (const c of commands) {
    if (c.type === "M") {
      cur = [c.x, -c.y];
      sp = { start: cur, segs: [], closed: true }; // font contours are always closed
      out.push(sp);
    } else if (c.type === "L") push({ t: "L", p: [c.x, -c.y] });
    else if (c.type === "Q") push(quadToCubic(cur, [c.x1, -c.y1], [c.x, -c.y]));
    else if (c.type === "C") push({ t: "C", c1: [c.x1, -c.y1], c2: [c.x2, -c.y2], p: [c.x, -c.y] });
    else sp = null;
  }
  return out.filter((s) => s.segs.length > 0);
}

function fromOpenType(info: FontInfo, font: OtFont): LoadedFont {
  const cache = new Map<string, Glyph | null>();
  const glyph = (ch: string): Glyph | null => {
    if (!cache.has(ch)) {
      const g = font.charToGlyph(ch);
      // Index 0 is .notdef (an empty box): cutting that would surprise everyone.
      cache.set(ch, !g || g.index === 0 ? null : { id: g.index, advance: g.advanceWidth ?? 0, contours: otContours(g.path.commands) });
    }
    return cache.get(ch) ?? null;
  };
  return {
    info,
    unitsPerEm: font.unitsPerEm,
    capHeight: font.tables.os2?.sCapHeight || inkTop(glyph("H")) || font.unitsPerEm * 0.7,
    lineHeight: font.ascender - font.descender + (font.tables.hhea?.lineGap ?? 0),
    glyph,
    kerning: (l, r) => {
      try {
        return font.getKerningValue(l.id, r.id) || 0;
      } catch {
        return 0; // an unusual kerning table shouldn't stop the text being made
      }
    },
  };
}

// ---- single-line SVG font ---------------------------------------------------------------------

function fromSvgFont(info: FontInfo, text: string): LoadedFont {
  const f = parseSvgFont(text);
  const ids = new Map([...f.glyphs.keys()].map((k, i) => [k, i + 1]));
  const glyph = (ch: string): Glyph | null => {
    const g = f.glyphs.get(ch);
    return g ? { id: ids.get(ch) ?? 0, advance: g.advance, contours: g.contours } : null;
  };
  return {
    info,
    unitsPerEm: f.unitsPerEm,
    // The file's cap-height attribute doesn't match its drawings, so measure H instead.
    capHeight: inkTop(glyph("H")) || f.unitsPerEm * 0.7,
    lineHeight: f.ascent - f.descent,
    glyph,
    kerning: () => 0,
  };
}

// ---- loading ----------------------------------------------------------------------------------

/** Parse font file bytes for a catalogue entry (exported for tests and offline use). */
export function parseFont(info: FontInfo, bytes: ArrayBuffer): LoadedFont {
  if (info.file.endsWith(".svg")) return fromSvgFont(info, new TextDecoder().decode(bytes));
  return fromOpenType(info, parseOpenType(bytes));
}

export type FontReader = (file: string) => Promise<ArrayBuffer>;

/** Browser default: the fonts are static files served from /fonts. */
export const fetchFontFile: FontReader = async (file) => {
  const res = await fetch(`/fonts/${encodeURIComponent(file)}`);
  if (!res.ok) throw new Error(`Couldn't load the font (${res.status}). Check your connection and try again.`);
  return res.arrayBuffer();
};

const loaded = new Map<string, Promise<LoadedFont>>();

/**
 * Load (once) a catalogue font. Tests pass a reader that reads web/public/fonts from disk.
 * A failed load is forgotten so the next attempt retries.
 */
export function loadFont(id: string, read: FontReader = fetchFontFile): Promise<LoadedFont> {
  const info = fontInfo(id);
  if (!info) return Promise.reject(new Error(`Unknown font "${id}".`));
  let p = loaded.get(id);
  if (!p) {
    p = read(info.file).then((bytes) => parseFont(info, bytes));
    p.catch(() => loaded.delete(id));
    loaded.set(id, p);
  }
  return p;
}
