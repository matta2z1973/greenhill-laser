/**
 * Load pdf.js in the browser on demand (it is big, and only .ai/.pdf imports need it).
 * We use the *legacy* build: the modern one relies on very new JavaScript (e.g.
 * Map.prototype.getOrInsertComputed) that older school Chromebooks and Safari lack.
 * Parsing runs in a module Web Worker; if the worker can't be created we fall back to
 * pdf.js's main-thread mode by loading the worker module directly.
 */
import type { PdfJsLib } from "./pdf";

let loading: Promise<PdfJsLib> | null = null;

export function loadPdfJs(): Promise<PdfJsLib> {
  loading ??= (async () => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const opts = pdfjs.GlobalWorkerOptions;
    if (!opts.workerPort) {
      try {
        // Bundlers (Turbopack/webpack) turn this into a separately served worker file.
        opts.workerPort = new Worker(new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
      } catch {
        (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs");
      }
    }
    return pdfjs as unknown as PdfJsLib;
  })();
  return loading;
}
