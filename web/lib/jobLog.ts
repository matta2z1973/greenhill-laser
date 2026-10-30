/** Job log access (teacher area). RLS: teachers read every row, others only their own; nobody writes. */
import { logFromRow, logWindow, type JobLogEntry, type JobLogRow } from "./jobLogModel";
import { friendlyQueueError } from "./queueModel";
import { getSupabase } from "./supabase/client";

export const JOB_LOG_LIMIT = 5000;

/** Runs that ended between `from` and `to` (local dates, inclusive), newest first. */
export async function listJobLog(from: string | null, to: string | null): Promise<{ entries: JobLogEntry[]; truncated: boolean }> {
  const { since, until } = logWindow(from, to);
  let q = getSupabase()
    .from("job_log")
    .select("id, job_id, owner_id, owner_email, owner_name, job_name, material_name, settings, status, error, note, started_at, finished_at, approved_by_name");
  if (since) q = q.gte("finished_at", since.toISOString());
  if (until) q = q.lt("finished_at", until.toISOString());
  const { data, error } = await q.order("finished_at", { ascending: false }).limit(JOB_LOG_LIMIT);
  if (error) throw new Error(friendlyQueueError(error.message, "The job log couldn't be loaded."));
  const rows = (data ?? []) as unknown as JobLogRow[];
  return { entries: rows.map(logFromRow), truncated: rows.length >= JOB_LOG_LIMIT };
}
