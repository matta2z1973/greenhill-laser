/**
 * Job queue access. The ONLY module that talks to the `jobs`/`machines` tables and `jobs` bucket.
 * There is intentionally no function that starts a job: cuts start only at the machine.
 */
import type { GreenhillJob } from "./job/types";
import { materialUuid } from "./materials";
import {
  ACTIVE_STATUSES,
  buildJobRow,
  findDuplicate,
  nextVersionName,
  deriveMachine,
  friendlyQueueError,
  jobFilePath,
  jobFromRow,
  type JobAction,
  type JobRow,
  type MachineRow,
  type MachineView,
  type QueueJob,
} from "./queueModel";
import { designExists } from "./storage";
import { newId } from "./scene";
import { getSupabase, requireUserId } from "./supabase/client";

export interface DesignMeta {
  designId: string;
  designName: string;
  /** Material slug (scene.materialId). */
  materialId: string;
  /** Rough time from the preview estimate, seconds. */
  estimatedSeconds?: number;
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
  "id, name, owner_id, est_seconds, status, progress, stop_requested, error, queued_at, started_at, finished_at, owner:profiles(full_name, email), material:materials(name)";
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
export async function submitJob(job: GreenhillJob, meta: DesignMeta, opts: { replaceJobId?: string } = {}): Promise<QueuedJob> {
  const sb = getSupabase();
  const uid = await requireUserId();
  const id = newId();
  const path = jobFilePath(uid, id);

  const up = await sb.storage.from("jobs").upload(path, new Blob([JSON.stringify(job)], { type: "application/json" }), {
    contentType: "application/json",
    upsert: false,
  });
  if (up.error) throw new Error(friendlyQueueError(up.error.message, "The job couldn't be uploaded."));

  // Jobs may only reference designs that were saved; unsaved work is queued without a link.
  const [designId, materialId] = await Promise.all([
    designExists(meta.designId).then((ok) => (ok ? meta.designId : null)).catch(() => null),
    materialUuid(meta.materialId).catch(() => null),
  ]);
  const row = buildJobRow({ id, uid, name: meta.designName || job.name, designId, materialId, estSeconds: meta.estimatedSeconds ?? null });
  const { error } = await sb.from("jobs").insert(row);
  if (error) {
    await sb.storage.from("jobs").remove([path]); // don't leave an orphan file behind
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
    .order("queued_at", { ascending: true });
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

export async function getMachine(): Promise<MachineView> {
  const { data, error } = await getSupabase().from("machines").select("id, name, status, current_job_id, last_seen").eq("id", MACHINE_ID).maybeSingle();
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
