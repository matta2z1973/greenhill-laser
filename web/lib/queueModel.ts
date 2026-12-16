/**
 * Pure queue/machine logic (no Supabase): row mapping, which buttons a viewer gets, and how
 * to read the agent's heartbeat. Kept separate so it is unit-tested without the network.
 *
 * Safety: there is deliberately no "start" action anywhere here — jobs start only at the
 * machine (USB button or kiosk Start).
 */

export type JobStatus = "queued" | "loaded" | "running" | "paused" | "done" | "failed" | "canceled";
export const ACTIVE_STATUSES: JobStatus[] = ["queued", "loaded", "running", "paused"];
export const ARCHIVE_STATUSES: JobStatus[] = ["done", "failed", "canceled"];

export const STATUS_LABEL: Record<JobStatus, string> = {
  queued: "Waiting",
  loaded: "Loaded on laser",
  running: "Cutting",
  paused: "Paused",
  done: "Done",
  failed: "Failed",
  canceled: "Canceled",
};

export interface QueueJob {
  id: string;
  name: string;
  ownerId: string;
  /** Null when RLS hides other people's profiles (students only see their own). */
  ownerName: string | null;
  ownerEmail: string | null;
  materialName: string | null;
  estSeconds: number | null;
  status: JobStatus;
  progress: number;
  stopRequested: boolean;
  error: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Path in the `job-thumbs` bucket; null for jobs queued before thumbnails existed. */
  thumbnailPath: string | null;
  /** Place in line (the kiosk can move jobs); separate from when it was sent. */
  queuePosition: string;
  /** Short note, e.g. "Edited at the laser". */
  note: string | null;
  /** When a teacher OK'd it (teachers' and the laser's own jobs are approved on queueing). */
  approvedAt?: string | null;
}

/** A `jobs` row with embedded `owner:profiles(...)` and `material:materials(name)`. */
export interface JobRow {
  id: string;
  name: string;
  owner_id: string;
  est_seconds: number | null;
  status: JobStatus;
  progress: number | string;
  stop_requested: boolean;
  error: string | null;
  queued_at: string;
  started_at: string | null;
  finished_at: string | null;
  thumbnail_path?: string | null;
  queue_position?: string | null;
  note?: string | null;
  approved_at?: string | null;
  owner?: { full_name: string | null; email: string } | null;
  material?: { name: string } | null;
}

export function jobFromRow(r: JobRow): QueueJob {
  const progress = Number(r.progress);
  return {
    id: r.id,
    name: r.name,
    ownerId: r.owner_id,
    ownerName: r.owner?.full_name ?? null,
    ownerEmail: r.owner?.email ?? null,
    materialName: r.material?.name ?? null,
    estSeconds: r.est_seconds,
    status: r.status,
    progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : 0,
    stopRequested: r.stop_requested,
    error: r.error,
    queuedAt: r.queued_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    thumbnailPath: r.thumbnail_path ?? null,
    queuePosition: r.queue_position ?? r.queued_at,
    note: r.note?.trim() || null,
    approvedAt: r.approved_at ?? null,
  };
}

export const jobFilePath = (uid: string, jobId: string) => `${uid}/${jobId}.json`;
export const jobThumbPath = (uid: string, jobId: string) => `${uid}/${jobId}.png`;
/**
 * The editor scene the job was built from, stored next to its job file. Editing a queued job
 * opens this, so it shows exactly what was queued (step settings such as kerf included), even
 * when the design was changed after its last save or never saved.
 */
export const jobScenePath = (jobPath: string) => jobPath.replace(/\.json$/, "") + ".scene.json";

/** The row a student inserts. RLS only accepts their own row, status 'queued', progress 0. */
export function buildJobRow(input: {
  id: string;
  uid: string;
  name: string;
  designId: string | null;
  materialId: string | null;
  estSeconds: number | null;
  hasThumbnail?: boolean;
  /** Steps summary for the job log (lib/jobSettings.ts). */
  settings?: object | null;
}) {
  return {
    id: input.id,
    owner_id: input.uid,
    name: input.name.trim() || "Untitled design",
    job_path: jobFilePath(input.uid, input.id),
    design_id: input.designId,
    material_id: input.materialId,
    est_seconds: input.estSeconds == null ? null : Math.max(0, Math.round(input.estSeconds)),
    thumbnail_path: input.hasThumbnail ? jobThumbPath(input.uid, input.id) : null,
    status: "queued" as const,
    progress: 0,
    ...(input.settings ? { settings: input.settings } : {}),
  };
}

// ---- queueing the same design again --------------------------------------------------------

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const VERSION = /^(.*?)\s+v(\d+)$/i;

/** A waiting job can be swapped for a new copy; one on the laser already cutting can't. */
export const canReplace = (j: Pick<QueueJob, "status">) => j.status === "queued" || j.status === "loaded";

