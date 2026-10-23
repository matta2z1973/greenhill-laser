/** File → ImportedDesign dispatch (browser side: reads the File, then calls pure parsers). */
import { parseDxf } from "./dxf";
import { importRaster } from "./raster";
import { parseSvg } from "./svg";
import { ImportError, type ImportedDesign } from "./types";

export { designToObjects, placeOnBed } from "./place";
export { ImportError } from "./types";
export type { ImportedDesign } from "./types";

export const ACCEPTED_EXTENSIONS = [".svg", ".dxf", ".png", ".jpg", ".jpeg", ".ai", ".pdf"];

export function fileKind(name: string): "svg" | "dxf" | "raster" | "ai-pdf" | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "svg") return "svg";
  if (ext === "dxf") return "dxf";
  if (ext === "png" || ext === "jpg" || ext === "jpeg") return "raster";
  if (ext === "ai" || ext === "pdf" || ext === "eps") return "ai-pdf";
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
    case "ai-pdf":
      throw new ImportError(
        `"${file.name}" is an Illustrator/PDF file, which we can't open yet. In Illustrator, choose File → Save As… → SVG, then upload the SVG.`,
      );
    default:
      throw new ImportError(`"${file.name}" isn't a file type we can use. Try SVG, DXF, PNG or JPG.`);
  }
}
