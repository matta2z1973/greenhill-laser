/** User-level actions shared by the toolbar, drop zone and keyboard shortcuts. */
import type { Pt } from "@/lib/geometry";
import { useEditor } from "@/lib/editor/store";
import { baseName, designToObjects, ImportError, importFile, placeOnBed } from "@/lib/import";
import { INSUNITS_MM } from "@/lib/import/dxf";
import { useDxfUnits, type PendingDxf } from "@/lib/editor/dxfUnitsStore";
import { useView } from "@/lib/editor/viewStore";
import { testGrid, type LabelMaker, type TestGridSpec } from "@/lib/testGrid";
import { getMaterial } from "@/lib/materials";
import { sortByRank, withOperation } from "@/lib/operations";
import { buildJob, estimateJob, validateJob, type GreenhillJob } from "@/lib/job";
import { currentBed, currentProfile } from "@/lib/editor/bedStore";
import { findMyQueuedCopy, submitJob, type DuplicateJob } from "@/lib/queue";
import { objectsBounds, type SceneObject } from "@/lib/scene";
import { renderThumbnail } from "@/lib/editor/thumbnail";
import { saveDesign } from "@/lib/storage";
import { getMyProfile } from "@/lib/auth";
import { useJobEdit } from "@/lib/editor/jobEditStore";
import { replaceEditedJob } from "@/lib/jobEdit";
import { afterUpdateUrl } from "@/lib/jobEditModel";
import { tellKiosk } from "@/lib/kioskEmbed";
import { useSession } from "@/lib/sessionStore";
import { jobSettings } from "@/lib/jobSettings";

/** Measured bed (kiosk "Initialize bed") or the built-in size. */
const bedRect = () => ({ width: currentBed().width, height: currentBed().height });

/**
 * Import files and place them on the bed: centred on the drop point when dropped, otherwise
 * near the top-left corner. Each extra file is offset so they don't stack exactly.
 * Each DXF then gets the units box (its size depends on units the file may not state).
 */
export async function importFiles(files: File[], dropAt: Pt | null = null) {
  const { toast, addObjects } = useEditor.getState();
  const added: SceneObject[] = [];
  const dxfs: PendingDxf[] = [];
  let k = 0;
  for (const file of files) {
    try {
      const design = await importFile(file);
      const objs = designToObjects(design, baseName(file.name));
      const b = objectsBounds(objs);
      const offset = 10 * k;
      const at: Pt = dropAt
        ? [dropAt[0] - (b.maxX - b.minX) / 2 + offset, dropAt[1] - (b.maxY - b.minY) / 2 + offset]
        : [10 + offset, 10 + offset];
      const placed = placeOnBed(objs, at, bedRect(), file.name);
      added.push(...placed.objects);
      design.warnings.forEach((w) => toast("warn", w));
      if (design.dxfUnits !== undefined) {
        const fileUnits = design.dxfUnits;
        // The box shows the size (and "bigger than the bed") in the chosen units instead of a toast.
        dxfs.push({ objectId: placed.objects[0].id, fileName: file.name, text: await file.text(), fileUnits, unitMm: INSUNITS_MM[fileUnits] ?? 1 });
      } else if (placed.warning) toast("warn", placed.warning);
      k++;
    } catch (e) {
      if (!(e instanceof ImportError)) console.error(e); // unexpected: keep for debugging
      toast("error", e instanceof ImportError ? e.message : `Something went wrong reading "${file.name}". Try saving it again from your design program.`);
    }
  }
  addObjects(added);
  dxfs.forEach(useDxfUnits.getState().push);
}

/** Colour for new shapes: the first Cut step's colour, else red (cuts by default). */
export function newShapeColor(): string {
  const rows = useEditor.getState().scene.operations;
  const cut = rows.find((r) => r.operation === "cut" && r.source.kind === "color");
  return cut?.source.kind === "color" ? cut.source.color : "#FF0000";
}

/**
 * Put a new object (local box at 0,0) where the student is looking: centred in the view,
 * inside the material outline when the view is on it, and always on the bed.
 */
