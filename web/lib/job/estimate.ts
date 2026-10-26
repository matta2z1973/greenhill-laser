/**
 * Rough job time: vector length / speed + travel / seek rate, and for rasters
 * (line count × (width + lead-in/out) / speed). Ignores acceleration, so real runs are longer.
 */
import { boundsOfPoints, dist, emptyBounds, polylineLength, type Pt } from "../geometry";
import type { MachineProfile } from "../machine";
import { isVectorPass, type GreenhillJob, type Pass } from "./types";

export interface PassEstimate {
  label: string;
  seconds: number;
}

export function estimatePass(pass: Pass, machine: Pick<MachineProfile, "seekRate" | "rasterLeadIn">): number {
  const repeat = pass.repeat ?? 1;
  let minutes = 0;
  if (isVectorPass(pass)) {
    let pos: Pt = [0, 0];
    let travel = 0;
    let cut = 0;
    for (const pl of pass.polylines) {
      if (!pl.length) continue;
      travel += dist(pos, pl[0]);
      cut += polylineLength(pl);
      pos = pl[pl.length - 1];
    }
    minutes = cut / pass.speed + travel / machine.seekRate;
  } else {
    const boxes =
      pass.type === "engrave-fill"
        ? pass.polygons.map((poly) => {
            const b = emptyBounds();
            poly.forEach((ring) => boundsOfPoints(ring, b));
            return { w: b.maxX - b.minX, h: b.maxY - b.minY };
          })
        : pass.images.map((img) => ({ w: img.width, h: img.height }));
    const vertical = pass.direction === "vertical";
    const oneWay = pass.bidirectional === false;
    for (const { w, h } of boxes) {
      if (!(w > 0 && h > 0)) continue;
      // Lines run along x (stepping down in y), or along y for vertical.
      const across = vertical ? w : h;
      const along = (vertical ? h : w) + 2 * machine.rasterLeadIn;
      const lines = Math.ceil(across / pass.pxsize);
      minutes += (lines * along) / pass.speed;
      // One-direction: every line also travels back, laser off, before the next.
      if (oneWay) minutes += (lines * along) / machine.seekRate;
    }
  }
  return minutes * 60 * repeat;
}

export function estimateJob(job: GreenhillJob, machine: Pick<MachineProfile, "seekRate" | "rasterLeadIn">) {
  const passes: PassEstimate[] = job.passes.map((p, i) => ({
    label: p.label ?? `Step ${i + 1}`,
    seconds: estimatePass(p, machine),
  }));
  return { passes, totalSeconds: passes.reduce((s, p) => s + p.seconds, 0) };
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