/** The viewer's own active job with this name (a replaceable one first), if any. */
export function findDuplicate(jobs: QueueJob[], uid: string, name: string): QueueJob | null {
  const mine = sortQueue(jobs).filter((j) => j.ownerId === uid && sameName(j.name, name));
  return mine.find(canReplace) ?? mine[0] ?? null;
}

/** "Keychain" → "Keychain v2", skipping version numbers the viewer's jobs already use. */
export function nextVersionName(name: string, existing: string[]): string {
  const base = (name.trim().match(VERSION)?.[1] ?? name.trim()) || "Untitled design";
  let top = 1;
  for (const e of existing) {
    const m = e.trim().match(VERSION);
    if (m && sameName(m[1], base)) top = Math.max(top, Number(m[2]));
  }
  return `${base} v${top + 1}`;
}

// ---- archive + delete ----------------------------------------------------------------------

export type ArchiveRange = { days: number } | { date: string };
export const ARCHIVE_PRESETS: { days: number; label: string }[] = [
  { days: 1, label: "Last day" },
  { days: 2, label: "2 days" },
  { days: 7, label: "Week" },
  { days: 31, label: "Month" },
];

/** [since, until) for the archive filter. A date means that whole local day. */
export function archiveWindow(range: ArchiveRange, now: Date = new Date()): { since: Date; until: Date | null } {
  if ("date" in range) {
    const [y, m, d] = range.date.split("-").map(Number);
    return { since: new Date(y, m - 1, d), until: new Date(y, m - 1, d + 1) };
  }
  return { since: new Date(now.getTime() - range.days * 86_400_000), until: null };
}

/** Owners delete their own jobs, teachers anyone's, but never one that is cutting. */
export function canDelete(job: Pick<QueueJob, "status" | "ownerId">, viewer: { id: string; isTeacher: boolean } | null): boolean {
  if (!viewer || job.status === "running" || job.status === "paused") return false;
  return job.ownerId === viewer.id || viewer.isTeacher;
}

export type JobAction = "cancel" | "stop";

/**
 * Cancel while waiting (queued/loaded), Stop while cutting (running/paused). Owners act on
 * their own jobs; teachers on anyone's. Never "start".
 */
export function availableAction(job: Pick<QueueJob, "status" | "ownerId" | "stopRequested">, viewer: { id: string; isTeacher: boolean }): JobAction | null {
  if (job.ownerId !== viewer.id && !viewer.isTeacher) return null;
  if (job.status === "queued" || job.status === "loaded") return "cancel";
  if ((job.status === "running" || job.status === "paused") && !job.stopRequested) return "stop";
  return null;
}

/** Active jobs in the order the laser takes them (place in line, which the kiosk can change). */
export const sortQueue = (jobs: QueueJob[]) =>
  jobs
    .filter((j) => ACTIVE_STATUSES.includes(j.status))
    .sort((a, b) => Date.parse(a.queuePosition) - Date.parse(b.queuePosition) || a.queuedAt.localeCompare(b.queuedAt));

// ---- teacher approval ------------------------------------------------------------------------

/**
 * Still waiting for a teacher's OK: the laser requires approval and nobody has given it. The
 * kiosk won't load or start such a job. Approval never starts anything by itself.
 */
export function needsApproval(job: Pick<QueueJob, "status" | "approvedAt">, machine: Pick<MachineView, "requireApproval"> | null): boolean {
  return !!machine?.requireApproval && (job.status === "queued" || job.status === "loaded") && !job.approvedAt;
}

/** Teachers approve or reject waiting jobs that need it. */
export function canReview(job: Pick<QueueJob, "status" | "approvedAt">, machine: Pick<MachineView, "requireApproval"> | null, viewer: { isTeacher: boolean } | null): boolean {
  return !!viewer?.isTeacher && needsApproval(job, machine);
}

// ---- reordering (teachers on the website; the kiosk has its own) -----------------------------

/** Only jobs still waiting in line can be moved; loaded/cutting ones are already at the laser. */
export const canMove = (job: Pick<QueueJob, "status">, viewer: { isTeacher: boolean } | null) => !!viewer?.isTeacher && job.status === "queued";

/**
 * Moving the waiting job at `from` to index `to` (both within `ids`, the waiting jobs in line
 * order): the job it should now come right before, or null for the end of the line. The server
 * (move_queued_job) puts it between its new neighbours. Null result: nothing to do.
 */
export function moveTarget(ids: string[], from: number, to: number): { jobId: string; beforeId: string | null } | null {
  if (from < 0 || from >= ids.length) return null;
  const clamped = Math.max(0, Math.min(to, ids.length - 1));
  if (clamped === from) return null;
  const rest = ids.filter((_, i) => i !== from);
  return { jobId: ids[from], beforeId: rest[clamped] ?? null };
}

/** The list with one item moved (for showing the new order before the server answers). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const clamped = Math.max(0, Math.min(to, next.length - 1));
  next.splice(clamped, 0, ...next.splice(from, 1));
  return next;
}

/**
 * The queue in line order, with the waiting jobs rearranged as `waitingOrder` says (ids, after
 * a drag the server hasn't confirmed yet). Jobs already at the laser keep their places.
 */
