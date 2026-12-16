// Teacher tools: reorder targets, approval rules, the job settings summary and the job log.
import { describe, expect, it } from "vitest";
import { buildJob, type ImageBaker } from "@/lib/job";
import { translate } from "@/lib/geometry";
import { formatStep, jobSettings, parseSettings, settingsSummary } from "@/lib/jobSettings";
import { csvCell, filterByPerson, logFromRow, logWindow, people, toCsv, type JobLogRow } from "@/lib/jobLogModel";
import {
  applyWaitingOrder,
  buildJobRow,
  canMove,
  canReview,
  deriveMachine,
  jobFromRow,
  moveItem,
  moveTarget,
  needsApproval,
  type JobRow,
  type QueueJob,
} from "@/lib/queueModel";
import type { OperationRow, VectorObject } from "@/lib/scene";

const UID = "11111111-1111-1111-1111-111111111111";

describe("reordering the queue", () => {
  const ids = ["a", "b", "c", "d"];

  it("names the job to land in front of, or the end of the line", () => {
    expect(moveTarget(ids, 3, 0)).toEqual({ jobId: "d", beforeId: "a" });
    expect(moveTarget(ids, 0, 1)).toEqual({ jobId: "a", beforeId: "c" }); // a goes between b and c
    expect(moveTarget(ids, 1, 3)).toEqual({ jobId: "b", beforeId: null }); // to the end
    expect(moveTarget(ids, 2, 1)).toEqual({ jobId: "c", beforeId: "b" });
    expect(moveTarget(ids, 0, 99)).toEqual({ jobId: "a", beforeId: null }); // clamped
    expect(moveTarget(ids, 0, -5)).toBeNull(); // already first
    expect(moveTarget(ids, 2, 2)).toBeNull();
    expect(moveTarget(ids, 7, 0)).toBeNull();
  });

  it("agrees with the optimistic order it shows", () => {
    for (let from = 0; from < ids.length; from++) {
      for (let to = 0; to < ids.length; to++) {
        const t = moveTarget(ids, from, to);
        const next = moveItem(ids, from, to);
        if (!t) continue;
        const at = next.indexOf(t.jobId);
        expect(next[at + 1] ?? null).toBe(t.beforeId);
      }
    }
  });

  const base: JobRow = {
    id: "j", name: "n", owner_id: UID, est_seconds: 60, status: "queued", progress: 0, stop_requested: false,
    error: null, queued_at: "2026-10-23T10:00:00Z", started_at: null, finished_at: null,
  };
  const job = (id: string, status: QueueJob["status"] = "queued"): QueueJob => ({ ...jobFromRow(base), id, status });

  it("rearranges only the waiting jobs; the loaded one keeps its place", () => {
    const active = [job("L", "loaded"), job("a"), job("b"), job("c")];
    expect(applyWaitingOrder(active, ["c", "a", "b"]).map((j) => j.id)).toEqual(["L", "c", "a", "b"]);
    expect(applyWaitingOrder(active, null)).toBe(active);
    expect(applyWaitingOrder(active, ["c", "a"])).toBe(active); // the queue changed: ignore
  });

  it("is for teachers, and only for jobs still waiting in line", () => {
    const teacher = { isTeacher: true };
    expect(canMove(job("a"), teacher)).toBe(true);
    expect(canMove(job("a", "loaded"), teacher)).toBe(false);
    expect(canMove(job("a", "running"), teacher)).toBe(false);
    expect(canMove(job("a"), { isTeacher: false })).toBe(false);
    expect(canMove(job("a"), null)).toBe(false);
  });
});

