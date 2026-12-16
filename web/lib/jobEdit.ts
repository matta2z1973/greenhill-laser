/**
 * Opening a waiting job in the editor (/edit) and swapping it for the edited version.
 * The student's saved design is never changed: only a new job file and job row are written.
 * Nothing here can start a cut — the new copy is just "queued".
 */
import type { GreenhillJob } from "./job/types";
import type { JobSettings } from "./jobSettings";
import { sceneFromJob } from "./job/rebuild";
import { friendlyReplaceError, isWaiting, replaceVia, type Viewer } from "./jobEditModel";
import { DEFAULT_MATERIAL_ID } from "./materials";
import { uploadJobScene } from "./queue";
import { buildJobRow, friendlyQueueError, jobFilePath, jobScenePath, jobThumbPath, type JobStatus } from "./queueModel";
import { migrateScene, newId, type Scene } from "./scene";
import { loadDesign } from "./storage";
import { getSupabase, requireUserId } from "./supabase/client";

export interface EditableJob {
  id: string;
  name: string;
  ownerId: string;
  ownerName: string | null;
  ownerEmail: string | null;
  status: JobStatus;
  note: string | null;
  designId: string | null;
  /** Material uuid (kept on the new copy) and slug (for the editor). */
  materialId: string | null;
  materialSlug: string;
  jobPath: string;
}

export class JobNotWaitingError extends Error {}

export interface OpenedJob {
  job: EditableJob;
  scene: Scene;
  /** Where the scene came from; "job-file" when there was no (readable) saved design. */
  source: "design" | "job-file";
  notice?: string;
}

interface Row {
  id: string;
  name: string;
  owner_id: string;
  status: JobStatus;
  note: string | null;
  design_id: string | null;
  material_id: string | null;
  job_path: string;
  owner?: { full_name: string | null; email: string } | null;
  material?: { slug: string } | null;
}

export async function loadJobForEdit(jobId: string): Promise<OpenedJob> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from("jobs")
    .select("id, name, owner_id, status, note, design_id, material_id, job_path, owner:profiles!jobs_owner_id_fkey(full_name, email), material:materials(slug)")
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw new Error(friendlyQueueError(error.message, "That job couldn't be loaded."));
  const r = data as unknown as Row | null;
  if (!r) throw new Error("That job wasn't found. It may have been deleted.");
  const job: EditableJob = {
    id: r.id,
    name: r.name,
    ownerId: r.owner_id,
    ownerName: r.owner?.full_name ?? null,
    ownerEmail: r.owner?.email ?? null,
    status: r.status,
    note: r.note,
    designId: r.design_id,
    materialId: r.material_id,
    materialSlug: r.material?.slug ?? DEFAULT_MATERIAL_ID,
    jobPath: r.job_path,
  };
  if (!isWaiting(job.status)) {
    throw new JobNotWaitingError(`“${job.name}” is no longer waiting (it has started, finished or been canceled), so it can't be edited.`);
  }

  // The exact scene that was queued, when the job has one (queued after Dec 2026).
  const snap = await sb.storage.from("jobs").download(jobScenePath(job.jobPath)).catch(() => null);
  if (snap && !snap.error && snap.data) {
    const queued = migrateScene(JSON.parse(await snap.data.text()));
    // A fresh scene id: this copy must never be saved over the student's design.
    if (queued) return { job, scene: { ...queued, id: newId(), name: job.name }, source: "design" };
  }

  let notice: string | undefined;
  if (job.designId) {
    try {
      const design = await loadDesign(job.designId);
      // A fresh scene id: this copy must never be saved over the student's design.
      return { job, scene: { ...design, id: newId(), name: job.name }, source: "design" };
    } catch {
      notice = "The saved design couldn't be opened, so this was rebuilt from the queued job.";
    }
  }
  const file = await sb.storage.from("jobs").download(job.jobPath);
  if (file.error || !file.data) throw new Error("The job's file couldn't be downloaded.");
  const parsed = JSON.parse(await file.data.text()) as GreenhillJob;
  if (parsed?.format !== "greenhill-job" || parsed.version !== 1) throw new Error("The job's file isn't a greenhill-job we can open.");
  return { job, scene: sceneFromJob(parsed, { materialId: job.materialSlug, name: job.name }), source: "job-file", notice };
}

/**
 * Upload the edited job (and thumbnail) to the signed-in user's own folders, then swap it in:
 * the owner via `replace_queued_job`, the laser PC or a teacher via `staff_replace_job` (which
 * keeps the original owner, design, material and place in line). Returns the new job id.
 */
export async function replaceEditedJob(
  original: EditableJob,
  edited: GreenhillJob,
  viewer: Viewer,
  extras: { name: string; estSeconds: number | null; thumbnail: Blob | null; settings?: JobSettings | null; scene?: Scene },
): Promise<string> {
  const via = replaceVia(viewer, original.ownerId);
  if (!via) throw new Error("Only the job's owner, the laser PC or a teacher can change this job.");
  const sb = getSupabase();
  const uid = await requireUserId();
  const id = newId();
  const path = jobFilePath(uid, id);
  const thumbPath = jobThumbPath(uid, id);

  const up = await sb.storage.from("jobs").upload(path, new Blob([JSON.stringify(edited)], { type: "application/json" }), { contentType: "application/json", upsert: false });
  if (up.error) throw new Error(friendlyQueueError(up.error.message, "The edited job couldn't be uploaded."));
  const hasThumb = !!extras.thumbnail && !(await sb.storage.from("job-thumbs").upload(thumbPath, extras.thumbnail, { contentType: "image/png", upsert: false })).error;
  if (extras.scene) await uploadJobScene(path, extras.scene);
  const cleanup = async () => {
    await sb.storage.from("jobs").remove([path, jobScenePath(path)]);
    if (hasThumb) await sb.storage.from("job-thumbs").remove([thumbPath]);
  };

  if (via === "staff") {
    const { error } = await sb.rpc("staff_replace_job", {
      old_job: original.id,
      new_job: id,
      new_job_path: path,
      new_name: extras.name,
      new_est_seconds: extras.estSeconds,
      new_thumbnail_path: hasThumb ? thumbPath : null,
      new_settings: extras.settings ?? null,
    });
    if (error) {
      await cleanup();
      throw new Error(friendlyReplaceError(error.message));
    }
    return id;
  }

  // Owner: queue the new copy as their own job, then let it take the old one's place.
  const row = buildJobRow({ id, uid, name: extras.name, designId: original.designId, materialId: original.materialId, estSeconds: extras.estSeconds, hasThumbnail: hasThumb, settings: extras.settings });
  const ins = await sb.from("jobs").insert(row);
  if (ins.error) {
    await cleanup();
    throw new Error(friendlyQueueError(ins.error.message, "The edited job couldn't be queued."));
  }
  const rep = await sb.rpc("replace_queued_job", { old_job: original.id, new_job: id });
  if (rep.error) {
    // Don't leave two copies: remove the new one and report.
    await sb.from("jobs").delete().eq("id", id);
    await cleanup();
    throw new Error(friendlyReplaceError(rep.error.message));
  }
  return id;
}
