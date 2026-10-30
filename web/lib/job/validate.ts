/**
 * Mirrors the agent's validation rules (docs/job-format.md § Validation) so students see
 * problems before queueing, in plain language.
 */
import type { MachineProfile } from "../machine";
import type { GreenhillJob, JobPt } from "./types";

const PASS_TYPES = ["cut", "score", "engrave-fill", "engrave-image"] as const;
const EPS = 1e-6;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function validateJob(job: GreenhillJob, machine: Pick<MachineProfile, "bedWidth" | "bedHeight">): string[] {
  const errors: string[] = [];
  const W = machine.bedWidth;
  const H = machine.bedHeight;

  if (job?.format !== "greenhill-job" || job?.version !== 1) {
    errors.push('This isn\'t a "greenhill-job" version 1 file.');
    return errors;
  }
  if (!Array.isArray(job.passes)) {
    errors.push("The job has no list of passes.");
    return errors;
  }

  job.passes.forEach((pass, i) => {
    const name = `Step ${i + 1}${pass.label ? ` (${pass.label})` : ""}`;
    if (!PASS_TYPES.includes(pass.type as (typeof PASS_TYPES)[number])) {
      errors.push(`${name}: unknown operation "${String(pass.type)}".`);
      return;
    }
    if (!isNum(pass.speed) || pass.speed <= 0) errors.push(`${name}: speed must be more than 0 mm/min.`);
    if (!isNum(pass.power) || pass.power < 0 || pass.power > 100) errors.push(`${name}: power must be between 0 and 100%.`);
    if (pass.type === "engrave-fill" || pass.type === "engrave-image") {
      // Optional raster options; the agent rejects anything but these values.
      if (pass.direction !== undefined && pass.direction !== "horizontal" && pass.direction !== "vertical") {
        errors.push(`${name}: line direction must be horizontal or vertical.`);
      }
      if (pass.bidirectional !== undefined && typeof pass.bidirectional !== "boolean") errors.push(`${name}: two-direction must be on or off.`);
    }
    if (pass.repeat !== undefined && (!Number.isInteger(pass.repeat) || pass.repeat < 1)) {
      errors.push(`${name}: passes must be a whole number of 1 or more.`);
    }

    // Track the worst out-of-bed point so the message can say where.
    let outside = 0;
    let worst: JobPt | null = null;
    let worstDist = 0;
    const check = (p: JobPt) => {
      if (!Array.isArray(p) || !isNum(p[0]) || !isNum(p[1])) {
        outside++;
        return;
      }
      const d = Math.max(-p[0], -p[1], p[0] - W, p[1] - H);
      if (d > EPS) {
        outside++;
        if (d > worstDist) {
          worstDist = d;
          worst = p;
        }
      }
    };

    switch (pass.type) {
      case "cut":
      case "score":
        if (pass.insideFirst !== undefined && typeof pass.insideFirst !== "boolean") errors.push(`${name}: inside-first must be on or off.`);
        if (!Array.isArray(pass.polylines)) errors.push(`${name}: missing polylines.`);
        else pass.polylines.forEach((pl) => pl.forEach(check));
        break;
      case "engrave-fill":
        if (!isNum(pass.pxsize) || pass.pxsize <= 0) errors.push(`${name}: line spacing (pxsize) must be more than 0.`);
        if (!Array.isArray(pass.polygons)) errors.push(`${name}: missing polygons.`);
        else pass.polygons.forEach((poly) => poly.forEach((ring) => ring.forEach(check)));
        break;
      case "engrave-image":
        if (!isNum(pass.pxsize) || pass.pxsize <= 0) errors.push(`${name}: line spacing (pxsize) must be more than 0.`);
        if (!Array.isArray(pass.images)) errors.push(`${name}: missing images.`);
        else
          for (const img of pass.images) {
            if (typeof img.data !== "string" || !img.data.startsWith("data:image/")) errors.push(`${name}: an image is missing its picture data.`);
            if (!(img.width > 0 && img.height > 0)) errors.push(`${name}: an image has no size.`);
            check([img.x, img.y]);
            check([img.x + img.width, img.y + img.height]);
          }
        break;
    }

    if (outside) {
      const where = worst ? ` (e.g. at x ${(worst as JobPt)[0].toFixed(1)}, y ${(worst as JobPt)[1].toFixed(1)} mm)` : "";
      errors.push(
        `${name}: part of the design is outside the ${W} × ${H} mm bed${where}. Move or shrink it so it fits completely on the bed.`,
      );
    }
  });

  return errors;
}