describe("teacher approval", () => {
  const now = Date.parse("2026-10-30T12:00:00Z");
  const machine = (requireApproval: boolean) =>
    deriveMachine({ id: "lasersaur", name: "Lasersaur", status: {}, current_job_id: null, last_seen: new Date(now).toISOString(), require_approval: requireApproval }, now);
  const job = (status: QueueJob["status"], approvedAt: string | null = null) => ({ status, approvedAt });

  it("reads the machine setting", () => {
    expect(machine(true).requireApproval).toBe(true);
    expect(machine(false).requireApproval).toBe(false);
    expect(deriveMachine(null).requireApproval).toBe(false);
  });

  it("marks waiting, unapproved jobs only when the laser requires approval", () => {
    expect(needsApproval(job("queued"), machine(true))).toBe(true);
    expect(needsApproval(job("loaded"), machine(true))).toBe(true);
    expect(needsApproval(job("queued", "2026-10-30T11:00:00Z"), machine(true))).toBe(false);
    expect(needsApproval(job("queued"), machine(false))).toBe(false);
    expect(needsApproval(job("running"), machine(true))).toBe(false);
    expect(needsApproval(job("done"), machine(true))).toBe(false);
    expect(needsApproval(job("queued"), null)).toBe(false);
  });

  it("lets only teachers approve or reject", () => {
    expect(canReview(job("queued"), machine(true), { isTeacher: true })).toBe(true);
    expect(canReview(job("queued"), machine(true), { isTeacher: false })).toBe(false);
    expect(canReview(job("queued"), machine(false), { isTeacher: true })).toBe(false);
  });

  it("never puts approval in a student's insert row", () => {
    const row = buildJobRow({ id: "j1", uid: UID, name: "Box", designId: null, materialId: null, estSeconds: 1, settings: { v: 1, steps: [] } });
    expect(row).not.toHaveProperty("approved_at");
    expect(row).not.toHaveProperty("approved_by");
    expect(row.settings).toEqual({ v: 1, steps: [] });
    expect(buildJobRow({ id: "j1", uid: UID, name: "Box", designId: null, materialId: null, estSeconds: 1 })).not.toHaveProperty("settings");
    expect(jobFromRow({ id: "j", name: "n", owner_id: UID, est_seconds: null, status: "queued", progress: 0, stop_requested: false, error: null, queued_at: "x", started_at: null, finished_at: null, approved_at: "2026-10-30T11:00:00Z" }).approvedAt).toBe("2026-10-30T11:00:00Z");
  });
});

describe("job settings summary", () => {
  const square = (x: number, s: number) => ({ closed: true, points: [[x, 0], [x + s, 0], [x + s, s], [x, s], [x, 0]] as [number, number][] });
  const obj: VectorObject = {
    id: "o",
    kind: "vector",
    name: "o",
    width: 50,
    height: 10,
    matrix: translate(10, 10),
    shapes: [
      { stroke: "#FF0000", fill: null, paths: [square(0, 10)] },
      { stroke: "#0000FF", fill: null, paths: [square(20, 10)] },
      { stroke: null, fill: "#00A000", paths: [square(40, 10)] },
    ],
  };
  const row = (id: string, color: string, operation: OperationRow["operation"], extra: Partial<OperationRow> = {}): OperationRow => ({
    id, source: { kind: "color", color }, operation, speed: 600, power: 80, passes: 1, pxsize: 0.2, ...extra,
  });
  const baker: ImageBaker = async () => "data:image/png;base64,AAAA";

  it("summarises each step that built a pass, with its extras", async () => {
    const rows = [
      row("cut", "#FF0000", "cut", { speed: 900, power: 90, kerf: 0.15, tabs: { count: 2, width: 1 } }),
      row("score", "#0000FF", "score", { passes: 2 }),
      row("fill", "#00A000", "engrave", { fillStyle: "crosshatch", hatchSpacing: 0.5, hatchAngle: 45 }),
      row("empty", "#FF00FF", "cut"), // no shapes in this colour: builds nothing
      row("skip", "#808080", "ignore"),
    ];
    const job = await buildJob({ name: "t", objects: [obj] }, rows, { bakeImage: baker });
    const s = jobSettings([obj], rows, job);
    expect(s.steps.map((x) => x.op)).toEqual(["cut", "score", "fill"]);
    expect(s.steps[0]).toMatchObject({ op: "cut", speed: 900, power: 90, passes: 1, kerf: 0.15, tabs: 2 });
    expect(s.steps[1]).toMatchObject({ op: "score", passes: 2 });
    expect(s.steps[2]).toMatchObject({ op: "fill", fill: "crosshatch", spacing: 0.5, angle: 45 });
    expect(s.airAssist).toBe(true);
    expect(JSON.stringify(s).length).toBeLessThan(16000); // the database's size cap
  });

  it("marks raster options and photos", async () => {
    const rows = [row("r", "#00A000", "engrave", { speed: 6000, power: 30, pxsize: 0.15, direction: "vertical", bidirectional: false })];
    const job = await buildJob({ name: "t", objects: [obj] }, rows, { bakeImage: baker });
    const [r] = jobSettings([obj], rows, job).steps;
    expect(r).toMatchObject({ op: "raster", pxsize: 0.15, vertical: true, oneWay: true });
    expect(formatStep(r)).toBe("Raster 6000 mm/min 30% 0.15 mm gap vertical one-direction");
    expect(formatStep({ op: "photo", label: "cat", speed: 5000, power: 35, passes: 1, pxsize: 0.1, dithered: true })).toBe("Photo 5000 mm/min 35% 0.1 mm gap dithered");
  });

  it("formats one line per job and tolerates old or odd rows", () => {
    const v = { v: 1, steps: [{ op: "cut", label: "Red", speed: 900, power: 90, passes: 2, kerf: 0.1 }, { junk: true }] };
    expect(settingsSummary(v)).toBe("Cut 900 mm/min 90% ×2 kerf 0.1 mm (Red)");
    expect(parseSettings(null)).toBeNull();
    expect(parseSettings({ steps: "nope" })).toBeNull();
    expect(settingsSummary(null)).toBe("");
  });
});

