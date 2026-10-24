"use client";

import { canReplace, STATUS_LABEL } from "@/lib/queueModel";
import type { DuplicateJob } from "@/lib/queue";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import type { DuplicateChoice } from "./actions";

/** Asked when a student queues a design whose name is already in their part of the queue. */
export function DuplicateJobDialog({ dup, onAnswer }: { dup: DuplicateJob | null; onAnswer(choice: DuplicateChoice): void }) {
  const job = dup?.job;
  const replaceable = !!job && canReplace(job);
  return (
    <Dialog
      open={!!dup}
      title="This job is already in the queue"
      onClose={() => onAnswer(null)}
      footer={
        <>
          <Button variant="ghost" onClick={() => onAnswer(null)}>
            Cancel
          </Button>
          <Button onClick={() => onAnswer("version")}>Queue as “{dup?.versionName}”</Button>
          {replaceable && (
            <Button variant="primary" onClick={() => onAnswer("replace")}>
              Replace it
            </Button>
          )}
        </>
      }
    >
      {job && (
        <div className="space-y-3 text-sm">
          <p>
            You already sent <b>“{job.name}”</b> ({STATUS_LABEL[job.status].toLowerCase()}, sent {new Date(job.queuedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}).
          </p>
          {replaceable ? (
            <ul className="list-disc space-y-1 pl-5 text-stone-700">
              <li>
                <b>Replace it</b>: this version takes the earlier one’s place in line, and the earlier one is removed.
              </li>
              <li>
                <b>Queue as “{dup.versionName}”</b>: keep both, so both get cut.
              </li>
            </ul>
          ) : (
            <p className="text-stone-700">It’s already on the laser, so it can’t be replaced. You can queue this one as “{dup.versionName}”.</p>
          )}
        </div>
      )}
    </Dialog>
  );
}
