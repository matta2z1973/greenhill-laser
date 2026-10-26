// Backend-facing logic, tested without the network: row mapping, validation, permissions,
// machine heartbeat interpretation and auth helpers.
import { describe, expect, it } from "vitest";
import { cleanCode, friendlyAuthError, isSchoolEmail, safeNextPath } from "@/lib/auth";
import { BUILTIN_MATERIALS, materialFromRow, materialToRow, validateMaterial, type MaterialRow } from "@/lib/materials";
import {
  archiveWindow,
  availableAction,
  buildJobRow,
  canDelete,
  deriveMachine,
  findDuplicate,
  jobFromRow,
  machineHeadline,
  nextVersionName,
  OFFLINE_AFTER_MS,
  sortQueue,
  type JobRow,
  type MachineRow,
  type QueueJob,
} from "@/lib/queueModel";
import { designPaths, designRow } from "@/lib/storage";
import { emptyScene } from "@/lib/scene";

const UID = "11111111-1111-1111-1111-111111111111";

describe("materials ↔ database rows", () => {
  const row: MaterialRow = {
    id: "aaaaaaaa-0000-0000-0000-000000000001",
    slug: "plywood-3mm",
    name: "Plywood, 3 mm (1/8″)",
    thickness_mm: "3.00", // PostgREST may return numeric as a string
    settings: {
      cut: { speed: 900, power: 90, passes: 1 },
      score: { speed: 3000, power: 20, passes: 1 },
      engrave: { speed: 6000, power: 30, passes: 1, pxsize: 0.2 },
      image: { speed: 6000, power: 35, passes: 1, pxsize: 0.15 },
    },
    active: true,
    sort_order: 10,
  };

  it("maps a seeded row to exactly the built-in Material (slug → id, uuid kept)", () => {
    const m = materialFromRow(row)!;
    const { dbId, active, sortOrder, ...rest } = m;
    expect(rest).toEqual(BUILTIN_MATERIALS.find((b) => b.id === "plywood-3mm"));
    expect([dbId, active, sortOrder]).toEqual([row.id, true, 10]);
  });

  it("round-trips Material → row → Material", () => {
    const m = materialFromRow(row)!;
    const back = materialFromRow({ ...(materialToRow(m) as MaterialRow), id: row.id });
    expect(back).toEqual(m);
    expect(materialToRow({ ...m, dbId: undefined })).not.toHaveProperty("id"); // inserts get a db default
  });

  it("fills gaps in older settings and rejects unusable ones", () => {
    const old = materialFromRow({ ...row, settings: { cut: { speed: 1, power: 2 }, score: { speed: 3, power: 4 }, engrave: { speed: 5, power: 6, pxsize: 0.3 } } })!;
    expect(old.cut.passes).toBe(1);
    expect(old.image).toEqual(old.engrave);
    expect(materialFromRow({ ...row, settings: { cut: {} } })).toBeNull();
    expect(materialFromRow({ ...row, settings: null })).toBeNull();
  });

  it("validates teacher edits with readable messages", () => {
    const good = BUILTIN_MATERIALS[0];
    expect(validateMaterial(good)).toEqual([]);
    const bad = { ...good, id: "Bad Id", name: " ", cut: { ...good.cut, speed: 0, passes: 1.5 }, image: { ...good.image, pxsize: 0 } };
    const errors = validateMaterial(bad).join("\n");
    expect(errors).toMatch(/name/);
    expect(errors).toMatch(/short id/);
    expect(errors).toMatch(/Cut: speed/);
    expect(errors).toMatch(/Cut: passes/);
    expect(errors).toMatch(/Photo raster: line gap/);
  });
});

describe("design rows", () => {
  it("keeps the scene in storage, metadata in the row", () => {
    const scene = { ...emptyScene("plywood-3mm"), id: "d1", name: "  Keychain " };
    const row = designRow(scene, UID, "mat-uuid", true, new Date("2026-10-23T12:00:00Z"));
    expect(row).toEqual({
      id: "d1",
      owner_id: UID,
      name: "Keychain",
      material_id: "mat-uuid",
      object_count: 0,
      scene_path: `${UID}/d1.json`,
      thumbnail_path: `${UID}/d1.png`,
      updated_at: "2026-10-23T12:00:00.000Z",
    });
    expect(row).not.toHaveProperty("scene");
    expect(designRow(scene, UID, null, false).thumbnail_path).toBeNull();
    expect(designPaths(UID, "x")).toEqual({ scene: `${UID}/x.json`, thumbnail: `${UID}/x.png` });
  });
});

