"use client";

import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { formatDuration } from "@/lib/job";
import { deleteJob, jobAction, rejectJob, setJobApproval } from "@/lib/queue";
import { availableAction, canDelete, STATUS_LABEL, type JobStatus, type QueueJob } from "@/lib/queueModel";
import Link from "next/link";
import type { Role } from "@/lib/auth";
import { canEditJob } from "@/lib/jobEditModel";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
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
  /** The laser requires approval and this job hasn't got it yet. */
  needsApproval?: boolean;
  /** Approved, on a laser that requires approval (teachers may take it back). */
  approved?: boolean;
  /** Teachers: drag handle and move buttons for a waiting job. */
  reorder?: ReorderControls;
  /** Teachers' select mode: a checkbox for deleting several jobs at once. */
  select?: { checked: boolean; disabled: boolean; onToggle(): void };
  onChanged(): void;
}

export interface ReorderControls {
  index: number;
  count: number;
  dragging: boolean;
  /** Vertical shift while a drag is in progress (px). */
  offset: number;
  animate: boolean;
  onGripDown(e: ReactPointerEvent<HTMLElement>): void;
  onGripMove(e: ReactPointerEvent<HTMLElement>): void;
  onGripUp(): void;
  onGripCancel(): void;
  onMove(delta: -1 | 1): void;
}

/** One job tile: thumbnail, details, Cancel/Stop, and swipe left to delete. */
export function JobRow({ job, position, viewer, thumbUrl, archived, needsApproval, approved, reorder, select, onChanged }: Props) {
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

  /** Approve, take back, or reject (teachers). Approval never starts anything: Start is at the laser. */
  const review = async (what: "approve" | "unapprove" | "reject") => {
    if (what === "reject" && !confirm(`Reject “${job.name}”? It will be removed from the queue with the note “Not approved”.`)) return;
    setBusy(true);
    setError(null);
    try {
      if (what === "reject") await rejectJob(job.id);
      else await setJobApproval(job.id, what === "approve");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const teacher = !!viewer?.isTeacher && !archived;

  const when = archived && job.finishedAt ? job.finishedAt : job.queuedAt;
  return (
    <li
      data-movable={reorder ? job.id : undefined}
      style={
        reorder
          ? { transform: `translateY(${reorder.offset}px)`, transition: reorder.animate ? "transform 150ms ease" : "none", zIndex: reorder.dragging ? 10 : undefined, position: "relative" }
          : undefined
      }
      className={reorder?.dragging ? "rounded-xl shadow-xl" : undefined}
    >
      <SwipeToDelete enabled={canDelete(job, viewer) && !select} onDelete={() => void remove()} label={job.name}>
    <div
      className={`rounded-xl p-3 ring-1 ${select?.checked ? "bg-teal-50 ring-2 ring-teal-600" : `bg-white ${mineToo ? "ring-teal-300" : "ring-stone-200"}`}`}
      tabIndex={canDelete(job, viewer) && !select ? 0 : undefined}
    >
      <div className="flex flex-wrap items-center gap-3">
        {select && (
          <input
            type="checkbox"
            checked={select.checked}
            disabled={select.disabled}
            onChange={select.onToggle}
            aria-label={`Select “${job.name}”`}
            title={select.disabled ? "Can't delete a job while it's cutting" : undefined}
            className="h-5 w-5 shrink-0 accent-teal-700 disabled:opacity-40"
          />
        )}
        {reorder && (
          <button
            type="button"
            title="Drag to move in the queue (or use the arrow keys)"
            aria-label={`Move “${job.name}”, place ${reorder.count - reorder.index} of ${reorder.count} waiting. Drag, or press the up or down arrow key.`}
            onPointerDown={reorder.onGripDown}
            onPointerMove={reorder.onGripMove}
            onPointerUp={reorder.onGripUp}
            onPointerCancel={reorder.onGripCancel}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                reorder.onMove(e.key === "ArrowUp" ? -1 : 1);
              }
            }}
            className={`-m-1 touch-none select-none rounded-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${reorder.dragging ? "cursor-grabbing" : "cursor-grab hover:bg-stone-100"}`}
          >
            <Icon name="grip" className="h-5 w-5 text-stone-400" />
          </button>
        )}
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
        {needsApproval && (
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900" title="A teacher has to approve this job before it can be started at the laser.">
            Waiting for teacher approval
          </span>
        )}
        {approved && !archived && (
          <span className="rounded-full bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-800 ring-1 ring-teal-200">Approved</span>
        )}
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${PILL[job.status]}`}>
          {job.stopRequested && showProgress ? "Stopping…" : STATUS_LABEL[job.status]}
        </span>
        {teacher && needsApproval && (
          <>
            <Button size="sm" variant="primary" icon="check" disabled={busy} onClick={() => void review("approve")} title="Allow this job to be started at the laser">
              Approve
            </Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void review("reject")}>
              Reject
            </Button>
          </>
        )}
        {teacher && approved && (job.status === "queued" || job.status === "loaded") && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void review("unapprove")} title="It will need approval again before it can be cut">
            Take back approval
          </Button>
        )}
        {reorder && (
          <span className="flex gap-0.5">
            <Button size="sm" variant="ghost" icon="chevronDown" className="rotate-180" label={`Move “${job.name}” up`} disabled={reorder.index === 0} onClick={() => reorder.onMove(-1)} />
            <Button size="sm" variant="ghost" icon="chevronDown" label={`Move “${job.name}” down`} disabled={reorder.index === reorder.count - 1} onClick={() => reorder.onMove(1)} />
          </span>
        )}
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
