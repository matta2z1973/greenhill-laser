/**
 * Job log (teacher area): who cut what, when, with which settings. Pure helpers (row mapping,
 * date window, person filter, CSV) so they are unit-tested without Supabase. The rows are
 * written only by a database trigger when a run on the laser ends.
 */
import { formatDuration } from "./job/estimate";
import { settingsSummary } from "./jobSettings";

export type LogResult = "done" | "failed" | "canceled" | "stopped";

export const LOG_RESULT_LABEL: Record<LogResult, string> = {
  done: "Done",
  failed: "Failed",
  canceled: "Canceled",
  stopped: "Stopped",
};

export interface JobLogRow {
  id: number;
  job_id: string;
  owner_id: string | null;
  owner_email: string | null;
  owner_name: string | null;
  job_name: string;
  material_name: string | null;
  settings: unknown;
  status: LogResult;
  error: string | null;
  note: string | null;
  started_at: string;
  finished_at: string;
  approved_by_name: string | null;
}

export interface JobLogEntry {
  id: number;
  jobId: string;
  /** Null once the person's account is deleted (the name/email snapshot stays). */
  ownerId: string | null;
  person: string;
  ownerEmail: string | null;
  jobName: string;
  materialName: string | null;
  settings: string;
  result: LogResult;
  /** Why it failed or was stopped, or a note such as "Edited at the laser". */
  detail: string | null;
  startedAt: string;
  finishedAt: string;
  seconds: number;
  approvedBy: string | null;
}

export function logFromRow(r: JobLogRow): JobLogEntry {
  const seconds = Math.max(0, Math.round((Date.parse(r.finished_at) - Date.parse(r.started_at)) / 1000));
  return {
    id: r.id,
    jobId: r.job_id,
    ownerId: r.owner_id,
    person: r.owner_name?.trim() || r.owner_email || "Unknown",
    ownerEmail: r.owner_email,
    jobName: r.job_name,
    materialName: r.material_name,
    settings: settingsSummary(r.settings),
    result: r.status,
    detail: [r.error, r.note].filter((s): s is string => !!s?.trim()).join(" · ") || null,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    seconds: Number.isFinite(seconds) ? seconds : 0,
    approvedBy: r.approved_by_name,
  };
}

/** [since, until) for "from" and "to" dates (YYYY-MM-DD, local days, both inclusive). */
export function logWindow(from: string | null, to: string | null): { since: Date | null; until: Date | null } {
  const day = (s: string, plus = 0) => {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(y, m - 1, d + plus);
  };
  const ok = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  return { since: ok(from) ? day(from) : null, until: ok(to) ? day(to, 1) : null };
}

/** YYYY-MM-DD for a local date (for date inputs). */
export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Everyone who appears in the entries, by name, for the person filter. */
export function people(entries: JobLogEntry[]): { key: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const e of entries) {
    const key = personKey(e);
    if (!seen.has(key)) seen.set(key, e.ownerEmail && e.person !== e.ownerEmail ? `${e.person} (${e.ownerEmail})` : e.person);
  }
  return [...seen].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Account id while it exists, else the email snapshot. */
export const personKey = (e: Pick<JobLogEntry, "ownerId" | "ownerEmail" | "person">) => e.ownerId ?? `email:${e.ownerEmail ?? e.person}`;

export const filterByPerson = (entries: JobLogEntry[], key: string | null) => (key ? entries.filter((e) => personKey(e) === key) : entries);

/** One CSV cell: quoted when needed; a leading = + - @ can't turn into a spreadsheet formula. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_HEADER = ["Started", "Finished", "Person", "Email", "Job", "Material", "Settings", "Result", "Details", "Duration", "Seconds", "Approved by"];

export function toCsv(entries: JobLogEntry[]): string {
  const lines = [CSV_HEADER.map(csvCell).join(",")];
  for (const e of entries) {
    lines.push(
      [
        e.startedAt,
        e.finishedAt,
        e.person,
        e.ownerEmail,
        e.jobName,
        e.materialName,
        e.settings,
        LOG_RESULT_LABEL[e.result] ?? e.result,
        e.detail,
        formatDuration(e.seconds),
        e.seconds,
        e.approvedBy,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
