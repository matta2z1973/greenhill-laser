/**
 * SVG → millimetre polylines + images.
 *
 * Physical size: width/height units are honoured (mm, cm, in, pt, pc, px). Unitless/px values
 * use 72 dpi for Illustrator files (it treats 1px = 1pt) and 96 dpi (CSS) for everything else.
 * Curves are transformed into mm *before* flattening, so the 0.05 mm tolerance is physical.
 */
import {
  compose,
  DEFAULT_TOLERANCE_MM,
  ellipseSubPath,
  flattenSubPath,
  multiply,
  scale,
  svgArcToCubics,
  transformSubPath,
  translate,
  type Mat,
  type Pt,
  type SubPath,
} from "../geometry";
import type { VectorShape } from "../scene";
import { parseColor } from "./color";
import { matchedDeclarations, parseDeclarations, parseStylesheet, type CssRule } from "./css";
import { parseNumberList } from "./numbers";
import { dataUrlBytes, rasterInfo } from "./raster";
import { parsePathData, pointsToSubPath } from "./svgPath";
import { parseTransform } from "./svgTransform";
import { ImportError, type ImportedDesign, type ImportedImage, type ImportNode } from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

/** mm per unit for absolute CSS units. `px` depends on the file's DPI. */
const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, q: 0.25 };

export interface SvgImportOptions {
  tolerance?: number;
}

/** True for files exported by Adobe Illustrator (which assumes 72 px per inch). */
export function isIllustratorSvg(text: string): boolean {
  return isIllustratorSaveAs(text) || isIllustratorExportAs(text);
}

