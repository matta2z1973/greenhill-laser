/**
 * Pure rules for editing a waiting job at the laser (/edit). No Supabase here, so it is unit-tested.
 * Safety: editing only ever swaps a *waiting* job for a new waiting copy; nothing starts a cut.
 */
import type { Role } from "./auth";
import type { JobStatus } from "./queueModel";

/** The kiosk page the agent serves on the laser PC. One place to change the port. */
export const KIOSK_BASE = "http://127.0.0.1:8765";

/** Where to go after "Update job" from the kiosk: it loads the new copy straight away. */
export const kioskReturnUrl = (jobId: string, base: string = KIOSK_BASE) => `${base.replace(/\/+$/, "")}/?load=${encodeURIComponent(jobId)}`;
export const kioskHomeUrl = (base: string = KIOSK_BASE) => `${base.replace(/\/+$/, "")}/`;

export const afterUpdateUrl = (newJobId: string, fromKiosk: boolean) => (fromKiosk ? kioskReturnUrl(newJobId) : "/queue");

export const isWaiting = (status: JobStatus) => status === "queued" || status === "loaded";

export interface Viewer {
  id: string;
  role: Role;
}

/**
 * Which RPC swaps the job: the owner uses `replace_queued_job` (their own new row), the laser PC
 * (machine) and teachers use `staff_replace_job` (keeps the original owner). Others can't.
 */
export function replaceVia(viewer: Viewer, ownerId: string): "owner" | "staff" | null {
  if (viewer.id === ownerId) return "owner";
  if (viewer.role === "machine" || viewer.role === "teacher") return "staff";
  return null;
}

/** Show "Edit" on a queue row: the job is still waiting and the viewer may replace it. */
export function canEditJob(job: { status: JobStatus; ownerId: string }, viewer: Viewer | null): boolean {
  return !!viewer && isWaiting(job.status) && replaceVia(viewer, job.ownerId) !== null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `?job=<uuid>&from=kiosk` → what to open, ignoring anything malformed. */
export function parseEditParams(search: string): { jobId: string | null; fromKiosk: boolean } {
  const p = new URLSearchParams(search);
  const id = p.get("job")?.trim() ?? "";
  return { jobId: UUID.test(id) ? id.toLowerCase() : null, fromKiosk: p.get("from") === "kiosk" };
}

/** "Sam's" / "your" for the banner. */
export function ownerPossessive(owner: { name: string | null; email: string | null }, isMine: boolean): string {
  if (isMine) return "your";
  const who = owner.name?.trim() || owner.email || "a student";
  return `${who}'s`;
}

/** Turn the RPCs' errors into something a person at the laser can act on. */
export function friendlyReplaceError(message: string): string {
  if (/no longer waiting/i.test(message)) return "This job is no longer waiting (it may have started or been canceled), so it can't be changed. Your edits weren't sent.";
  if (/only the laser or a teacher/i.test(message)) return "Only the laser PC or a teacher can change someone else's job.";
  if (/own folder/i.test(message)) return "The edited job couldn't be stored in the right place. Please try again.";
  if (/fetch|network/i.test(message)) return "We couldn't reach the server. Check the connection and try again.";
  return `The job couldn't be updated (${message}).`;
}
