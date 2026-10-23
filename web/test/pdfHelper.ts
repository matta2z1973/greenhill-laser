// Build tiny, valid PDFs (with a correct xref table) for importer tests.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfJsLib } from "@/lib/import/pdf";

// Node: pdf.js runs its worker code on the main thread from this module.
pdfjs.GlobalWorkerOptions.workerSrc = "pdfjs-dist/legacy/build/pdf.worker.mjs";
export const pdfjsNode = pdfjs as unknown as PdfJsLib;

interface PageSpec {
  content: string;
  mediaBox?: number[];
  cropBox?: number[];
  rotate?: number;
  /** Raw RGB bytes for an XObject image named /Im1. */
  image?: { width: number; height: number; rgb: number[] };
}

export function makePdf(pages: PageSpec[]): Uint8Array {
  const objs: string[] = []; // latin1 strings, object n = index + 1
  const add = (body: string) => {
    objs.push(body);
    return objs.length;
  };
  const catalog = add("");
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids: number[] = [];
  for (const p of pages) {
    const content = add(`<< /Length ${p.content.length} >>\nstream\n${p.content}\nendstream`);
    let xobj = "";
    if (p.image) {
      const data = String.fromCharCode(...p.image.rgb);
      const im = add(`<< /Type /XObject /Subtype /Image /Width ${p.image.width} /Height ${p.image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${data.length} >>\nstream\n${data}\nendstream`);
      xobj = ` /XObject << /Im1 ${im} 0 R >>`;
    }
    const box = (b: number[]) => `[${b.join(" ")}]`;
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox ${box(p.mediaBox ?? [0, 0, 200, 100])}` +
          (p.cropBox ? ` /CropBox ${box(p.cropBox)}` : "") +
          (p.rotate ? ` /Rotate ${p.rotate}` : "") +
          ` /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >>${xobj} >> >>`,
      ),
    );
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  let out = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0));
}
