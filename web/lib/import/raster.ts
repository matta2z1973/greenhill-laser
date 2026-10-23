/**
 * Read pixel size and DPI straight from PNG / JPEG bytes, so a 300-dpi scan lands at its
 * real physical size. Pure (no DOM), used by both file import and SVG-embedded images.
 */
import type { ImportedDesign } from "./types";

export const DEFAULT_IMAGE_DPI = 96;

export interface RasterInfo {
  mime: "image/png" | "image/jpeg" | "image/gif";
  width: number;
  height: number;
  /** Horizontal / vertical DPI from metadata, or null if the file doesn't say. */
  dpiX: number | null;
  dpiY: number | null;
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK)
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

/** Decode a base64 `data:` URL. Returns null for non-base64 or non-data URLs. */
export function dataUrlBytes(src: string): { mime: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]+)?((?:;[^;,]*)*?);base64,(.*)$/s.exec(src.trim());
  if (!m) return null;
  try {
    return { mime: (m[1] ?? "").toLowerCase(), bytes: base64ToBytes(m[3]) };
  } catch {
    return null;
  }
}

const u32 = (b: Uint8Array, o: number) =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];

function pngInfo(b: Uint8Array): RasterInfo | null {
  if (b.length < 24 || u32(b, 12) !== 0x49484452 /* IHDR */) return null;
  const info: RasterInfo = { mime: "image/png", width: u32(b, 16), height: u32(b, 20), dpiX: null, dpiY: null };
  let o = 8;
  while (o + 8 <= b.length) {
    const len = u32(b, o);
    const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
    if (type === "pHYs" && len >= 9 && o + 17 <= b.length) {
      // unit 1 = pixels per metre; unit 0 = aspect ratio only (no physical size).
      if (b[o + 16] === 1) {
        info.dpiX = u32(b, o + 8) * 0.0254;
        info.dpiY = u32(b, o + 12) * 0.0254;
      }
      break;
    }
    if (type === "IDAT" || type === "IEND") break; // pHYs must precede image data
    o += 12 + len;
  }
  return info;
}

function jpegInfo(b: Uint8Array): RasterInfo | null {
  const info: RasterInfo = { mime: "image/jpeg", width: 0, height: 0, dpiX: null, dpiY: null };
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) {
      o++;
      continue;
    }
    const marker = b[o + 1];
    if (marker === 0xff) {
      o++;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      o += 2;
      continue;
    }
    const len = u16(b, o + 2);
    const seg = o + 4;
    if (marker === 0xe0 && String.fromCharCode(...b.subarray(seg, seg + 5)) === "JFIF\0") {
      const units = b[seg + 7];
      const dx = u16(b, seg + 8);
      const dy = u16(b, seg + 10);
      if (units === 1 || units === 2) {
        const k = units === 1 ? 1 : 2.54; // dots per cm → per inch
        info.dpiX = dx * k;
        info.dpiY = dy * k;
      }
    }
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      info.height = u16(b, seg + 1);
      info.width = u16(b, seg + 3);
      return info;
    }
    if (marker === 0xda) break; // start of scan; no SOF found
    o += 2 + len;
  }
  return info.width ? info : null;
}

function gifInfo(b: Uint8Array): RasterInfo | null {
  if (b.length < 10) return null;
  return { mime: "image/gif", width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8), dpiX: null, dpiY: null };
}

export function rasterInfo(bytes: Uint8Array): RasterInfo | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return pngInfo(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegInfo(bytes);
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return gifInfo(bytes);
  return null;
}

/** Physical size in mm from pixel size + DPI (96 dpi when the file has no usable DPI). */
export function physicalSizeMm(info: RasterInfo): { width: number; height: number; dpiX: number; dpiY: number } {
  const ok = (d: number | null): d is number => d != null && d >= 10 && d <= 10000;
  const dpiX = ok(info.dpiX) ? info.dpiX : DEFAULT_IMAGE_DPI;
  const dpiY = ok(info.dpiY) ? info.dpiY : dpiX;
  return { width: (info.width * 25.4) / dpiX, height: (info.height * 25.4) / dpiY, dpiX, dpiY };
}

/** PNG/JPG file bytes → a design containing one image at its physical size. */
export function importRaster(bytes: Uint8Array, fileName: string): ImportedDesign {
  const info = rasterInfo(bytes);
  if (!info || !info.width || !info.height) {
    throw new Error(`"${fileName}" doesn't look like a PNG or JPG image we can read.`);
  }
  const size = physicalSizeMm(info);
  const src = `data:${info.mime};base64,${bytesToBase64(bytes)}`;
  const warnings: string[] = [];
  if (info.dpiX == null) {
    warnings.push(`"${fileName}" has no size information, so it was placed at 96 dpi. Resize it to the size you want.`);
  }
  return {
    shapes: [],
    images: [{ src, pxWidth: info.width, pxHeight: info.height, width: size.width, height: size.height, matrix: [1, 0, 0, 1, 0, 0] }],
    warnings,
  };
}
