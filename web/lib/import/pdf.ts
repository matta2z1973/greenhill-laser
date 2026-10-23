/**
 * Illustrator .ai (saved with "Create PDF Compatible File", the default) and PDF import.
 * pdf.js parses the file; we walk the page's operator list — transforms, paths, colours,
 * images — the same way a renderer would, and turn it into millimetre polylines.
 *
 * PDF user space is 1/72 inch with y up from the bottom-left; the page's viewport transform
 * (CropBox = the Illustrator artboard, including any /Rotate) flips it into our y-down space.
 * pdf.js is passed in, so the browser (worker) and Node tests (legacy build) share this code.
 */
import {
  apply,
  compose,
  DEFAULT_TOLERANCE_MM,
  flattenSubPath,
  multiply,
  quadToCubic,
  scale,
  type Mat,
  type Pt,
  type SubPath,
} from "../geometry";
import type { VectorShape } from "../scene";
import { encodePng } from "./png";
import { bytesToBase64 } from "./raster";
import { ImportError, type ImportedDesign, type ImportedImage, type ImportNode } from "./types";

// ---- the slice of the pdf.js API we use --------------------------------------------------------

export interface OperatorList {
  fnArray: number[];
  argsArray: unknown[];
}

interface ObjStore {
  has(id: string): boolean;
  get(id: string): unknown;
}

interface PdfPage {
  getViewport(o: { scale: number }): { transform: number[] };
  getOperatorList(): Promise<OperatorList>;
  objs: ObjStore;
  commonObjs: ObjStore;
}

interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
}

export interface PdfJsLib {
  getDocument(src: Record<string, unknown>): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
  OPS: Record<string, number>;
}

/** Raw bitmap as pdf.js hands it over (with OffscreenCanvas/ImageDecoder disabled). */
export interface PdfImageData {
  width: number;
  height: number;
  kind?: number; // 1 = 1-bit gray, 2 = RGB, 3 = RGBA
  data?: Uint8Array | Uint8ClampedArray;
}

// ---- helpers ------------------------------------------------------------------------------

const PT_MM = 25.4 / 72;

/** True if the bytes contain a PDF (an .ai saved with PDF compatibility does). */
export function isPdfBytes(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, Math.min(bytes.length, 1024)));
  return head.includes("%PDF-");
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

/** pdf.js gives "#rrggbb" (older builds: [r, g, b] 0–255). */
function toHex(arg: unknown): string | null {
  if (typeof arg === "string" && /^#[0-9a-f]{6}$/i.test(arg)) return arg.toUpperCase();
  if (arg && typeof arg === "object" && "length" in arg && (arg as ArrayLike<number>).length >= 3) {
    const a = arg as ArrayLike<number>;
    return `#${hex2(a[0])}${hex2(a[1])}${hex2(a[2])}`.toUpperCase();
  }
  return null;
}

/** Any pdf.js image layout → RGBA. */
export function toRgba(img: PdfImageData): Uint8ClampedArray | null {
  const { width: w, height: h, data, kind } = img;
  if (!data || !w || !h) return null;
  const out = new Uint8ClampedArray(w * h * 4);
  if (kind === 3 || data.length === w * h * 4) out.set(data.subarray(0, w * h * 4));
  else if (kind === 2 || data.length === w * h * 3) {
    for (let i = 0, j = 0; i < w * h; i++, j += 3) out.set([data[j], data[j + 1], data[j + 2], 255], i * 4);
  } else if (kind === 1) {
    const rowBytes = (w + 7) >> 3;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        const v = bit ? 255 : 0; // pdf.js: 1 = white
        out.set([v, v, v, 255], (y * w + x) * 4);
      }
  } else return null;
  return out;
}