export function insertObject(obj: SceneObject) {
  const { vpt, size } = useView.getState();
  const bed = bedRect();
  const sheet = useEditor.getState().scene.sheet;
  let c: Pt = size.width ? [(size.width / 2 - vpt[4]) / vpt[0], (size.height / 2 - vpt[5]) / vpt[3]] : [bed.width / 2, bed.height / 2];
  if (sheet && !(c[0] >= sheet.x && c[0] <= sheet.x + sheet.width && c[1] >= sheet.y && c[1] <= sheet.y + sheet.height)) {
    c = [sheet.x + sheet.width / 2, sheet.y + sheet.height / 2];
  }
  const b = objectsBounds([obj]);
  const placed = placeOnBed([obj], [c[0] - (b.maxX - b.minX) / 2, c[1] - (b.maxY - b.minY) / 2], bed, obj.name);
  useEditor.getState().addObjects(placed.objects);
}

/** Test card labels in the single-line font (quick to score); none if the font can't load. */
async function testLabelMaker(): Promise<LabelMaker> {
  const [{ loadFont }, { textToObject, DEFAULT_TEXT }] = await Promise.all([import("@/lib/text/fonts"), import("@/lib/text/textToObject")]);
  const font = await loadFont("single-line");
  return (text, sizeMm, color) => textToObject({ ...DEFAULT_TEXT, text, fontId: "single-line", sizeMm, color }, font);
}

/**
 * Put a material test card on the bed and fill in each square's step (speed × power), as one
 * undo step. Labels are scored in their own colour with the material's score settings.
 */
export async function addTestGrid(spec: TestGridSpec) {
  const { scene } = useEditor.getState();
  const label = await testLabelMaker().catch(() => undefined);
  const { group, settings } = testGrid(spec, scene.objects, label);
  insertObject(group);
  const material = getMaterial(scene.materialId, useEditor.getState().materials);
  const byColor = new Map(settings.map((c) => [c.color, c]));
  useEditor.getState().commit((s) => ({
    ...s,
    operations: sortByRank(
      s.operations.map((r) => {
        const c = r.source.kind === "color" ? byColor.get(r.source.color) : undefined;
        if (!c) return r;
        const row = withOperation(r, c.operation, material);
        return c.speed ? { ...row, speed: c.speed, power: c.power, passes: c.passes } : row;
      }),
    ),
    manualOrder: false,
  }));
  // Adding the card and setting its steps is one action for the student.
  useEditor.setState({ past: useEditor.getState().past.slice(0, -1) });
  useEditor.getState().toast("success", `Added a ${spec.cols} × ${spec.rows} test grid. Each square is its own step with its speed and power filled in.`);
}

export interface PreparedJob {
  job: GreenhillJob | null;
  errors: string[];
}

/** Build + validate the job for the current design. */
export async function prepareJob(): Promise<PreparedJob> {
  const { scene } = useEditor.getState();
  if (!scene.objects.length) return { job: null, errors: ["Add a design first — drop an SVG, DXF, PNG or JPG file onto the bed."] };
  let job: GreenhillJob;
  try {
    job = await buildJob(scene, scene.operations);
  } catch (e) {
    console.error(e);
    return { job: null, errors: [e instanceof Error ? e.message : "The job couldn't be prepared."] };
  }
  const errors = validateJob(job, currentProfile());
  if (!job.passes.length) errors.unshift("Nothing to do yet: every step is set to Ignore. Choose Cut, Score or Raster for at least one step.");
  return { job, errors };
}

const fileSafe = (s: string) => s.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "design";