describe("job log", () => {
  const row = (over: Partial<JobLogRow> = {}): JobLogRow => ({
    id: 1, job_id: "j1", owner_id: UID, owner_email: "sam@greenhill.org", owner_name: "Sam Lee", job_name: "Keychain", material_name: "Plywood 3 mm",
    settings: { v: 1, steps: [{ op: "cut", label: "Red", speed: 900, power: 90, passes: 1 }] }, status: "done", error: null, note: null,
    started_at: "2026-10-30T10:00:00Z", finished_at: "2026-10-30T10:01:30Z", approved_by_name: null, ...over,
  });

  it("maps rows with duration, settings and details", () => {
    const e = logFromRow(row({ status: "stopped", error: "Stopped at the laser at 40%", note: "Edited at the laser" }));
    expect(e).toMatchObject({ person: "Sam Lee", seconds: 90, result: "stopped", detail: "Stopped at the laser at 40% · Edited at the laser", settings: "Cut 900 mm/min 90% (Red)" });
    expect(logFromRow(row({ owner_name: null, owner_id: null })).person).toBe("sam@greenhill.org");
  });

  it("turns the date range into whole local days", () => {
    expect(logWindow("2026-10-01", "2026-10-30")).toEqual({ since: new Date(2026, 9, 1), until: new Date(2026, 9, 31) });
    expect(logWindow(null, "")).toEqual({ since: null, until: null });
    expect(logWindow("garbage", null).since).toBeNull();
  });

  it("filters by person, including people whose account is gone", () => {
    const entries = [logFromRow(row()), logFromRow(row({ id: 2, owner_id: null, owner_email: "old@greenhill.org", owner_name: null })), logFromRow(row({ id: 3 }))];
    const who = people(entries);
    expect(who.map((p) => p.label)).toEqual(["old@greenhill.org", "Sam Lee (sam@greenhill.org)"]);
    expect(filterByPerson(entries, who[1].key).map((e) => e.id)).toEqual([1, 3]);
    expect(filterByPerson(entries, who[0].key).map((e) => e.id)).toEqual([2]);
    expect(filterByPerson(entries, null)).toHaveLength(3);
  });

  it("exports CSV that spreadsheets read safely", () => {
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(null)).toBe("");
    const csv = toCsv([logFromRow(row({ job_name: "Box, big" }))]);
    const [header, line] = csv.trim().split("\r\n");
    expect(header.split(",")[0]).toBe("Started");
    expect(line).toContain('"Box, big"');
    expect(line).toContain("Done");
    expect(line).toContain("1 min 30 s");
  });
});

describe("queued scene snapshot", () => {
  it("sits next to the job file", async () => {
    const { jobScenePath, jobFilePath } = await import("@/lib/queueModel");
    expect(jobScenePath(jobFilePath("u1", "j1"))).toBe("u1/j1.scene.json");
  });
});