/** pdf.js DrawOPS buffer (moveTo 0, lineTo 1, curveTo 2, quadraticCurveTo 3, closePath 4) → subpaths. */
export function decodeDrawOps(buf: ArrayLike<number>, m: Mat): SubPath[] {
  const out: SubPath[] = [];
  let sp: SubPath | null = null;
  let start: Pt = [0, 0];
  let cur: Pt = [0, 0];
  const ensure = () => {
    if (!sp) {
      sp = { start: apply(m, cur), segs: [], closed: false };
      out.push(sp);
    }
    return sp;
  };
  for (let i = 0; i < buf.length; ) {
    switch (buf[i++]) {
      case 0:
        start = cur = [buf[i++], buf[i++]];
        sp = { start: apply(m, cur), segs: [], closed: false };
        out.push(sp);
        break;
      case 1:
        cur = [buf[i++], buf[i++]];
        ensure().segs.push({ t: "L", p: apply(m, cur) });
        break;
      case 2: {
        const c1: Pt = [buf[i++], buf[i++]];
        const c2: Pt = [buf[i++], buf[i++]];
        cur = [buf[i++], buf[i++]];
        ensure().segs.push({ t: "C", c1: apply(m, c1), c2: apply(m, c2), p: apply(m, cur) });
        break;
      }
      case 3: {
        const q: Pt = [buf[i++], buf[i++]];
        const from = apply(m, cur);
        cur = [buf[i++], buf[i++]];
        ensure().segs.push(quadToCubic(from, apply(m, q), apply(m, cur)));
        break;
      }
      case 4:
        if (sp) (sp as SubPath).closed = true;
        sp = null;
        cur = start; // a following lineTo starts a new subpath at the start point
        break;
      default:
        return out; // unknown op: stop rather than misread coordinates
    }
  }
  return out.filter((s) => s.segs.length > 0);
}

// ---- interpreter --------------------------------------------------------------------------

export interface InterpretOptions {
  OPS: Record<string, number>;
  /** PDF user space → document mm (y down). */
  base: Mat;
  tolerance?: number;
  /** Look up a decoded image by its pdf.js object id. */
  getImage(id: string): PdfImageData | null;
}

interface GState {
  ctm: Mat;
  stroke: string | null;
  fill: string | null;
}