export function downloadJson(data: unknown, fileName: string) {
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Returns validation errors (empty on success). */
export async function downloadJob(): Promise<string[]> {
  const { job, errors } = await prepareJob();
  if (!job || errors.length) return errors;
  downloadJson(job, `${fileSafe(job.name)}.greenhill-job.json`);
  return [];
}

export type DuplicateChoice = "replace" | "version" | null;

/**
 * Queue the current design. If the student already has a job with this name in the queue,
 * `ask` lets them replace it (keeping its place in line) or queue a numbered version.
 */
export async function queueJob(ask: (dup: DuplicateJob) => Promise<DuplicateChoice>): Promise<string[]> {
  const prepared = await prepareJob();
  let job = prepared.job;
  if (!job || prepared.errors.length) return prepared.errors;
  const { scene, toast } = useEditor.getState();
  let name = scene.name || job.name;
  // If the lookup fails we still queue: a duplicate is a nuisance, a lost job is worse.
  const dup = await findMyQueuedCopy(name).catch(() => null);
  let replaceJobId: string | undefined;
  if (dup) {
    const choice = await ask(dup);
    if (!choice) return [];
    if (choice === "replace") replaceJobId = dup.job.id;
    else {
      name = dup.versionName;
      job = { ...job, name }; // the kiosk shows the name inside the job file
    }
  }
  try {
    const queued = await submitJob(
      job,
      {
        designId: scene.id,
        designName: name,
        materialId: scene.materialId,
        estimatedSeconds: Math.round(estimateJob(job, currentProfile()).totalSeconds),
        settings: jobSettings(scene.objects, scene.operations, job),
      },
      { replaceJobId, scene, thumbnail: await renderThumbnail(scene, { width: 720, height: 480 }).catch(() => null) },
    );
    const link = { href: "/queue", label: "See the queue" };
    if (queued.replaceFailed) {
      const started = /no longer waiting/i.test(queued.replaceFailed);
      toast("warn", `${started ? `Your earlier "${name}" had already started` : `The earlier "${name}" couldn't be replaced`}, so this copy was added to the end of the line. Cancel the old one on the queue page if you don't need it.`, link);
    }
    else if (replaceJobId) toast("success", `Replaced "${name}" in the queue. It kept its place in line.`, link);
    else toast("success", `"${name}" queued! Go to the laser and press Start.`, link);
    return [];
  } catch (e) {
    return [e instanceof Error ? e.message : "The job couldn't be queued."];
  }
}

let saving = false;

/** Save to "My designs" (database + file storage) with a small thumbnail. */
export async function saveCurrentDesign() {
  const { scene, toast } = useEditor.getState();
  if (saving) return;
  // Editing a queued job (/edit) must not create or overwrite a saved design (Ctrl+S included).
  if (useJobEdit.getState().ctx) return toast("info", "You're editing a queued job. Use Update job to send the changes — saved designs aren't changed.");
  if (!scene.objects.length) return toast("info", "Add something to the bed before saving.");
  saving = true;
  try {
    const thumbnail = await renderThumbnail(scene).catch(() => null);
    await saveDesign(scene, thumbnail);
    toast("success", `Saved "${scene.name}" to My designs.`);
  } catch (e) {
    toast("error", e instanceof Error ? e.message : "Couldn't save the design.");
  } finally {
    saving = false;
  }
}

/**
 * "Update job" when editing someone's waiting job (/edit): build + validate, send the new version
 * (it keeps the original's place in line), then go back to the kiosk or the queue (or, in the
 * kiosk's Edit tab, "Save changes": tell the kiosk, which loads the new copy).
 * Returns errors to show; on success the page navigates away.
 */
export async function updateEditedJob(): Promise<string[]> {
  const ctx = useJobEdit.getState().ctx;
  if (!ctx) return [];
  const prepared = await prepareJob();
  if (!prepared.job || prepared.errors.length) return prepared.errors;
  const profile = useSession.getState().profile ?? (await getMyProfile().catch(() => null));
  if (!profile) return ["You've been signed out. Please sign in again."];
  const { scene } = useEditor.getState();
  const name = scene.name.trim() || ctx.job.name;
  const job = { ...prepared.job, name }; // the kiosk shows the name inside the job file
  try {
    const newId = await replaceEditedJob(ctx.job, job, { id: profile.id, role: profile.role }, {
      name,
      estSeconds: Math.round(estimateJob(job, currentProfile()).totalSeconds),
      thumbnail: await renderThumbnail(scene, { width: 720, height: 480 }).catch(() => null),
      settings: jobSettings(scene.objects, scene.operations, job),
      scene,
    });
    // In the kiosk's Edit tab: the kiosk loads the new copy and reopens it here.
    if (ctx.embedded) tellKiosk({ type: "lasersaur:saved", jobId: newId });
    else window.location.assign(afterUpdateUrl(newId, ctx.fromKiosk));
    return [];
  } catch (e) {
    return [e instanceof Error ? e.message : "The job couldn't be updated."];
  }
}