describe("jobs", () => {
  it("builds an insert row that RLS accepts (own row, queued, progress 0)", () => {
    expect(buildJobRow({ id: "j1", uid: UID, name: " ", designId: null, materialId: "m", estSeconds: 83.6 })).toEqual({
      id: "j1",
      owner_id: UID,
      name: "Untitled design",
      job_path: `${UID}/j1.json`,
      design_id: null,
      material_id: "m",
      est_seconds: 84,
      thumbnail_path: null,
      status: "queued",
      progress: 0,
    });
  });

  const base: JobRow = {
    id: "j", name: "n", owner_id: UID, est_seconds: 60, status: "running", progress: "42.50", stop_requested: false,
    error: null, queued_at: "2026-10-23T10:00:00Z", started_at: null, finished_at: null, owner: null, material: { name: "Cardstock" },
  };

  it("maps rows, clamping progress and tolerating hidden owner profiles", () => {
    const j = jobFromRow(base);
    expect(j).toMatchObject({ progress: 42.5, ownerName: null, ownerEmail: null, materialName: "Cardstock" });
    expect(jobFromRow({ ...base, progress: 140 }).progress).toBe(100);
  });

  it("offers Cancel while waiting and Stop while cutting — never Start", () => {
    const me = { id: UID, isTeacher: false };
    const teacher = { id: "t", isTeacher: true };
    const other = { id: "o", isTeacher: false };
    const job = (status: QueueJob["status"], stopRequested = false) => ({ ...jobFromRow(base), status, stopRequested });
    expect(availableAction(job("queued"), me)).toBe("cancel");
    expect(availableAction(job("loaded"), me)).toBe("cancel");
    expect(availableAction(job("running"), me)).toBe("stop");
    expect(availableAction(job("paused"), teacher)).toBe("stop");
    expect(availableAction(job("running", true), me)).toBeNull(); // already stopping
    expect(availableAction(job("queued"), other)).toBeNull();
    for (const s of ["done", "failed", "canceled"] as const) expect(availableAction(job(s), teacher)).toBeNull();
    const all = (["queued", "loaded", "running", "paused", "done", "failed", "canceled"] as const).map((s) => availableAction(job(s), teacher));
    expect(all).not.toContain("start");
  });

  it("orders the queue by place in line and drops finished jobs", () => {
    const j = (id: string, at: string, status: QueueJob["status"], pos = at) => ({ ...jobFromRow(base), id, queuedAt: at, queuePosition: pos, status });
    const q = sortQueue([j("b", "2026-10-23T11:00:00Z", "queued"), j("x", "2026-10-23T09:00:00Z", "done"), j("a", "2026-10-23T10:00:00Z", "loaded")]);
    expect(q.map((x) => x.id)).toEqual(["a", "b"]);
    // moved to the front at the kiosk: sent last, runs first
    const moved = sortQueue([j("a", "2026-10-23T10:00:00Z", "queued"), j("c", "2026-10-23T12:00:00Z", "queued", "2026-10-23T09:59:59Z")]);
    expect(moved.map((x) => x.id)).toEqual(["c", "a"]);
  });
});

describe("machine status", () => {
  const now = Date.parse("2026-10-23T12:00:00Z");
  const row = (status: Record<string, unknown>, ageMs: number | null): MachineRow => ({
    id: "lasersaur",
    name: "Lasersaur",
    status,
    current_job_id: null,
    last_seen: ageMs == null ? null : new Date(now - ageMs).toISOString(),
  });

  it("is offline without a heartbeat in the last 30 s", () => {
    expect(deriveMachine(row({ state: "running" }, OFFLINE_AFTER_MS + 1), now)).toMatchObject({ state: "offline", online: false });
    expect(deriveMachine(row({ state: "idle" }, null), now).state).toBe("offline");
    expect(deriveMachine(null, now).state).toBe("offline");
    expect(machineHeadline(deriveMachine(null, now)).title).toBe("Offline");
  });

  it("reads the agent's status fields", () => {
    const m = deriveMachine(
      row({ state: "idle", ready: true, door_open: true, chiller_off: false, stop_messages: ["Door open", 3], message: "Close the lid", message_is_error: true, loaded_job_name: "keychain" }, 2000),
      now,
    );
    expect(m).toMatchObject({ state: "idle", online: true, ready: true, doorOpen: true, chillerOff: false, stopMessages: ["Door open"], messageIsError: true, loadedJobName: "keychain" });
    expect(machineHeadline(m)).toMatchObject({ title: "Door open", tone: "amber" });
    expect(machineHeadline({ ...m, doorOpen: false })).toMatchObject({ title: "Ready to start", tone: "green" });
    expect(machineHeadline(deriveMachine(row({ state: "running", loaded_job_name: "box" }, 0), now))).toMatchObject({ title: "Cutting", tone: "blue" });
    expect(deriveMachine(row({ state: "exploded" }, 0), now).state).toBe("idle"); // unknown → idle
  });

  it("turns a limit-switch hit red and says to home the laser", () => {
    const m = deriveMachine(row({ state: "error", stop_messages: ["Limit switch hit (x1)"] }, 0), now);
    const h = machineHeadline(m);
    expect(h).toMatchObject({ title: "Needs attention", tone: "red" });
    expect(h.detail).toMatch(/limit switch.*home the laser/i);
  });
});