/** Walk an operator list and collect shapes, images and form-group structure. */
export async function interpretOperatorList(list: OperatorList, opts: InterpretOptions): Promise<ImportedDesign> {
  const { OPS } = opts;
  const tol = opts.tolerance ?? DEFAULT_TOLERANCE_MM;
  const shapes: VectorShape[] = [];
  const images: ImportedImage[] = [];
  const warnings = new Set<string>();
  const root: ImportNode[] = [];
  let cursor = root;
  const groupStack: { cursor: ImportNode[]; node: Extract<ImportNode, { type: "group" }> }[] = [];

  // PDF defaults: black fill and stroke.
  let gs: GState = { ctm: [1, 0, 0, 1, 0, 0], stroke: "#000000", fill: "#000000" };
  const stack: GState[] = [];

  const STROKE = new Set([OPS.stroke, OPS.closeStroke]);
  const FILL = new Set([OPS.fill, OPS.eoFill]);
  const BOTH = new Set([OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const TEXT = new Set([OPS.beginText, OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);

  const addImage = async (img: PdfImageData | null) => {
    const rgba = img ? toRgba(img) : null;
    if (!img || !rgba) {
      warnings.add("An image in this file couldn't be read, so it was skipped.");
      return;
    }
    const png = await encodePng(rgba, img.width, img.height);
    // pdf.js paints images into the unit square with the first row at the top (y = 1).
    const matrix = compose(opts.base, gs.ctm, [1 / img.width, 0, 0, -1 / img.height, 0, 1]);
    cursor.push({ type: "image", index: images.length });
    images.push({ src: `data:image/png;base64,${bytesToBase64(png)}`, pxWidth: img.width, pxHeight: img.height, width: img.width, height: img.height, matrix });
  };

  const { fnArray, argsArray } = list;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = (argsArray[i] ?? []) as unknown[];
    switch (fn) {
      case OPS.save:
        stack.push({ ...gs });
        break;
      case OPS.restore:
        gs = stack.pop() ?? gs;
        break;
      case OPS.transform:
        gs = { ...gs, ctm: multiply(gs.ctm, args as unknown as Mat) };
        break;
      case OPS.setStrokeRGBColor:
        gs = { ...gs, stroke: toHex(args[0]) ?? "#000000" };
        break;
      case OPS.setFillRGBColor:
        gs = { ...gs, fill: toHex(args[0]) ?? "#000000" };
        break;
      case OPS.setStrokeTransparent:
        gs = { ...gs, stroke: null };
        break;
      case OPS.setFillTransparent:
        gs = { ...gs, fill: null };
        break;
      // pdf.js turns gray/CMYK/other colour spaces into RGB; what's left here are patterns.
      case OPS.setStrokeColorN:
      case OPS.setFillColorN:
        warnings.add("Gradients and patterns were imported as solid black. Use solid colours for laser settings.");
        gs = fn === OPS.setFillColorN ? { ...gs, fill: "#000000" } : { ...gs, stroke: "#000000" };
        break;
      case OPS.constructPath: {
        const [paintOp, data] = args as [number, [ArrayLike<number> | null]];
        const buf = data?.[0];
        if (!buf || paintOp === OPS.endPath) break; // clipping paths etc. are not drawn
        const stroke = STROKE.has(paintOp) || BOTH.has(paintOp) ? gs.stroke : null;
        const fill = FILL.has(paintOp) || BOTH.has(paintOp) ? gs.fill : null;
        if (!stroke && !fill) break;
        const m = multiply(opts.base, gs.ctm);
        const paths = decodeDrawOps(buf, m)
          .map((sp) => flattenSubPath(sp, tol))
          .filter((p) => p.points.length >= 2);
        if (!paths.length) break;
        cursor.push({ type: "shape", index: shapes.length });
        shapes.push({ stroke, fill, paths });
        break;
      }
      case OPS.paintFormXObjectBegin: {
        stack.push({ ...gs });
        const matrix = args[0] as Mat | null;
        if (matrix && matrix.length === 6) gs = { ...gs, ctm: multiply(gs.ctm, Array.from(matrix) as Mat) };
        const node: Extract<ImportNode, { type: "group" }> = { type: "group", children: [] };
        groupStack.push({ cursor, node });
        cursor.push(node);
        cursor = node.children;
        break;
      }
      case OPS.paintFormXObjectEnd: {
        gs = stack.pop() ?? gs;
        const g = groupStack.pop();
        if (g) cursor = g.cursor;
        break;
      }
      case OPS.paintImageXObject:
        await addImage(opts.getImage(String(args[0])));
        break;
      case OPS.paintInlineImageXObject:
        await addImage(args[0] as PdfImageData);
        break;
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageMaskXObjectGroup:
      case OPS.shadingFill:
        warnings.add("Some effects (masks, gradients or repeated images) were skipped.");
        break;
      default:
        if (TEXT.has(fn)) {
          warnings.add("Some text was skipped because it isn't converted to shapes. In Illustrator select the text and choose Type → Create Outlines, then save again.");
        }
    }
  }
  return { shapes, images, root, warnings: [...warnings] };
}

// ---- whole-file entry point ---------------------------------------------------------------

export async function parsePdf(bytes: Uint8Array, pdfjs: PdfJsLib, fileName: string, opts: { tolerance?: number } = {}): Promise<ImportedDesign> {
  const isAi = /\.ai$/i.test(fileName);
  if (!isPdfBytes(bytes)) {
    throw new ImportError(
      isAi
        ? `"${fileName}" was saved without PDF compatibility, so we can't read it. In Illustrator choose File → Save As…, pick Adobe Illustrator (ai), and make sure "Create PDF Compatible File" is checked — or save as SVG.`
        : `"${fileName}" doesn't look like a PDF file.`,
    );
  }
  // Raw image data instead of ImageBitmaps, so images can be re-encoded without a canvas.
  const task = pdfjs.getDocument({ data: bytes.slice(), isOffscreenCanvasSupported: false, isImageDecoderSupported: false, disableFontFace: true, verbosity: 0 });
  let doc: PdfDocument;
  try {
    doc = await task.promise;
  } catch (e) {
    void task.destroy();
    const msg = e instanceof Error ? e.message : String(e);
    if (/password/i.test(msg)) throw new ImportError(`"${fileName}" is password-protected. Save a copy without a password and try again.`);
    throw new ImportError(`"${fileName}" couldn't be read — it may be damaged. Try saving it again (or as SVG).`);
  }
  try {
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const list = await page.getOperatorList();
    const design = await interpretOperatorList(list, {
      OPS: pdfjs.OPS,
      base: multiply(scale(PT_MM), viewport.transform as unknown as Mat),
      tolerance: opts.tolerance,
      getImage: (id) => {
        const store = page.objs.has(id) ? page.objs : page.commonObjs.has(id) ? page.commonObjs : null;
        return (store?.get(id) as PdfImageData | undefined) ?? null;
      },
    });
    if (doc.numPages > 1) {
      design.warnings.unshift(`Only the first ${isAi ? "artboard" : "page"} was imported; this file has ${doc.numPages}. Save each artboard as its own file to cut the others.`);
    }
    return design;
  } finally {
    void task.destroy(); // frees the worker-side document
  }
}
