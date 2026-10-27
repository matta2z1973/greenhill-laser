import { describe, expect, it } from "vitest";
import { importFile } from "@/lib/import";
import { designToObjects, placeOnBed } from "@/lib/import/place";
import { buildJob, validateJob, type ImageBaker } from "@/lib/job";
import { colorFromLabel, sceneFromJob } from "@/lib/job/rebuild";
import { afterUpdateUrl, canEditJob, friendlyReplaceError, kioskHomeUrl, kioskReturnUrl, KIOSK_BASE, ownerPossessive, parseEditParams, replaceVia } from "@/lib/jobEditModel";
import { bedFromMachine, DEFAULT_BED, LASERSAUR, profileWithBed } from "@/lib/machine";
import { getMaterial } from "@/lib/materials";
import { moveRow, syncOperations, withOperation } from "@/lib/operations";
import type { SceneObject } from "@/lib/scene";
import { fixtureBytes, seqIds } from "./helpers";

const PNG = `data:image/png;base64,${Buffer.from(fixtureBytes("nodpi.png")).toString("base64")}`;
const bakeFixture: ImageBaker = async () => PNG;
const bakeSrc: ImageBaker = async (r) => r.object.src; // the rebuilt image already is the baked PNG

async function load(name: string, type: string, at: [number, number], ids: () => string) {
  const design = await importFile(new File([fixtureBytes(name)], name, { type }));
  return placeOnBed(designToObjects(design, name, ids), at, { width: 1220, height: 610 }, name).objects;
}

describe("job → scene rebuild", () => {
  it("round-trips: scene → job → rebuilt scene → the same passes", async () => {
    const ids = seqIds("o");
    const objects: SceneObject[] = [
      ...(await load("illustrator.svg", "image/svg+xml", [20, 20], ids)),
      ...(await load("inches.dxf", "application/dxf", [400, 20], ids)),
      ...(await load("nodpi.png", "image/png", [800, 20], ids)),
    ];
    const ply = getMaterial("plywood-3mm");
    let rows = syncOperations([], objects, ply, false, seqIds("r"));
    // Every pass type, a non-default order, and custom settings.
    const firstVector = rows.findIndex((r) => r.source.kind === "color");
    rows = rows.map((r, i) => (i === firstVector ? { ...withOperation(r, "engrave", ply), speed: 4321, power: 12.5, passes: 2, pxsize: 0.3 } : r));
    rows = rows.map((r) => (r.source.kind === "color" && r.operation === "cut" && r.source.color === "#000000" ? withOperation(r, "score", ply) : r));
    rows = moveRow(rows, rows.length - 1, 0);

    const job1 = await buildJob({ name: "keychain", objects }, rows, { bakeImage: bakeFixture });
    expect(new Set(job1.passes.map((p) => p.type))).toEqual(new Set(["engrave-fill", "engrave-image", "cut", "score"]));

    const scene = sceneFromJob(job1, { materialId: "plywood-3mm", idGen: seqIds("x") });
    expect(scene.name).toBe("keychain");
    expect(scene.materialId).toBe("plywood-3mm");
    expect(scene.manualOrder).toBe(true);
    expect(scene.operations).toHaveLength(job1.passes.length);

    const job2 = await buildJob(scene, scene.operations, { bakeImage: bakeSrc });
    expect(job2.passes).toEqual(job1.passes);
    expect(validateJob(job2, LASERSAUR)).toEqual([]);
  });

  it("reads colours back from pass labels", () => {
    expect(colorFromLabel("Cut – Red")).toBe("#FF0000");
    expect(colorFromLabel("Engrave – Black (#2C2E35)")).toBe("#2C2E35");
    expect(colorFromLabel("Score – #12AB34")).toBe("#12AB34");
    expect(colorFromLabel("Engrave – photo (image 1)")).toBeNull();
    expect(colorFromLabel(undefined)).toBeNull();
  });

  it("gives unlabelled passes distinct colours", () => {
    const sq = [[10, 10], [20, 10], [20, 20], [10, 20], [10, 10]] as [number, number][];
    const scene = sceneFromJob(
      {
        format: "greenhill-job",
        version: 1,
        name: "x",
        passes: [
          { type: "cut", speed: 600, power: 80, polylines: [sq] },
          { type: "cut", speed: 500, power: 70, polylines: [sq] },
        ],
      },
      { materialId: "cardstock" },
    );
    const colors = scene.operations.map((r) => (r.source.kind === "color" ? r.source.color : ""));
    expect(new Set(colors).size).toBe(2);
    expect(scene.operations.map((r) => [r.speed, r.power])).toEqual([[600, 80], [500, 70]]);
  });
});