describe("sign-in helpers", () => {
  it("accepts only @greenhill.org", () => {
    expect(isSchoolEmail(" Student@Greenhill.org ")).toBe(true);
    expect(isSchoolEmail("someone@gmail.com")).toBe(false);
    expect(isSchoolEmail("x@greenhill.org.evil.com")).toBe(false);
    expect(isSchoolEmail("greenhill.org")).toBe(false);
  });

  it("explains auth errors in plain words", () => {
    expect(friendlyAuthError("Database error saving new user")).toMatch(/@greenhill\.org/);
    expect(friendlyAuthError("Token has expired or is invalid")).toMatch(/code didn't work/);
    expect(friendlyAuthError("For security purposes, you can only request this after 42 seconds.")).toMatch(/wait 42 seconds/);
  });

  it("cleans pasted codes and only follows same-site redirects", () => {
    expect(cleanCode(" 123-456 ")).toBe("123456");
    expect(safeNextPath("/queue")).toBe("/queue");
    expect(safeNextPath("//evil.com")).toBe("/");
    expect(safeNextPath("/\\evil.com")).toBe("/");
    expect(safeNextPath("https://evil.com")).toBe("/");
    expect(safeNextPath(null)).toBe("/");
  });
});

describe("queueing the same design again", () => {
  const job = (id: string, name: string, status: QueueJob["status"], ownerId = UID, queuedAt = "2026-10-24T10:00:00Z"): QueueJob => ({
    id, name, ownerId, status, queuedAt, ownerName: null, ownerEmail: null, materialName: null, estSeconds: null, progress: 0, stopRequested: false, error: null, startedAt: null, finishedAt: null, thumbnailPath: null, queuePosition: queuedAt, note: null,
  });

  it("finds the student's own waiting copy by name, ignoring case and other people", () => {
    const jobs = [job("a", "Keychain", "queued", "someone-else"), job("b", "keychain ", "queued"), job("c", "Keychain", "done")];
    expect(findDuplicate(jobs, UID, "Keychain")?.id).toBe("b");
    expect(findDuplicate(jobs, UID, "Coaster")).toBeNull();
  });

  it("prefers a copy that can still be replaced", () => {
    const jobs = [job("run", "Box", "running", UID, "2026-10-24T09:00:00Z"), job("wait", "Box", "queued")];
    expect(findDuplicate(jobs, UID, "Box")?.id).toBe("wait");
    expect(findDuplicate([jobs[0]], UID, "Box")?.id).toBe("run");
  });

  it("numbers versions after the highest one used", () => {
    expect(nextVersionName("Keychain", ["Keychain"])).toBe("Keychain v2");
    expect(nextVersionName("Keychain", ["Keychain", "Keychain v2", "keychain v4", "Coaster v9"])).toBe("Keychain v5");
    expect(nextVersionName("Keychain v2", ["Keychain v2"])).toBe("Keychain v3");
  });
});

describe("archive and delete", () => {
  it("turns a filter into a time window", () => {
    const now = new Date(2026, 9, 24, 15, 0);
    expect(archiveWindow({ days: 2 }, now)).toEqual({ since: new Date(2026, 9, 22, 15, 0), until: null });
    expect(archiveWindow({ date: "2026-10-20" }, now)).toEqual({ since: new Date(2026, 9, 20), until: new Date(2026, 9, 21) });
  });

  it("lets owners and teachers delete, never a job that is cutting", () => {
    const me = { id: UID, isTeacher: false };
    expect(canDelete({ status: "queued", ownerId: UID }, me)).toBe(true);
    expect(canDelete({ status: "done", ownerId: UID }, me)).toBe(true);
    expect(canDelete({ status: "done", ownerId: "other" }, me)).toBe(false);
    expect(canDelete({ status: "done", ownerId: "other" }, { id: UID, isTeacher: true })).toBe(true);
    expect(canDelete({ status: "running", ownerId: UID }, me)).toBe(false);
    expect(canDelete({ status: "paused", ownerId: UID }, { id: UID, isTeacher: true })).toBe(false);
    expect(canDelete({ status: "queued", ownerId: UID }, null)).toBe(false);
  });

  it("records the thumbnail path only when one was uploaded", () => {
    const base = { id: "j1", uid: UID, name: "Box", designId: null, materialId: null, estSeconds: 10 };
    expect(buildJobRow({ ...base, hasThumbnail: true }).thumbnail_path).toBe(`${UID}/j1.png`);
    expect(buildJobRow(base).thumbnail_path).toBeNull();
  });
});
