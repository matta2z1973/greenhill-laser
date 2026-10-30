"use client";

import { useEffect, useMemo, useState } from "react";
import { formatDuration } from "@/lib/job";
import { JOB_LOG_LIMIT, listJobLog } from "@/lib/jobLog";
import { filterByPerson, isoDay, LOG_RESULT_LABEL, people, toCsv, type JobLogEntry, type LogResult } from "@/lib/jobLogModel";
import { Button } from "../ui/Button";

const RESULT_PILL: Record<LogResult, string> = {
  done: "bg-teal-50 text-teal-700",
  failed: "bg-red-100 text-red-800",
  canceled: "bg-stone-100 text-stone-500",
  stopped: "bg-amber-100 text-amber-800",
};

const short = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" });

/** Every run on the laser: when, who, what, settings, result. Kept even after jobs are deleted. */
export function JobLogAdmin() {
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 30 * 86_400_000)));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [person, setPerson] = useState<string>("");
  const [entries, setEntries] = useState<JobLogEntry[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    listJobLog(from || null, to || null).then(
      (r) => {
        if (!live) return;
        setEntries(r.entries);
        setTruncated(r.truncated);
        setError(null);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [from, to]);

  const who = useMemo(() => people(entries ?? []), [entries]);
  const shown = useMemo(() => filterByPerson(entries ?? [], person || null), [entries, person]);
  const totalSeconds = shown.reduce((s, e) => s + e.seconds, 0);

  const download = () => {
    const blob = new Blob([toCsv(shown)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `laser-job-log_${from || "start"}_to_${to || "today"}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className="space-y-3">
      <p className="text-sm text-stone-600">
        Every run on the laser: who cut what, when, with which settings. Rows are written by the system when a cut finishes, fails or is stopped, and stay here
        even after the job is deleted from the queue.
      </p>
      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-3 text-sm ring-1 ring-stone-200">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-stone-500">From</span>
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="rounded-lg border border-stone-300 px-2 py-1" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-stone-500">To</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="rounded-lg border border-stone-300 px-2 py-1" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-stone-500">Person</span>
          <select value={person} onChange={(e) => setPerson(e.target.value)} className="w-64 rounded-lg border border-stone-300 bg-white px-2 py-1">
            <option value="">Everyone</option>
            {who.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <div className="ml-auto flex items-center gap-3">
          {entries && (
            <span className="text-xs text-stone-500">
              {shown.length} run{shown.length === 1 ? "" : "s"} · {formatDuration(totalSeconds)} of laser time
            </span>
          )}
          <Button icon="download" onClick={download} disabled={!shown.length}>
            Download CSV
          </Button>
        </div>
      </div>
      {error && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{error}</p>}
      {truncated && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Showing the newest {JOB_LOG_LIMIT} runs. Pick a shorter date range to see older ones.</p>}
      {!entries ? (
        !error && <p className="text-sm text-stone-500">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="rounded-xl bg-white p-4 text-sm text-stone-500 ring-1 ring-stone-200">No runs in this period.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl bg-white ring-1 ring-stone-200">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="px-3 py-2">When</th>
                <th className="px-3 py-2">Who</th>
                <th className="px-3 py-2">Job</th>
                <th className="hidden px-3 py-2 md:table-cell">Settings</th>
                <th className="px-3 py-2">Result</th>
                <th className="px-3 py-2 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 align-top">
              {shown.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-stone-600">{short(e.startedAt)}</td>
                  <td className="px-3 py-2">
                    <p className="font-medium">{e.person}</p>
                    {e.ownerEmail && e.person !== e.ownerEmail && <p className="text-xs text-stone-500">{e.ownerEmail}</p>}
                  </td>
                  <td className="px-3 py-2">
                    <p className="font-medium">{e.jobName}</p>
                    {e.materialName && <p className="text-xs text-stone-500">{e.materialName}</p>}
                    {e.approvedBy && <p className="text-xs text-stone-500">Approved by {e.approvedBy}</p>}
                    {/* small screens: settings under the job name */}
                    {e.settings && <p className="mt-1 text-xs text-stone-500 md:hidden">{e.settings}</p>}
                  </td>
                  <td className="hidden max-w-xs px-3 py-2 text-xs text-stone-600 md:table-cell">{e.settings || <span className="text-stone-400">not recorded</span>}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${RESULT_PILL[e.result] ?? ""}`}>{LOG_RESULT_LABEL[e.result] ?? e.result}</span>
                    {e.detail && <p className="mt-1 max-w-[16rem] text-xs text-stone-500">{e.detail}</p>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right text-xs text-stone-600">{formatDuration(e.seconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
