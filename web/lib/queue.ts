/**
 * Job queue access. The ONLY module that talks to the `jobs`/`machines` tables and `jobs` bucket.
 * There is intentionally no function that starts a job: cuts start only at the machine.
 */
import type { GreenhillJob } from "./job/types";
import type { JobSettings } from "./jobSettings";
import { bedFromMachine, type BedSize } from "./machine";
import { materialUuid } from "./materials";
import {
  ACTIVE_STATUSES,
  ARCHIVE_STATUSES,
  archiveWindow,
  buildJobRow,
  findDuplicate,
  nextVersionName,
  deriveMachine,
  friendlyQueueError,
  jobFilePath,
  jobFromRow,
  jobScenePath,
  jobThumbPath,
  type ArchiveRange,
  type JobAction,
  type JobRow,
  type MachineRow,
  type MachineView,
  type QueueJob,
} from "./queueModel";
import { designExists } from "./storage";
import { newId, type Scene } from "./scene";
import { getSupabase, requireUserId } from "./supabase/client";

export interface DesignMeta {
  designId: string;
  designName: string;
  /** Material slug (scene.materialId). */
  materialId: string;
  /** Rough time from the preview estimate, seconds. */
  estimatedSeconds?: number;
  /** Steps summary for the job log (lib/jobSettings.ts). */
  settings?: JobSettings | null;
}

export interface QueuedJob {
  id: string;
  status: "queued";
  /** Set when replacing was asked for but the old copy had already started. */
  replaceFailed?: string;
}

export interface DuplicateJob {
  job: QueueJob;
  /** Name to use if the student keeps both, e.g. "Keychain v2". */
  versionName: string;
}

const JOB_COLUMNS =
  "id, name, owner_id, est_seconds, status, progress, stop_requested, error, queued_at, started_at, finished_at, thumbnail_path, job_path, queue_position, note, approved_at, owner:profiles!jobs_owner_id_fkey(full_name, email), material:materials(name)";
const THUMBS = "job-thumbs";
export const MACHINE_ID = "lasersaur";

/** The student's own job with this name that is still in the queue, if any. */
export async function findMyQueuedCopy(name: string): Promise<DuplicateJob | null> {
  const [uid, jobs] = await Promise.all([requireUserId(), listQueue()]);
  const dup = findDuplicate(jobs, uid, name);
  if (!dup) return null;
  const mine = [...jobs, ...(await listMyRecentJobs(50).catch(() => []))].filter((j) => j.ownerId === uid).map((j) => j.name);
  return { job: dup, versionName: nextVersionName(name, mine) };
}

/**
 * Upload the job file first, then insert the row (the agent never sees a row without a file).
 * With `replaceJobId` the new job takes that waiting job's place in line and the old one is canceled.
 */
export async function submitJob(job: GreenhillJob, meta: DesignMeta, opts: { replaceJobId?: string; thumbnail?: Blob | null; scene?: Scene } = {}): Promise<QueuedJob> {
  const sb = getSupabase();
  const uid = await requireUserId();
  const id = newId();
  const path = jobFilePath(uid, id);

  const up = await sb.storage.from("jobs").upload(path, new Blob([JSON.stringify(job)], { type: "application/json" }), {
    contentType: "application/json",
    upsert: false,
  });
  if (up.error) throw new Error(friendlyQueueError(up.error.message, "The job couldn't be uploaded."));
  if (opts.scene) await uploadJobScene(path, opts.scene);

  // Jobs may only reference designs that were saved; unsaved work is queued without a link.
  const [designId, materialId] = await Promise.all([
    designExists(meta.designId).then((ok) => (ok ? meta.designId : null)).catch(() => null),
    materialUuid(meta.materialId).catch(() => null),
  ]);
  // A missing thumbnail is fine: the queue shows a placeholder and the kiosk draws its own.
  const hasThumbnail = !!opts.thumbnail &&
    !(await sb.storage.from(THUMBS).upload(jobThumbPath(uid, id), opts.thumbnail, { contentType: "image/png", upsert: false })).error;
  const row = buildJobRow({ id, uid, name: meta.designName || job.name, designId, materialId, estSeconds: meta.estimatedSeconds ?? null, hasThumbnail, settings: meta.settings });
  const { error } = await sb.from("jobs").insert(row);
  if (error) {
    await sb.storage.from("jobs").remove([path, jobScenePath(path)]); // don't leave orphan files behind
    if (hasThumbnail) await sb.storage.from(THUMBS).remove([jobThumbPath(uid, id)]);
    throw new Error(friendlyQueueError(error.message, "The job couldn't be queued."));
  }
  if (opts.replaceJobId) {
    const r = await sb.rpc("replace_queued_job", { old_job: opts.replaceJobId, new_job: id });
    // The new job is queued either way; it just goes to the back of the line.
    if (r.error) return { id, status: "queued", replaceFailed: r.error.message };
  }
  return { id, status: "queued" };
}

