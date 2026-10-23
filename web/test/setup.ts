// The SVG importer uses the browser's DOMParser. In Node, provide jsdom's — loaded lazily on
// first use so tests that never parse SVG don't pay jsdom's start-up cost.
import { createRequire } from "node:module";

if (typeof globalThis.DOMParser === "undefined") {
  let parser: typeof DOMParser | undefined;
  Object.defineProperty(globalThis, "DOMParser", {
    configurable: true,
    get() {
      if (!parser) {
        const { JSDOM } = createRequire(import.meta.url)("jsdom") as { JSDOM: new (html: string) => { window: { DOMParser: typeof DOMParser } } };
        parser = new JSDOM("").window.DOMParser;
      }
      return parser;
    },
  });
}
