/** User-level actions shared by the toolbar, drop zone and keyboard shortcuts. */
import type { Pt } from "@/lib/geometry";
import { useEditor } from "@/lib/editor/store";
import { baseName, designToObjects, ImportError, importFile, placeOnBed } from "@/lib/import";
import { buildJob, estimateJob, validateJob, type GreenhillJob } from "@/lib/job";
import { DEFAULT_MACHINE } from "@/lib/machine";
import { submitJob } from "@/lib/queue";
import { objectsBounds, type SceneObject } from "@/lib/scene";
import { renderThumbnail } from "@/lib/editor/thumbnail";
import { saveDesign } from "@/lib/storage";

const BED = { width: DEFAULT_MACHINE.bedWidth, height: DEFAULT_MACHINE.bedHeight };

/**
 * Import files and place them on the bed: centred on the drop point when dropped, otherwise
 * near the top-left corner. Each extra file is offset so they don't stack exactly.
 */
export async function importFiles(files: File[], dropAt: Pt | null = null) {
  const { toast, addObjects } = useEditor.getState();
  const added: SceneObject[] = [];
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
      const placed = placeOnBed(objs, at, BED, file.name);
      added.push(...placed.objects);
      design.warnings.forEach((w) => toast("warn", w));
      if (placed.warning) toast("warn", placed.warning);
      k++;
    } catch (e) {
      if (!(e instanceof ImportError)) console.error(e); // unexpected: keep for debugging
      toast("error", e instanceof ImportError ? e.message : `Something went wrong reading "${file.name}". Try saving it again from your design program.`);
    }
  }
  addObjects(added);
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
  const errors = validateJob(job, DEFAULT_MACHINE);
  if (!job.passes.length) errors.unshift("Nothing to do yet: every step is set to Ignore. Choose Cut, Score or Engrave for at least one step.");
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

export async function queueJob(): Promise<string[]> {
  const { job, errors } = await prepareJob();
  if (!job || errors.length) return errors;
  const { scene, toast } = useEditor.getState();
  try {
    await submitJob(job, {
      designId: scene.id,
      designName: scene.name,
      materialId: scene.materialId,
      estimatedSeconds: Math.round(estimateJob(job, DEFAULT_MACHINE).totalSeconds),
    });
    toast("success", "Job queued! Go to the laser and press Start.", { href: "/queue", label: "See the queue" });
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
