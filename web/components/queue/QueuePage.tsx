"use client";

import { useEffect, useState } from "react";
import { ARCHIVE_PRESETS, sortQueue, type ArchiveRange, type QueueJob } from "@/lib/queueModel";
import { isTeacher, useSession } from "@/lib/sessionStore";
import { AppHeader } from "../app/AppHeader";
import { Icon } from "../ui/Icon";
import { JobRow } from "./JobRow";
import { MachineCard } from "./MachineCard";
import { useQueueData } from "./useQueueData";

export function QueuePage() {
  const [range, setRange] = useState<ArchiveRange>({ days: 1 });
  const [onlyMine, setOnlyMine] = useState(false);
  const { machine, queue, archive, thumbs, live, error, refresh } = useQueueData(range);
  const profile = useSession((s) => s.profile);
  const load = useSession((s) => s.load);
  useEffect(() => {
    void load();
  }, [load]);
  const viewer = profile ? { id: profile.id, isTeacher: isTeacher(profile), role: profile.role } : null;
  const active = queue ? sortQueue(queue) : null;
  const finished = archive && onlyMine && viewer ? archive.filter((j) => j.ownerId === viewer.id) : archive;
  const thumb = (j: QueueJob) => (j.thumbnailPath ? (thumbs[j.thumbnailPath] ?? null) : null);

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
                <JobRow key={j.id} job={j} position={i + 1} viewer={viewer} thumbUrl={thumb(j)} onChanged={() => void refresh()} />
              ))}
            </ol>
          )}
        </section>

        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Archive</h2>
            <div className="flex flex-wrap items-center gap-1.5 text-sm" role="group" aria-label="Show finished jobs from">
              {ARCHIVE_PRESETS.map((p) => {
                const on = "days" in range && range.days === p.days;
                return (
                  <button
                    key={p.days}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setRange({ days: p.days })}
                    className={`rounded-full px-3 py-1 font-medium ring-1 ${on ? "bg-teal-700 text-white ring-teal-700" : "bg-white text-stone-700 ring-stone-200 hover:bg-stone-50"}`}
                  >
                    {p.label}
                  </button>
                );
              })}
              <input
                type="date"
                aria-label="Pick a date"
                value={"date" in range ? range.date : ""}
                onChange={(e) => e.target.value && setRange({ date: e.target.value })}
                className={`rounded-full px-3 py-1 ring-1 ${"date" in range ? "bg-teal-700 text-white ring-teal-700" : "bg-white ring-stone-200"}`}
              />
              <label className="ml-1 flex items-center gap-1.5 text-stone-600">
                <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} className="accent-teal-700" />
                Only mine
              </label>
            </div>
          </div>
          {!finished ? (
            <p className="text-sm text-stone-500">Loading…</p>
          ) : finished.length === 0 ? (
            <p className="rounded-xl bg-white p-4 text-sm text-stone-500 ring-1 ring-stone-200">No finished jobs in this period.</p>
          ) : (
            <ul className="space-y-2">
              {finished.map((j) => (
                <JobRow key={j.id} job={j} archived viewer={viewer} thumbUrl={thumb(j)} onChanged={() => void refresh()} />
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-stone-500">Swipe one of your jobs left to delete it.</p>
        </section>
      </main>
    </div>
  );
}