export function applyWaitingOrder(active: QueueJob[], waitingOrder: string[] | null): QueueJob[] {
  if (!waitingOrder) return active;
  const waiting = active.filter((j) => j.status === "queued");
  const byId = new Map(waiting.map((j) => [j.id, j]));
  const ordered = waitingOrder.map((id) => byId.get(id)).filter((j): j is QueueJob => !!j);
  if (ordered.length !== waiting.length) return active; // the queue changed meanwhile
  let k = 0;
  return active.map((j) => (j.status === "queued" ? ordered[k++] : j));
}

// ---- machine heartbeat ----------------------------------------------------------------------

export const OFFLINE_AFTER_MS = 30_000;

export type MachineState = "offline" | "idle" | "running" | "paused" | "error";

export interface MachineRow {
  id: string;
  name: string;
  status: Record<string, unknown> | null;
  current_job_id: string | null;
  last_seen: string | null;
  require_approval?: boolean | null;
}

export interface MachineView {
  name: string;
  state: MachineState;
  online: boolean;
  ready: boolean;
  doorOpen: boolean;
  chillerOff: boolean;
  stopMessages: string[];
  message: string | null;
  messageIsError: boolean;
  loadedJobName: string | null;
  currentJobId: string | null;
  lastSeen: string | null;
  /** Students' jobs need a teacher's OK before they can be cut (a teacher setting). */
  requireApproval: boolean;
}

/** Read the agent's status JSON; a heartbeat older than 30 s means the laser PC is offline. */
export function deriveMachine(row: MachineRow | null, now: number = Date.now()): MachineView {
  const s = (row?.status ?? {}) as Record<string, unknown>;
  const seen = row?.last_seen ? Date.parse(row.last_seen) : NaN;
  const online = Number.isFinite(seen) && now - seen <= OFFLINE_AFTER_MS;
  const reported = typeof s.state === "string" ? s.state : "idle";
  const state: MachineState = !online
    ? "offline"
    : (["idle", "running", "paused", "error", "offline"] as const).includes(reported as MachineState)
      ? (reported as MachineState)
      : "idle";
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  return {
    name: row?.name ?? "Laser",
    state,
    online,
    ready: online && s.ready === true,
    doorOpen: online && s.door_open === true,
    chillerOff: online && s.chiller_off === true,
    stopMessages: online && Array.isArray(s.stop_messages) ? s.stop_messages.filter((m): m is string => typeof m === "string") : [],
    message: online ? str(s.message) : null,
    messageIsError: online && s.message_is_error === true,
    loadedJobName: online ? str(s.loaded_job_name) : null,
    currentJobId: row?.current_job_id ?? null,
    lastSeen: row?.last_seen ?? null,
    requireApproval: row?.require_approval === true,
  };
}

/** One-line summary for the status card. */
export function machineHeadline(m: MachineView): { title: string; detail: string; tone: "gray" | "green" | "blue" | "amber" | "red" } {
  if (m.state === "offline") return { title: "Offline", detail: "The laser's computer isn't connected. Ask a teacher.", tone: "gray" };
  if (m.state === "error") {
    const limit = m.stopMessages.some((t) => /limit/i.test(t));
    const what = limit ? "A limit switch was hit." : (m.stopMessages[0] ?? m.message ?? "The laser reported a problem.");
    return { title: "Needs attention", detail: `${what} A teacher needs to home the laser at the machine before the next cut.`, tone: "red" };
  }
  if (m.doorOpen) return { title: "Door open", detail: "Close the lid before starting.", tone: "amber" };
  if (m.chillerOff) return { title: "Chiller off", detail: "The water chiller must be on before cutting.", tone: "amber" };
  if (m.state === "running") return { title: "Cutting", detail: m.loadedJobName ? `Running “${m.loadedJobName}”` : "A job is running.", tone: "blue" };
  if (m.state === "paused") return { title: "Paused", detail: m.loadedJobName ? `“${m.loadedJobName}” is paused` : "The job is paused.", tone: "amber" };
  if (m.loadedJobName) return { title: "Ready to start", detail: `“${m.loadedJobName}” is loaded — press Start at the laser.`, tone: "green" };
  return { title: m.ready ? "Ready" : "Idle", detail: "Waiting for the next job.", tone: "green" };
}

/** Turn RLS / network errors from job actions into friendly text. */
export function friendlyQueueError(message: string, fallback: string): string {
  if (/row-level security|permission|42501|only a teacher|only teachers/i.test(message)) return "You're not allowed to do that.";
  if (/no longer waiting/i.test(message)) return "That job is no longer waiting (it may have started or been canceled).";
  if (/queue changed/i.test(message)) return "The queue changed while you were moving that job. Try again.";
  if (/fetch|network/i.test(message)) return "We couldn't reach the server. Check your connection and try again.";
  if (/payload too large|exceeded the maximum|413/i.test(message)) return "This job is too big to upload. Try smaller images or a coarser line gap.";
  return `${fallback} (${message})`;
}
