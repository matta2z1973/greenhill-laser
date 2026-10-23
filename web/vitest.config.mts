import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
  test: {
    // Plain Node is fast; test/setup.ts lends the SVG importer a jsdom DOMParser only when used
    // (a full jsdom environment per file made workers time out on slow school machines).
    environment: "node",
    setupFiles: ["test/setup.ts"],
    // Child-process workers time out on some school Windows images (AV scanning); threads are fine.
    pool: "threads",
    include: ["test/**/*.test.ts"],
    // Generous: pdf.js and jsdom start slowly on loaded school laptops.
    testTimeout: 60_000,
  },
});