/** Everything waiting for or on the laser, oldest first. */
export async function listQueue(): Promise<QueueJob[]> {
  const { data, error } = await getSupabase()
    .from("jobs")
    .select(JOB_COLUMNS)
    .eq("machine_id", MACHINE_ID)
    .in("status", ACTIVE_STATUSES)
    .order("queue_position", { ascending: true });
  if (error) throw new Error(friendlyQueueError(error.message, "The queue couldn't be loaded."));
  return (data as unknown as JobRow[]).map(jobFromRow);
}

/** The signed-in user's latest jobs, any status (shows failure reasons). */
export async function listMyRecentJobs(limit = 10): Promise<QueueJob[]> {
  const uid = await requireUserId();
  const { data, error } = await getSupabase()
    .from("jobs")
    .select(JOB_COLUMNS)
    .eq("owner_id", uid)
    .order("queued_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(friendlyQueueError(error.message, "Your jobs couldn't be loaded."));
  return (data as unknown as JobRow[]).map(jobFromRow);
}

/** Finished jobs (done, failed, canceled) on this laser, newest first. */
export async function listArchive(range: ArchiveRange): Promise<QueueJob[]> {
  const { since, until } = archiveWindow(range);
  let q = getSupabase()
    .from("jobs")
    .select(JOB_COLUMNS)
    .eq("machine_id", MACHINE_ID)
    .in("status", ARCHIVE_STATUSES)
    .gte("finished_at", since.toISOString());
  if (until) q = q.lt("finished_at", until.toISOString());
  const { data, error } = await q.order("finished_at", { ascending: false }).limit(300);
  if (error) throw new Error(friendlyQueueError(error.message, "Finished jobs couldn't be loaded."));
  return (data as unknown as JobRow[]).map(jobFromRow);
}

/**
 * Store the scene a job was built from next to its file (see jobScenePath). Best effort: without
 * it, editing falls back to the saved design or the job file, as before.
 */
export async function uploadJobScene(jobPath: string, scene: Scene): Promise<void> {
  await getSupabase()
    .storage.from("jobs")
    .upload(jobScenePath(jobPath), new Blob([JSON.stringify(scene)], { type: "application/json" }), { contentType: "application/json", upsert: true })
    .catch(() => undefined);
}

/** Delete a job (not one that is cutting) and its files. RLS decides who may. */
export async function deleteJob(job: QueueJob): Promise<void> {
  const sb = getSupabase();
  const { data, error } = await sb.from("jobs").delete().eq("id", job.id).not("status", "in", "(running,paused)").select("job_path, thumbnail_path");
  if (error) throw new Error(friendlyQueueError(error.message, "The job couldn't be deleted."));
  const row = (data as { job_path: string; thumbnail_path: string | null }[] | null)?.[0];
  if (!row) throw new Error("That job couldn't be deleted. It may be cutting right now, or it isn't yours.");
  // Best effort: an orphan file is harmless.
  await Promise.all([
    sb.storage.from("jobs").remove([row.job_path, jobScenePath(row.job_path)]),
    row.thumbnail_path ? sb.storage.from(THUMBS).remove([row.thumbnail_path]) : null,
  ]).catch(() => undefined);
}

/**
 * Delete several jobs at once (teachers). Jobs that are cutting, or that the viewer may not
 * delete, are left alone; returns how many were deleted.
 */
export async function deleteJobs(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const sb = getSupabase();
  const { data, error } = await sb.from("jobs").delete().in("id", ids).not("status", "in", "(running,paused)").select("job_path, thumbnail_path");
  if (error) throw new Error(friendlyQueueError(error.message, "The jobs couldn't be deleted."));
  const rows = (data as { job_path: string; thumbnail_path: string | null }[] | null) ?? [];
  const files = rows.flatMap((r) => [r.job_path, jobScenePath(r.job_path)]);
  const thumbs = rows.map((r) => r.thumbnail_path).filter((p): p is string => !!p);
  // Best effort: an orphan file is harmless.
  await Promise.all([files.length ? sb.storage.from("jobs").remove(files) : null, thumbs.length ? sb.storage.from(THUMBS).remove(thumbs) : null]).catch(() => undefined);
  return rows.length;
}

const thumbCache = new Map<string, { url: string; expires: number }>();

/** Signed URLs for job thumbnails (cached for most of their hour). */
export async function thumbnailUrls(paths: string[]): Promise<Record<string, string>> {
  const now = Date.now();
  const missing = [...new Set(paths)].filter((p) => (thumbCache.get(p)?.expires ?? 0) < now);
  if (missing.length) {
    const { data } = await getSupabase().storage.from(THUMBS).createSignedUrls(missing, 3600);
    for (const d of data ?? []) if (d.signedUrl && d.path) thumbCache.set(d.path, { url: d.signedUrl, expires: now + 50 * 60_000 });
  }
  const out: Record<string, string> = {};
  for (const p of paths) {
    const hit = thumbCache.get(p);
    if (hit) out[p] = hit.url;
  }
  return out;
}

/** Measured bed size from the kiosk's "Initialize bed", or the built-in size. */
export async function getBedSize(): Promise<BedSize> {
  const { data, error } = await getSupabase().from("machines").select("bed_width_mm, bed_height_mm, bed_calibrated_at").eq("id", MACHINE_ID).maybeSingle();
  if (error) throw new Error(friendlyQueueError(error.message, "The laser's bed size couldn't be loaded."));
  return bedFromMachine(data);
}

export async function getMachine(): Promise<MachineView> {
  const { data, error } = await getSupabase().from("machines").select("id, name, status, current_job_id, last_seen, require_approval").eq("id", MACHINE_ID).maybeSingle();
  if (error) throw new Error(friendlyQueueError(error.message, "The laser's status couldn't be loaded."));
  return deriveMachine(data as MachineRow | null);
}

/**
 * Cancel (queued/loaded) or request a stop (running/paused). Owners go through the
 * `owner_job_action` RPC; teachers may update any job directly (RLS allows it).
 */
export async function jobAction(job: QueueJob, action: JobAction, viewer: { id: string; isTeacher: boolean }): Promise<void> {
  const sb = getSupabase();
  let error: { message: string } | null;
  if (job.ownerId === viewer.id) {
    ({ error } = await sb.rpc("owner_job_action", { job: job.id, action }));
  } else if (viewer.isTeacher) {
    ({ error } =
      action === "cancel"
        ? await sb.from("jobs").update({ status: "canceled", finished_at: new Date().toISOString() }).eq("id", job.id).in("status", ["queued", "loaded"])
        : await sb.from("jobs").update({ stop_requested: true }).eq("id", job.id).in("status", ["running", "paused"]));
  } else {
    throw new Error("You can only cancel or stop your own jobs.");
  }
  if (error) throw new Error(friendlyQueueError(error.message, action === "cancel" ? "The job couldn't be canceled." : "The stop request couldn't be sent."));
}

/**
 * Approve (or take back the approval of) a waiting job: it may then be started *at the laser*.
 * This never loads or starts anything. Teachers only (the kiosk uses the same RPC after a PIN).
 */
export async function setJobApproval(jobId: string, approved: boolean): Promise<void> {
  const { error } = await getSupabase().rpc("set_job_approval", { job: jobId, approved });
  if (error) throw new Error(friendlyQueueError(error.message, approved ? "The job couldn't be approved." : "The approval couldn't be taken back."));
}

/** Reject a waiting job: it is canceled with the note "Not approved by <teacher>". */
export async function rejectJob(jobId: string): Promise<void> {
  const { error } = await getSupabase().rpc("reject_job", { job: jobId });
  if (error) throw new Error(friendlyQueueError(error.message, "The job couldn't be rejected."));
}

/** Teachers: move a waiting job to just before `beforeId` (null: the end of the line). */
export async function moveQueuedJob(jobId: string, beforeId: string | null): Promise<void> {
  const { error } = await getSupabase().rpc("move_queued_job", { job: jobId, before_job: beforeId });
  if (error) throw new Error(friendlyQueueError(error.message, "The job couldn't be moved."));
}

/** Teachers: whether students' jobs on this laser need approval before they can be cut. */
export async function setRequireApproval(on: boolean): Promise<void> {
  const { data, error } = await getSupabase().from("machines").update({ require_approval: on }).eq("id", MACHINE_ID).select("id");
  if (error) throw new Error(friendlyQueueError(error.message, "The setting couldn't be saved."));
  if (!data?.length) throw new Error("The setting couldn't be saved (only teachers can change it).");
}

/**
 * Live updates: Realtime on `jobs` and `machines`, with polling as a fallback, plus a slow
 * poll regardless so the 30-second offline rule is noticed when the agent goes silent.
 * Machine heartbeats (~3 s) only refresh the machine, not the whole queue.
 */
export function subscribeQueue(handlers: { onJobs(): void; onMachine(): void; onLive?(live: boolean): void }): () => void {
  const sb = getSupabase();
  let live = false;
  const all = () => {
    handlers.onJobs();
    handlers.onMachine();
  };
  const channel = sb
    .channel(`queue-${newId()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "jobs" }, () => handlers.onJobs())
    .on("postgres_changes", { event: "*", schema: "public", table: "machines" }, () => handlers.onMachine())
    .subscribe((status) => {
      live = status === "SUBSCRIBED";
      handlers.onLive?.(live);
      if (live) all(); // catch anything missed while connecting
    });
  all(); // initial load, without waiting for the Realtime connection
  const slow = setInterval(all, 10_000);
  const fast = setInterval(() => !live && all(), 4_000);
  return () => {
    clearInterval(slow);
    clearInterval(fast);
    void sb.removeChannel(channel);
  };
}
