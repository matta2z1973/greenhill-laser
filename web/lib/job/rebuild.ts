/**
 * greenhill-job v1 → editable scene, for jobs with no saved design (e.g. queued before saving).
 * Each pass becomes one object (a group of its shapes) with its own colour and one step row with
 * the same operation, speed, power, passes and line gap, in the same order. Building the job from
 * the rebuilt scene gives back the same passes (see test/jobEdit.test.ts).
 */
import type { Pt } from "../geometry";
import { colorName, parseColor } from "../import/color";
import { dataUrlBytes, rasterInfo } from "../import/raster";
import { emptyScene, newId, type ImageObject, type OperationRow, type Scene, type SceneObject, type VectorShape } from "../scene";
import { makeGroup, vectorFromShapes } from "../sceneTree";
import type { GreenhillJob, JobPt } from "./types";

/** Distinct colours for passes whose label doesn't name one. */
const PALETTE = ["#FF0000", "#0000FF", "#000000", "#00A000", "#FF00FF", "#FFA500", "#00FFFF", "#800080", "#8B4513", "#808080"];

/** Text after "Cut – " in a pass label. */
const labelTail = (label?: string) => label?.split(" – ").slice(1).join(" – ").trim() || null;

/** The colour a label names: "Cut – Red", "Engrave – Black (#2C2E35)", "Score – #12AB34". */
export function colorFromLabel(label?: string): string | null {
  const tail = labelTail(label);
  if (!tail) return null;
  const inParens = /\((#[0-9a-f]{6})\)\s*$/i.exec(tail);
  if (inParens) return inParens[1].toUpperCase();
  const c = parseColor(tail);
  return typeof c === "string" && colorName(c).toLowerCase() === tail.toLowerCase() ? c : /^#[0-9a-f]{6}$/i.test(tail) ? tail.toUpperCase() : null;
}

const samePt = (a: JobPt, b: JobPt) => a[0] === b[0] && a[1] === b[1];
const pts = (pl: JobPt[]): Pt[] => pl.map(([x, y]) => [x, y]);

export function sceneFromJob(job: GreenhillJob, opts: { materialId: string; name?: string; idGen?: () => string }): Scene {
  const idGen = opts.idGen ?? newId;
  const used = new Set<string>();
  const pickColor = (label?: string) => {
    let c = colorFromLabel(label);
    if (!c || used.has(c)) c = PALETTE.find((p) => !used.has(p)) ?? `#${(used.size * 2654435761 % 0xffffff).toString(16).padStart(6, "0").toUpperCase()}`;
    used.add(c);
    return c;
  };

  const objects: SceneObject[] = [];
  const operations: OperationRow[] = [];
  const settings = (p: GreenhillJob["passes"][number]) => ({
    speed: p.speed,
    power: p.power,
    passes: p.repeat ?? 1,
    pxsize: "pxsize" in p ? p.pxsize : 0.2,
    // Raster options survive the round trip; photo adjustments are already baked into the image.
    ...("direction" in p && p.direction === "vertical" ? { direction: "vertical" as const } : {}),
    ...("bidirectional" in p && p.bidirectional === false ? { bidirectional: false } : {}),
  });

  job.passes.forEach((pass, i) => {
    const groupName = pass.label || `Step ${i + 1}`;
    if (pass.type === "engrave-image") {
      pass.images.forEach((img, k) => {
        const decoded = dataUrlBytes(img.data);
        const info = decoded ? rasterInfo(decoded.bytes) : null;
        const pxW = info?.width || Math.max(1, Math.round(img.width * 10));
        const pxH = info?.height || Math.max(1, Math.round(img.height * 10));
        const base = labelTail(pass.label) ?? "Image";
        const obj: ImageObject = {
          id: idGen(),
          kind: "image",
          name: pass.images.length > 1 ? `${base} ${k + 1}` : base,
          src: img.data,
          pxWidth: pxW,
          pxHeight: pxH,
          width: pxW,
          height: pxH,
          // Local box is the bitmap's pixels; place it at x,y with the job's mm size.
          matrix: [img.width / pxW, 0, 0, img.height / pxH, img.x, img.y],
        };
        objects.push(obj);
        operations.push({ id: idGen(), source: { kind: "image", objectId: obj.id }, operation: "engrave", ...settings(pass) });
      });
      return;
    }

    const color = pickColor(pass.label);
    const leaves =
      pass.type === "engrave-fill"
        ? pass.polygons.filter((poly) => poly.length).map((poly) => {
            const shape: VectorShape = { stroke: null, fill: color, paths: poly.map((ring) => ({ closed: true, points: pts(ring) })) };
            return vectorFromShapes([shape], "Shape", idGen());
          })
        : pass.polylines.filter((pl) => pl.length >= 2).map((pl) => {
            const closed = pl.length > 2 && samePt(pl[0], pl[pl.length - 1]);
            const shape: VectorShape = { stroke: color, fill: null, paths: [{ closed, points: pts(pl) }] };
            return vectorFromShapes([shape], closed ? "Shape" : "Line", idGen());
          });
    if (!leaves.length) return;
    objects.push(leaves.length === 1 ? { ...leaves[0], name: groupName } : makeGroup(leaves, groupName, idGen()));
    operations.push({
      id: idGen(),
      source: { kind: "color", color },
      operation: pass.type === "engrave-fill" ? "engrave" : pass.type,
      ...settings(pass),
    });
  });

  return {
    ...emptyScene(opts.materialId),
    id: idGen(),
    name: opts.name ?? job.name,
    objects,
    operations,
    // Keep the job's pass order exactly, rather than re-sorting engrave → score → cut.
    manualOrder: true,
  };
}