/** File → Save As → SVG: generator comment and/or the Illustrator XML namespace. */
function isIllustratorSaveAs(text: string): boolean {
  return (
    // (\x3C = "<": a literal "<!--" in source trips some JS parsers' HTML-comment rule.)
    /\x3C!--[\s\S]*?Adobe Illustrator[\s\S]*?--\x3E/i.test(text) ||
    /xmlns:i\s*=\s*["'](?:&ns_ai;|http:\/\/ns\.adobe\.com\/AdobeIllustrator)/i.test(text)
  );
}

/**
 * File → Export As → SVG writes no generator comment, but it has a recognisable shape:
 * `.cls-1{…}` rules in `<defs><style>` plus `data-name="Layer 1"` / `id="Layer_1"`. Both
 * signals are required so CSS-class SVGs from other tools stay at 96 dpi. 1 unit = 1 pt.
 */
function isIllustratorExportAs(text: string): boolean {
  const clsInDefsStyle = /<defs\b[^>]*>\s*<style\b[^>]*>\s*(?:<!\[CDATA\[)?\s*\.cls-\d+\s*[{,]/i.test(text);
  const layerMarker = /\sdata-name\s*=\s*["'][^"']*["']|\sid\s*=\s*["']Layer_\d+["']/i.test(text);
  return clsInDefsStyle && layerMarker;
}

/**
 * Parse a length like "100mm" or "4in" into mm. Returns null for missing/percentage values.
 * `pxMm` is the size of one px / unitless unit in mm.
 */
export function parseLengthMm(value: string | null | undefined, pxMm: number): number | null {
  if (value == null) return null;
  const m = /^\s*([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)\s*([a-zA-Z%]*)\s*$/.exec(value);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === "%") return null;
  if (unit === "" || unit === "px") return n * pxMm;
  if (unit in UNIT_MM) return n * UNIT_MM[unit];
  return null; // em/ex etc. — no meaningful physical size
}

/** Lengths inside user space (e.g. rect width="10mm") are CSS lengths: 96 px per inch. */
function userLength(value: string | null, fallback = 0): number {
  if (value == null) return fallback;
  const mm = parseLengthMm(value, 25.4 / 96);
  return mm == null ? fallback : (mm * 96) / 25.4;
}

/** viewBox → viewport mapping including preserveAspectRatio (meet/slice/none). */
export function viewBoxTransform(vb: number[], width: number, height: number, par: string | null): Mat {
  const [minX, minY, vbW, vbH] = vb;
  let sx = width / vbW;
  let sy = height / vbH;
  const [align = "xMidYMid", mode = "meet"] = (par ?? "").trim().split(/\s+/).filter(Boolean);
  let tx = 0;
  let ty = 0;
  if (align !== "none") {
    const s = mode === "slice" ? Math.max(sx, sy) : Math.min(sx, sy);
    sx = sy = s;
    const extraX = width - vbW * s;
    const extraY = height - vbH * s;
    tx = align.includes("xMid") ? extraX / 2 : align.includes("xMax") ? extraX : 0;
    ty = align.includes("YMid") ? extraY / 2 : align.includes("YMax") ? extraY : 0;
  }
  return compose(translate(tx, ty), scale(sx, sy), translate(-minX, -minY));
}

/** Expand internal DTD entities (Illustrator's `&ns_svg;`) — not every XML parser does. */
function expandEntities(text: string): string {
  const entities = new Map<string, string>();
  const dtd = /<!DOCTYPE[^[>]*\[([\s\S]*?)\]\s*>/i.exec(text);
  if (!dtd) return text;
  for (const m of dtd[1].matchAll(/<!ENTITY\s+([\w.-]+)\s+(["'])([\s\S]*?)\2\s*>/g)) entities.set(m[1], m[3]);
  let body = text.replace(dtd[0], "");
  for (const [name, value] of entities) body = body.split(`&${name};`).join(value);
  return body;
}

interface Style {
  [prop: string]: string;
}

const INHERITED = ["fill", "stroke", "fill-opacity", "stroke-opacity", "stroke-width", "visibility", "color", "fill-rule"];
const STYLE_PROPS = new Set([...INHERITED, "display", "opacity"]);

const ROOT_STYLE: Style = {
  fill: "black",
  stroke: "none",
  "fill-opacity": "1",
  "stroke-opacity": "1",
  "stroke-width": "1",
  visibility: "visible",
  color: "black",
  "fill-rule": "nonzero",
};

/** Not rendered directly (only via <use> / references) or not geometry. */
const SKIP = new Set([
  "defs", "clippath", "mask", "pattern", "marker", "symbol", "lineargradient", "radialgradient",
  "style", "title", "desc", "metadata", "foreignobject", "script", "filter",
]);

class SvgWalker {
  private rules: CssRule[] = [];
  private shapes: VectorShape[] = [];
  private images: ImportedImage[] = [];
  private warnings = new Set<string>();
  private byId = new Map<string, Element>();
  /** Grouping as written in the file; `cursor` is the children list currently being filled. */
  private root: ImportNode[] = [];
  private cursor: ImportNode[] = this.root;

  constructor(
    private doc: Document,
    private tol: number,
  ) {
    let order = 0;
    for (const el of Array.from(doc.getElementsByTagName("*"))) {
      const id = el.getAttribute("id");
      if (id && !this.byId.has(id)) this.byId.set(id, el);
      if (el.localName === "style") {
        const rules = parseStylesheet(el.textContent ?? "", order);
        order += rules.length;
        this.rules.push(...rules);
      }
    }
  }

  result(): ImportedDesign {
    return { shapes: this.shapes, images: this.images, root: this.root, warnings: [...this.warnings] };
  }

  private computeStyle(el: Element, parent: Style): Style {
    const s: Style = {};
    for (const p of INHERITED) s[p] = parent[p];
    // Cascade: presentation attributes < stylesheet rules < style="" attribute.
    const layers: Record<string, string>[] = [{}, matchedDeclarations(this.rules, el), parseDeclarations(el.getAttribute("style") ?? "")];
    for (const p of STYLE_PROPS) {
      const v = el.getAttribute(p);
      if (v != null) layers[0][p] = v;
    }
    for (const layer of layers)
      for (const [k, v] of Object.entries(layer)) {
        if (!STYLE_PROPS.has(k)) continue;
        s[k] = v.trim() === "inherit" ? parent[k] : v;
      }
    return s;
  }

  /** Paint value → "#RRGGBB" or null. Gradients use their first stop colour. */
  private resolvePaint(value: string | undefined, style: Style): string | null {
    if (!value) return null;
    const v = value.trim();
    if (/^currentcolor$/i.test(v)) return this.resolvePaint(style.color, style);
    const url = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)\s*(.*)$/i.exec(v);
    if (url) {
      const stop = this.firstStopColor(url[1], 0);
      if (stop !== undefined) return stop;
      return url[2] ? this.resolvePaint(url[2], style) : "#000000";
    }
    const c = parseColor(v);
    return c === undefined ? "#000000" : c;
  }

  private firstStopColor(id: string, depth: number): string | null | undefined {
    const grad = this.byId.get(id);
    if (!grad || depth > 5) return undefined;
    const stop = Array.from(grad.children).find((c) => c.localName === "stop");
    if (stop) {
      const decl = { ...matchedDeclarations(this.rules, stop), ...parseDeclarations(stop.getAttribute("style") ?? "") };
      return parseColor(decl["stop-color"] ?? stop.getAttribute("stop-color") ?? "black") ?? "#000000";
    }
    const href = hrefOf(grad);
    return href?.startsWith("#") ? this.firstStopColor(href.slice(1), depth + 1) : undefined;
  }

  /** The outermost <svg>: its viewport maps to physical mm (unlike nested <svg> elements). */
  walkRoot(root: Element, rootMatrix: Mat): void {
    const style = this.computeStyle(root, ROOT_STYLE);
    if (style.display?.trim() === "none") return;
    // SVG 2 allows a transform on the root; it applies inside the viewport.
    const m = multiply(rootMatrix, parseTransform(root.getAttribute("transform")));
    this.walkChildren(root, m, style, 0);
  }

  walk(el: Element, ctm: Mat, parentStyle: Style, depth: number): void {
    if (depth > 40) return;
    // Skip foreign-namespace elements like Illustrator's <i:pgf>.
    if (el.namespaceURI && el.namespaceURI !== SVG_NS) return;
    const tag = el.localName.toLowerCase();
    if (SKIP.has(tag)) return;

    const style = this.computeStyle(el, parentStyle);
    if (style.display?.trim() === "none") return;
    if (parseFloat(style.opacity ?? "1") === 0) return;

    if (tag === "text" || tag === "tspan" || tag === "textpath") {
      this.warnings.add(
        "Some text was skipped because it isn't converted to shapes. In Illustrator select the text and choose Type → Create Outlines, then save as SVG again.",
      );
      return;
    }

    const local = multiply(ctm, parseTransform(el.getAttribute("transform")));

    switch (tag) {
      case "svg":
        return this.inGroup(el, () => this.walkChildren(el, multiply(local, this.nestedViewport(el)), style, depth));
      case "g":
      case "a":
        return this.inGroup(el, () => this.walkChildren(el, local, style, depth));
      case "switch": {
        // Render the first child the "browser" supports. Illustrator puts its private data in a
        // <foreignObject requiredExtensions=…> first and the real artwork in the next <g>.
        const pick = Array.from(el.children).find(
          (c) =>
            c.localName !== "foreignObject" &&
            !c.hasAttribute("requiredExtensions") &&
            !c.hasAttribute("requiredFeatures") &&
            (!c.namespaceURI || c.namespaceURI === SVG_NS),
        );
        if (pick) this.walk(pick, local, style, depth + 1);
        return;
      }
      case "use":
        return this.inGroup(el, () => this.walkUse(el, local, style, depth));
      case "image":
        return this.addImage(el, local, style);
      default: {
        const subpaths = shapeSubPaths(el, tag);
        if (subpaths) this.addShape(el, subpaths, local, style, tag);
      }
    }
  }

  /** Collect what `body` emits into a group node named after the element. */
  private inGroup(el: Element, body: () => void) {
    const node: ImportNode = { type: "group", name: nodeName(el), children: [] };
    const outer = this.cursor;
    this.cursor = node.children;
    try {
      body();
    } finally {
      this.cursor = outer;
    }
    if (node.children.length) outer.push(node);
  }

  private walkChildren(el: Element, ctm: Mat, style: Style, depth: number) {
    for (const child of Array.from(el.children)) this.walk(child, ctm, style, depth + 1);
  }

  private nestedViewport(el: Element): Mat {
    const x = userLength(el.getAttribute("x"));
    const y = userLength(el.getAttribute("y"));
    const vb = parseNumberList(el.getAttribute("viewBox"));
    if (vb.length !== 4 || vb[2] <= 0 || vb[3] <= 0) return translate(x, y);
    const w = userLength(el.getAttribute("width"), vb[2]);
    const h = userLength(el.getAttribute("height"), vb[3]);
    return multiply(translate(x, y), viewBoxTransform(vb, w, h, el.getAttribute("preserveAspectRatio")));
  }

  private walkUse(el: Element, ctm: Mat, style: Style, depth: number) {
    const href = hrefOf(el);
    const target = href?.startsWith("#") ? this.byId.get(href.slice(1)) : undefined;
    if (!target || target === el || depth > 20) return;
    const m = multiply(ctm, translate(userLength(el.getAttribute("x")), userLength(el.getAttribute("y"))));
    if (target.localName === "symbol") {
      const vb = parseNumberList(target.getAttribute("viewBox"));
      let inner = m;
      if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
        const w = userLength(el.getAttribute("width"), vb[2]);
        const h = userLength(el.getAttribute("height"), vb[3]);
        inner = multiply(m, viewBoxTransform(vb, w, h, target.getAttribute("preserveAspectRatio")));
      }
      const symStyle = this.computeStyle(target, style);
      for (const child of Array.from(target.children)) this.walk(child, inner, symStyle, depth + 1);
      return;
    }
    this.walk(target, m, style, depth + 1);
  }

  private addShape(el: Element, subpaths: SubPath[], ctm: Mat, style: Style, tag: string) {
    if (style.visibility === "hidden" || style.visibility === "collapse") return;
    const strokeWidth = parseFloat(style["stroke-width"] ?? "1");
    let stroke = this.resolvePaint(style.stroke, style);
    if (parseFloat(style["stroke-opacity"] ?? "1") === 0 || strokeWidth === 0) stroke = null;
    let fill = tag === "line" ? null : this.resolvePaint(style.fill, style);
    if (parseFloat(style["fill-opacity"] ?? "1") === 0) fill = null;
    if (!stroke && !fill) return; // invisible in the design, so nothing to cut
    const paths = subpaths
      .map((sp) => flattenSubPath(transformSubPath(sp, ctm), this.tol))
      .filter((p) => p.points.length >= 2);
    if (!paths.length) return;
    this.cursor.push({ type: "shape", index: this.shapes.length, name: nodeName(el) });
    this.shapes.push({ stroke, fill, paths });
  }

  private addImage(el: Element, ctm: Mat, style: Style) {
    if (style.visibility === "hidden") return;
    const href = hrefOf(el);
    if (!href) return;
    const data = dataUrlBytes(href);
    const info = data ? rasterInfo(data.bytes) : null;
    if (!data || !info) {
      this.warnings.add(
        "A linked image was skipped because it isn't embedded in the file. In Illustrator, choose \"Embed\" for images when saving as SVG.",
      );
      return;
    }
    const x = userLength(el.getAttribute("x"));
    const y = userLength(el.getAttribute("y"));
    const w = userLength(el.getAttribute("width"), info.width);
    const h = userLength(el.getAttribute("height"), info.height);
    if (w <= 0 || h <= 0) return;
    // Fit the bitmap into its x/y/width/height box per preserveAspectRatio (default: meet).
    // (`slice` would need clipping; we treat it like `meet` and keep the whole bitmap.)
    const par = (el.getAttribute("preserveAspectRatio") ?? "").replace("slice", "meet");
    const fit = viewBoxTransform([0, 0, info.width, info.height], w, h, par);
    const boxW = info.width * fit[0];
    const boxH = info.height * fit[3];
    const matrix = compose(ctm, translate(x + fit[4], y + fit[5]));
    this.cursor.push({ type: "image", index: this.images.length, name: nodeName(el) });
    this.images.push({ src: href.trim(), pxWidth: info.width, pxHeight: info.height, width: boxW, height: boxH, matrix });
  }
}

/** A friendly name from the file (Illustrator data-name, Inkscape label, or id). */
function nodeName(el: Element): string | undefined {
  const n = el.getAttribute("data-name") ?? el.getAttribute("inkscape:label") ?? el.getAttribute("id");
  return n?.trim() ? n.trim().replace(/_/g, " ") : undefined;
}

function hrefOf(el: Element): string | null {
  return el.getAttribute("href") ?? el.getAttributeNS(XLINK_NS, "href") ?? el.getAttribute("xlink:href");
}

/** Basic shapes → subpaths in user units. Returns null for non-geometry elements. */
function shapeSubPaths(el: Element, tag: string): SubPath[] | null {
  const n = (name: string, fallback = 0) => userLength(el.getAttribute(name), fallback);
  switch (tag) {
    case "path":
      return parsePathData(el.getAttribute("d") ?? "");
    case "rect": {
      const x = n("x");
      const y = n("y");
      const w = n("width");
      const h = n("height");
      if (w <= 0 || h <= 0) return [];
      let rx = el.hasAttribute("rx") ? n("rx") : NaN;
      let ry = el.hasAttribute("ry") ? n("ry") : NaN;
      if (isNaN(rx)) rx = isNaN(ry) ? 0 : ry;
      if (isNaN(ry)) ry = rx;
      rx = Math.min(Math.max(rx, 0), w / 2);
      ry = Math.min(Math.max(ry, 0), h / 2);
      if (rx === 0 || ry === 0) {
        const pts: Pt[] = [[x + w, y], [x + w, y + h], [x, y + h], [x, y]];
        return [{ start: [x, y], segs: pts.map((p) => ({ t: "L" as const, p })), closed: true }];
      }
      const arc = (from: Pt, to: Pt) => svgArcToCubics(from, rx, ry, 0, false, true, to);
      const sp: SubPath = { start: [x + rx, y], segs: [], closed: true };
      sp.segs.push({ t: "L", p: [x + w - rx, y] }, ...arc([x + w - rx, y], [x + w, y + ry]));
      sp.segs.push({ t: "L", p: [x + w, y + h - ry] }, ...arc([x + w, y + h - ry], [x + w - rx, y + h]));
      sp.segs.push({ t: "L", p: [x + rx, y + h] }, ...arc([x + rx, y + h], [x, y + h - ry]));
      sp.segs.push({ t: "L", p: [x, y + ry] }, ...arc([x, y + ry], [x + rx, y]));
      return [sp];
    }
    case "circle": {
      const r = n("r");
      return r > 0 ? [ellipseSubPath(n("cx"), n("cy"), r, r)] : [];
    }
    case "ellipse": {
      const rx = n("rx");
      const ry = n("ry");
      return rx > 0 && ry > 0 ? [ellipseSubPath(n("cx"), n("cy"), rx, ry)] : [];
    }
    case "line":
      return [{ start: [n("x1"), n("y1")], segs: [{ t: "L", p: [n("x2"), n("y2")] }], closed: false }];
    case "polyline":
    case "polygon": {
      const sp = pointsToSubPath(parseNumberList(el.getAttribute("points")), tag === "polygon");
      return sp ? [sp] : [];
    }
    default:
      return null;
  }
}

export function parseSvg(text: string, opts: SvgImportOptions = {}): ImportedDesign {
  const illustrator = isIllustratorSvg(text);
  const dpi = illustrator ? 72 : 96;
  const pxMm = 25.4 / dpi;

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(expandEntities(text), "image/svg+xml");
  } catch {
    throw new ImportError("This SVG file couldn't be read — it may be damaged.");
  }
  const root = doc.documentElement;
  if (!root || doc.getElementsByTagName("parsererror").length || root.localName !== "svg") {
    throw new ImportError("This SVG file couldn't be read — it may be damaged or not really an SVG.");
  }

  // Root viewport: user units → mm.
  const vb = parseNumberList(root.getAttribute("viewBox"));
  const hasVb = vb.length === 4 && vb[2] > 0 && vb[3] > 0;
  let wMm = parseLengthMm(root.getAttribute("width"), pxMm);
  let hMm = parseLengthMm(root.getAttribute("height"), pxMm);
  let rootMatrix: Mat;
  if (hasVb) {
    if (wMm == null && hMm == null) {
      wMm = vb[2] * pxMm;
      hMm = vb[3] * pxMm;
    } else if (wMm == null) wMm = (hMm! * vb[2]) / vb[3];
    else if (hMm == null) hMm = (wMm * vb[3]) / vb[2];
    rootMatrix = viewBoxTransform(vb, wMm, hMm!, root.getAttribute("preserveAspectRatio"));
  } else {
    rootMatrix = scale(pxMm);
  }

  const walker = new SvgWalker(doc, opts.tolerance ?? DEFAULT_TOLERANCE_MM);
  walker.walkRoot(root, rootMatrix);
  return walker.result();
}
