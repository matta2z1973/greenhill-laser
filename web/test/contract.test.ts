// Contract test with the machine agent: build a real job from the sample files (every pass
// type) and compare it with docs/contract/editor-job.json. The agent's test suite compiles that
// same file, so a format change on either side fails a test. After an intended change,
// regenerate with:  UPDATE_CONTRACT=1 npm test
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { importFile } from "@/lib/import";
import { designToObjects, placeOnBed } from "@/lib/import/place";
import { buildJob, validateJob } from "@/lib/job";
import { LASERSAUR } from "@/lib/machine";
import { getMaterial } from "@/lib/materials";
import { syncOperations, withOperation } from "@/lib/operations";
import type { SceneObject } from "@/lib/scene";
import { fixtureBytes, seqIds } from "./helpers";

const CONTRACT = join(__dirname, "..", "..", "docs", "contract", "editor-job.json");
const PNG = `data:image/png;base64,${Buffer.from(fixtureBytes("nodpi.png")).toString("base64")}`;

async function load(name: string, type: string, at: [number, number], ids: () => string) {
  const file = new File([fixtureBytes(name)], name, { type });
  const design = await importFile(file);
  const bed = { width: LASERSAUR.bedWidth, height: LASERSAUR.bedHeight };
  return placeOnBed(designToObjects(design, name, ids), at, bed, name).objects;
}

describe("editor → agent contract", () => {
  it("produces the committed contract job", async () => {
    const ids = seqIds("c");
    const objects: SceneObject[] = [
      ...(await load("illustrator.svg", "image/svg+xml", [20, 20], ids)),
      ...(await load("inches.dxf", "application/dxf", [400, 20], ids)),
      ...(await load("nodpi.png", "image/png", [800, 20], ids)),
    ];
    const material = getMaterial("plywood-3mm");
    let rows = syncOperations([], objects, material, false, ids);
    // make sure every pass type appears: first vector row engraves, the rest cut/score as derived
    const firstVector = rows.findIndex((r) => r.source.kind === "color");
    rows = rows.map((r, i) => (i === firstVector ? withOperation(r, "engrave", material) : r));

    const job = await buildJob({ name: "contract", objects }, rows, { bakeImage: async () => PNG });
    expect(validateJob(job, LASERSAUR)).toEqual([]);
    const types = new Set(job.passes.map((p) => p.type));
    expect(types).toContain("engrave-fill");
    expect(types).toContain("engrave-image");
    expect(types.has("cut") || types.has("score")).toBe(true);

    // round to 1 µm so float noise doesn't churn the committed file
    const text = JSON.stringify(job, (_k, v) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v), 1) + "\n";
    if (process.env.UPDATE_CONTRACT || !existsSync(CONTRACT)) {
      mkdirSync(dirname(CONTRACT), { recursive: true });
      writeFileSync(CONTRACT, text);
    }
    expect(text).toBe(readFileSync(CONTRACT, "utf8"));
  });
});
