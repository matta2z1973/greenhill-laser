"use client";

import { useState } from "react";
import { formatDuration } from "@/lib/job";
import { deleteJob, jobAction } from "@/lib/queue";
import { availableAction, canDelete, STATUS_LABEL, type JobStatus, type QueueJob } from "@/lib/queueModel";
import Link from "next/link";
import type { Role } from "@/lib/auth";
import { canEditJob } from "@/lib/jobEditModel";
import { Button } from "../ui/Button";
import { SwipeToDelete } from "./SwipeToDelete";
import { ThumbPreview } from "./ThumbPreview";

const PILL: Record<JobStatus, string> = {
  queued: "bg-stone-100 text-stone-700",
  loaded: "bg-teal-100 text-teal-800",
  running: "bg-blue-100 text-blue-800",
  paused: "bg-amber-100 text-amber-800",
  done: "bg-teal-50 text-teal-700",
  failed: "bg-red-100 text-red-800",
  canceled: "bg-stone-100 text-stone-500",
};

interface Props {
  job: QueueJob;
  position?: number;
  viewer: { id: string; isTeacher: boolean; role?: Role } | null;
  thumbUrl: string | null;
  /** Archive tiles show when the job finished instead of when it was queued. */
  archived?: boolean;
  onChanged(): void;
}

/** One job tile: thumbnail, details, Cancel/Stop, and swipe left to delete. */
export function JobRow({ job, position, viewer, thumbUrl, archived, onChanged }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const action = viewer ? availableAction(job, viewer) : null;
  const mineToo = viewer?.id === job.ownerId;
  const owner = mineToo ? "You" : job.ownerName || job.ownerEmail || "Another student";
  const showProgress = job.status === "running" || job.status === "paused";
  // The laser PC, teachers (and the owner) can open a waiting job in the editor.
  const editable = !archived && viewer?.role ? canEditJob(job, { id: viewer.id, role: viewer.role }) : false;

  const act = async () => {
    if (!viewer || !action) return;
    const question =
      action === "cancel" ? `Remove “${job.name}” from the queue?` : `Stop “${job.name}”? The laser will stop and the job can't be resumed.`;
    if (!confirm(question)) return;
    setBusy(true);
    setError(null);
    try {
      await jobAction(job, action, viewer);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteJob(job);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const when = archived && job.finishedAt ? job.finishedAt : job.queuedAt;
  return (
    <li>
      <SwipeToDelete enabled={canDelete(job, viewer)} onDelete={() => void remove()} label={job.name}>
    <div className={`rounded-xl bg-white p-3 ring-1 ${mineToo ? "ring-teal-300" : "ring-stone-200"}`} tabIndex={canDelete(job, viewer) ? 0 : undefined}>
      <div className="flex flex-wrap items-center gap-3">
        {position !== undefined && <span className="grid h-7 w-7 place-items-center rounded-full bg-stone-100 text-xs font-bold text-stone-600">{position}</span>}
        <ThumbPreview url={thumbUrl} name={job.name} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {job.name}
            {job.note && <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900 ring-1 ring-amber-200">{job.note}</span>}
          </p>
          <p className="truncate text-xs text-stone-500">
            {owner}
            {job.materialName && ` · ${job.materialName}`}
            {job.estSeconds != null && ` · about ${formatDuration(job.estSeconds)}`}
            {` · ${archived ? "finished " : ""}${new Date(when).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}`}
          </p>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${PILL[job.status]}`}>
          {job.stopRequested && showProgress ? "Stopping…" : STATUS_LABEL[job.status]}
        </span>
        {editable && (
          <Link
            href={`/edit?job=${job.id}`}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800 shadow-sm hover:bg-stone-50"
            title="Open this job in the editor and change it before it's cut"
          >
            Edit
          </Link>
        )}
        {action && (
          <Button size="sm" variant="danger" disabled={busy} onClick={() => void act()}>
            {busy ? "…" : action === "cancel" ? "Cancel" : "Stop"}
          </Button>
        )}
      </div>
      {showProgress && (
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-stone-100" role="progressbar" aria-valuenow={Math.round(job.progress)} aria-valuemin={0} aria-valuemax={100} aria-label="Progress">
          <div className={`h-full rounded-full ${job.status === "paused" ? "bg-amber-500" : "bg-blue-600"}`} style={{ width: `${job.progress}%` }} />
        </div>
      )}
      {job.status === "failed" && job.error && <p className="mt-2 rounded-lg bg-red-50 p-2 text-sm text-red-800">Why it failed: {job.error}</p>}
      {/* A stopped job goes back in the queue with a note about its last run. */}
      {(job.status === "queued" || job.status === "loaded") && job.error && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Last run: {job.error}</p>}
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </div>
      </SwipeToDelete>
    </li>
  );
}
