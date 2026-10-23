/** File → ImportedDesign dispatch (browser side: reads the File, then calls pure parsers). */
import { parseDxf } from "./dxf";
import { parsePdf } from "./pdf";
import { importRaster } from "./raster";
import { parseSvg } from "./svg";
import { ImportError, type ImportedDesign } from "./types";

export { designToObjects, placeOnBed } from "./place";
export { ImportError } from "./types";
export type { ImportedDesign } from "./types";

export const ACCEPTED_EXTENSIONS = [".svg", ".dxf", ".png", ".jpg", ".jpeg", ".ai", ".pdf"];

export function fileKind(name: string): "svg" | "dxf" | "raster" | "ai-pdf" | "eps" | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "svg") return "svg";
  if (ext === "dxf") return "dxf";
  if (ext === "png" || ext === "jpg" || ext === "jpeg") return "raster";
  if (ext === "ai" || ext === "pdf") return "ai-pdf";
  if (ext === "eps") return "eps";
  return null;
}

export const baseName = (fileName: string) => fileName.replace(/\.[^.]+$/, "");

export async function importFile(file: File): Promise<ImportedDesign> {
  switch (fileKind(file.name)) {
    case "svg":
      return parseSvg(await file.text());
    case "dxf":
      return parseDxf(await file.text());
    case "raster":
      return importRaster(new Uint8Array(await file.arrayBuffer()), file.name);
    case "ai-pdf": {
      // pdf.js is loaded only when needed (it is large).
      const { loadPdfJs } = await import("./pdfjsBrowser");
      return parsePdf(new Uint8Array(await file.arrayBuffer()), await loadPdfJs(), file.name);
    }
    case "eps":
      throw new ImportError(`"${file.name}" is an EPS file, which we can't open. In Illustrator, save it as .ai (with "Create PDF Compatible File" checked) or as SVG.`);
    default:
      throw new ImportError(`"${file.name}" isn't a file type we can use. Try SVG, DXF, AI, PDF, PNG or JPG.`);
  }
}
