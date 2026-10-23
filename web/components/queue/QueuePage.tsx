"use client";

import { useEffect } from "react";
import { sortQueue } from "@/lib/queueModel";
import { isTeacher, useSession } from "@/lib/sessionStore";
import { AppHeader } from "../app/AppHeader";
import { Icon } from "../ui/Icon";
import { JobRow } from "./JobRow";
import { MachineCard } from "./MachineCard";
import { useQueueData } from "./useQueueData";

export function QueuePage() {
  const { machine, queue, mine, live, error, refresh } = useQueueData();
  const profile = useSession((s) => s.profile);
  const load = useSession((s) => s.load);
  useEffect(() => {
    void load();
  }, [load]);
  const viewer = profile ? { id: profile.id, isTeacher: isTeacher(profile) } : null;
  const active = queue ? sortQueue(queue) : null;

  return (
    <div className="flex h-dvh flex-col bg-stone-100 text-stone-900">
      <AppHeader title="Laser queue" />
      <main className="mx-auto w-full max-w-3xl flex-1 space-y-6 overflow-y-auto p-4 sm:p-6">
        <p className="flex gap-2 rounded-xl bg-white p-3 text-sm ring-1 ring-stone-200">
          <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
          Jobs only start at the laser. When it&apos;s your turn, check your material is in place, close the lid, and press <b>Start</b> on the machine.
        </p>

        <MachineCard machine={machine} />

        {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}

        <section>
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-base font-semibold">Queue</h2>
            <span className="text-xs text-stone-500">{live ? "● Live" : "Updating every few seconds"}</span>
          </div>
          {!active ? (
            <p className="text-sm text-stone-500">Loading…</p>
          ) : active.length === 0 ? (
            <p className="rounded-xl bg-white p-4 text-sm text-stone-500 ring-1 ring-stone-200">Nothing waiting. Queue a design from the editor.</p>
          ) : (
            <ol className="space-y-2">
              {active.map((j, i) => (
                <JobRow key={j.id} job={j} position={i + 1} viewer={viewer} onChanged={() => void refresh()} />
              ))}
            </ol>
          )}
        </section>

        <section>
          <h2 className="mb-2 text-base font-semibold">My recent jobs</h2>
          {!mine ? (
            <p className="text-sm text-stone-500">Loading…</p>
          ) : mine.length === 0 ? (
            <p className="text-sm text-stone-500">You haven&apos;t queued anything yet.</p>
          ) : (
            <ul className="space-y-2">
              {mine.map((j) => (
                <JobRow key={j.id} job={j} viewer={viewer} onChanged={() => void refresh()} />
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