describe("editing a job at the laser", () => {
  const owner = "owner-id";

  it("picks the replace RPC by who is signed in", () => {
    expect(replaceVia({ id: owner, role: "student" }, owner)).toBe("owner");
    expect(replaceVia({ id: owner, role: "teacher" }, owner)).toBe("owner"); // own job: keep it theirs
    expect(replaceVia({ id: "laser", role: "machine" }, owner)).toBe("staff");
    expect(replaceVia({ id: "t", role: "teacher" }, owner)).toBe("staff");
    expect(replaceVia({ id: "s2", role: "student" }, owner)).toBeNull();
  });

  it("only offers Edit on waiting jobs the viewer may replace", () => {
    const laser = { id: "laser", role: "machine" as const };
    expect(canEditJob({ status: "queued", ownerId: owner }, laser)).toBe(true);
    expect(canEditJob({ status: "loaded", ownerId: owner }, laser)).toBe(true);
    expect(canEditJob({ status: "running", ownerId: owner }, laser)).toBe(false);
    expect(canEditJob({ status: "done", ownerId: owner }, laser)).toBe(false);
    expect(canEditJob({ status: "queued", ownerId: owner }, { id: "s2", role: "student" })).toBe(false);
    expect(canEditJob({ status: "queued", ownerId: owner }, null)).toBe(false);
  });

  it("returns to the kiosk with the new job, or to the queue", () => {
    expect(KIOSK_BASE).toBe("http://127.0.0.1:8765");
    expect(kioskReturnUrl("abc")).toBe("http://127.0.0.1:8765/?load=abc");
    expect(kioskReturnUrl("a b", "http://localhost:9000/")).toBe("http://localhost:9000/?load=a%20b");
    expect(kioskHomeUrl()).toBe("http://127.0.0.1:8765/");
    expect(afterUpdateUrl("j1", true)).toBe("http://127.0.0.1:8765/?load=j1");
    expect(afterUpdateUrl("j1", false)).toBe("/queue");
  });

  it("parses /edit parameters safely", () => {
    const id = "0E0360EF-CC50-4124-86A6-08CCF6FCB06D";
    expect(parseEditParams(`?job=${id}&from=kiosk`)).toEqual({ jobId: id.toLowerCase(), fromKiosk: true });
    expect(parseEditParams("?job=../../etc")).toEqual({ jobId: null, fromKiosk: false });
    expect(parseEditParams("")).toEqual({ jobId: null, fromKiosk: false });
  });

  it("words the banner and errors for people at the laser", () => {
    expect(ownerPossessive({ name: "Sam Lee", email: "s@greenhill.org" }, false)).toBe("Sam Lee's");
    expect(ownerPossessive({ name: null, email: "s@greenhill.org" }, false)).toBe("s@greenhill.org's");
    expect(ownerPossessive({ name: "Sam", email: null }, true)).toBe("your");
    expect(friendlyReplaceError("That job is no longer waiting, so it can't be replaced.")).toMatch(/no longer waiting/);
  });
});

describe("measured bed size", () => {
  it("uses the kiosk measurement when both sides are set and sensible", () => {
    expect(bedFromMachine({ bed_width_mm: "1187.50", bed_height_mm: 602, bed_calibrated_at: "2026-10-26T09:00:00Z" })).toEqual({
      width: 1187.5,
      height: 602,
      measuredAt: "2026-10-26T09:00:00Z",
    });
  });

  it("falls back to the built-in 1220 × 610 otherwise", () => {
    expect(bedFromMachine(null)).toEqual(DEFAULT_BED);
    expect(bedFromMachine({ bed_width_mm: null, bed_height_mm: 600 })).toEqual(DEFAULT_BED);
    expect(bedFromMachine({ bed_width_mm: 0, bed_height_mm: 600 })).toEqual(DEFAULT_BED);
    expect(bedFromMachine({ bed_width_mm: "nope", bed_height_mm: 600 })).toEqual(DEFAULT_BED);
    expect(DEFAULT_BED).toMatchObject({ width: 1220, height: 610, measuredAt: null });
  });

  it("validates jobs against the measured bed", () => {
    const job = { format: "greenhill-job" as const, version: 1 as const, name: "t", passes: [{ type: "cut" as const, speed: 600, power: 80, polylines: [[[1190, 5], [1200, 5]] as [number, number][]] }] };
    expect(validateJob(job, LASERSAUR)).toEqual([]);
    const small = profileWithBed(bedFromMachine({ bed_width_mm: 1187.5, bed_height_mm: 602 }));
    expect(validateJob(job, small)[0]).toMatch(/outside the 1187.5 × 602 mm bed/);
  });
});

describe("queue rows", () => {
  it("carry the job note (e.g. 'Edited at the laser')", async () => {
    const { jobFromRow } = await import("@/lib/queueModel");
    const row = { id: "j", name: "n", owner_id: "o", est_seconds: null, status: "queued" as const, progress: 0, stop_requested: false, error: null, queued_at: "2026-10-26T10:00:00Z", started_at: null, finished_at: null };
    expect(jobFromRow({ ...row, note: " Edited at the laser " }).note).toBe("Edited at the laser");
    expect(jobFromRow(row).note).toBeNull();
  });
});

describe("kiosk Edit tab (/kiosk-edit)", () => {
  it("only takes a session from the laser PC's kiosk origins", async () => {
    const { parseSessionMessage, KIOSK_ORIGINS } = await import("@/lib/kioskEmbed");
    const msg = { type: "lasersaur:session", access_token: "a", refresh_token: "r" };
    expect(KIOSK_ORIGINS).toEqual(["http://127.0.0.1:8765", "http://localhost:8765"]);
    expect(parseSessionMessage("http://127.0.0.1:8765", msg)).toEqual({ access_token: "a", refresh_token: "r" });
    expect(parseSessionMessage("http://localhost:8765", msg)).not.toBeNull();
    expect(parseSessionMessage("https://evil.example", msg)).toBeNull();
    expect(parseSessionMessage("http://127.0.0.1:9999", msg)).toBeNull();
    expect(parseSessionMessage("http://127.0.0.1:8765", { ...msg, type: "other" })).toBeNull();
    expect(parseSessionMessage("http://127.0.0.1:8765", { ...msg, access_token: "" })).toBeNull();
    expect(parseSessionMessage("http://127.0.0.1:8765", "lasersaur:session")).toBeNull();
  });

  it("is reachable without a cookie session (the kiosk sends one)", async () => {
    const { isPublicPath } = await import("@/lib/supabase/proxy");
    expect(isPublicPath("/kiosk-edit")).toBe(true);
    expect(isPublicPath("/edit")).toBe(false);
    expect(isPublicPath("/queue")).toBe(false);
  });
});
