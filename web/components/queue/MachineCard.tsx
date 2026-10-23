"use client";

import { machineHeadline, type MachineView } from "@/lib/queueModel";
import { Icon } from "../ui/Icon";

const TONES = {
  gray: "bg-stone-100 text-stone-700 ring-stone-200",
  green: "bg-teal-50 text-teal-900 ring-teal-200",
  blue: "bg-blue-50 text-blue-900 ring-blue-200",
  amber: "bg-amber-50 text-amber-900 ring-amber-200",
  red: "bg-red-50 text-red-900 ring-red-200",
};
const DOT = { gray: "bg-stone-400", green: "bg-teal-600", blue: "bg-blue-600 animate-pulse", amber: "bg-amber-500", red: "bg-red-600" };

export function MachineCard({ machine }: { machine: MachineView | null }) {
  if (!machine) return <section className="h-28 animate-pulse rounded-2xl bg-white ring-1 ring-stone-200" aria-label="Loading laser status" />;
  const h = machineHeadline(machine);
  return (
    <section className={`rounded-2xl p-5 ring-1 ${TONES[h.tone]}`} aria-live="polite">
      <div className="flex items-center gap-3">
        <span className={`h-3 w-3 rounded-full ${DOT[h.tone]}`} />
        <h2 className="text-lg font-semibold">
          {machine.name}: {h.title}
        </h2>
      </div>
      <p className="mt-1 text-sm">{h.detail}</p>

      {machine.online && (
        <ul className="mt-3 flex flex-wrap gap-2 text-xs">
          <Flag ok={!machine.doorOpen} good="Lid closed" bad="Lid open" />
          <Flag ok={!machine.chillerOff} good="Chiller on" bad="Chiller off" />
          {machine.loadedJobName && <li className="rounded-full bg-white/70 px-2 py-1">Loaded: {machine.loadedJobName}</li>}
        </ul>
      )}
      {machine.message && machine.state !== "error" && (
        <p className={`mt-3 text-sm ${machine.messageIsError ? "font-medium text-red-800" : ""}`}>{machine.message}</p>
      )}
      {machine.stopMessages.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm text-red-800">
          {machine.stopMessages.map((m) => (
            <li key={m} className="flex gap-2">
              <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
              {m}
            </li>
          ))}
        </ul>
      )}
      {!machine.online && machine.lastSeen && <p className="mt-2 text-xs opacity-70">Last heard from {new Date(machine.lastSeen).toLocaleString()}.</p>}
    </section>
  );
}

function Flag({ ok, good, bad }: { ok: boolean; good: string; bad: string }) {
  return <li className={`rounded-full px-2 py-1 font-medium ${ok ? "bg-white/70" : "bg-red-600 text-white"}`}>{ok ? good : bad}</li>;
}
