"use client";

import { useJobEdit } from "@/lib/editor/jobEditStore";
import { kioskHomeUrl, ownerPossessive } from "@/lib/jobEditModel";
import { useSession } from "@/lib/sessionStore";
import { Icon } from "../ui/Icon";

/** Above the editor on /edit: whose job this is, what Update job does, and the way back. */
export function JobEditBanner() {
  const ctx = useJobEdit((s) => s.ctx);
  const profile = useSession((s) => s.profile);
  if (!ctx) return null;
  const { job } = ctx;
  const mine = profile?.id === job.ownerId;
  const whose = ownerPossessive({ name: job.ownerName, email: job.ownerEmail }, mine);
  const atLaser = ctx.fromKiosk || profile?.role === "machine";
  if (ctx.embedded) {
    // the kiosk's Edit tab: one line, the screen is small
    return (
      <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-sm text-amber-950" role="status">
        <Icon name="info" className="h-4 w-4 shrink-0" />
        <p className="min-w-0 flex-1 truncate">
          <b>
            Editing {whose} job “{job.name}”.
          </b>{" "}
          <b>Save changes</b> queues this version in the same place and loads it on the laser. Their saved design won&apos;t change.
        </p>
        {ctx.notice && <span className="shrink-0 text-amber-900/80">{ctx.notice}</span>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-950" role="status">
      <Icon name="info" className="h-4 w-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <b>
          Editing {whose} job{atLaser ? " at the laser" : ""}: “{job.name}”.
        </b>{" "}
        {mine ? "Your" : "Their"} saved design won&apos;t change.{" "}
        {ctx.embedded ? (
          <>
            <b>Save changes</b> puts this version in the queue (same place in line) and loads it on the laser.
          </>
        ) : (
          <>
            <b>Update job</b> sends this version and keeps its place in line.
          </>
        )}
        {ctx.notice && <span className="block text-amber-900/80">{ctx.notice}</span>}
        {ctx.source === "job-file" && !ctx.notice && <span className="block text-amber-900/80">No saved design was linked, so this was rebuilt from the queued job.</span>}
      </p>
      {ctx.fromKiosk && !ctx.embedded && (
        <a href={kioskHomeUrl()} className="rounded-lg bg-white px-3 py-1 font-semibold text-amber-950 ring-1 ring-amber-300 hover:bg-amber-100">
          ← Back to the laser
        </a>
      )}
    </div>
  );
}
