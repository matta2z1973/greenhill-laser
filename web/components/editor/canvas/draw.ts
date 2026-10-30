/** Plain 2D-canvas drawing for the bed grid, rulers and toolpath preview. */
import { apply, multiply, type Mat } from "@/lib/geometry";
import { nodeList, type NodeRef } from "@/lib/editor/nodeEdit";
import type { VectorObject } from "@/lib/scene";
import type { Sheet } from "@/lib/scene";
import { isVectorPass, type GreenhillJob } from "@/lib/job";

export interface Bed {
  width: number;
  height: number;
}

/** Pick the smallest "nice" step (mm) that is at least `minPx` screen pixels apart. */
export function niceStep(zoom: number, minPx: number, steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]): number {
  return steps.find((s) => s * zoom >= minPx) ?? steps[steps.length - 1];
}

/** Size a canvas's backing store for crisp lines on high-DPI screens; returns the context. */
export function prepCanvas(c: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(width * dpr) || c.height !== Math.round(height * dpr)) {
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    c.style.width = `${width}px`;
    c.style.height = `${height}px`;
  }
  const ctx = c.getContext("2d");
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx?.clearRect(0, 0, width, height);
  return ctx;
}

export function drawGrid(ctx: CanvasRenderingContext2D, vpt: Mat, size: { width: number; height: number }, bed: Bed) {
  const z = vpt[0];
  const ox = vpt[4];
  const oy = vpt[5];
  ctx.fillStyle = "#e7e5e4";
  ctx.fillRect(0, 0, size.width, size.height);
  // The bed, with a soft shadow so it reads as a physical sheet.
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.18)";
  ctx.shadowBlur = 12;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(ox, oy, bed.width * z, bed.height * z);
  ctx.restore();

  const minor = niceStep(z, 8, [1, 5, 10, 50, 100]);
  const major = minor * (minor === 5 || minor === 50 ? 2 : 10);
  const line = (step: number, color: string) => {
    ctx.beginPath();
    for (let x = 0; x <= bed.width + 1e-9; x += step) {
      const sx = Math.round(ox + x * z) + 0.5;
      ctx.moveTo(sx, oy);
      ctx.lineTo(sx, oy + bed.height * z);
    }
    for (let y = 0; y <= bed.height + 1e-9; y += step) {
      const sy = Math.round(oy + y * z) + 0.5;
      ctx.moveTo(ox, sy);
      ctx.lineTo(ox + bed.width * z, sy);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  line(minor, "#f1f5f9");
  line(major, "#dbe3ea");
  ctx.strokeStyle = "#94a3b8";
  ctx.strokeRect(Math.round(ox) + 0.5, Math.round(oy) + 0.5, Math.round(bed.width * z), Math.round(bed.height * z));
}

/** The material outline: a tinted sheet with a dashed edge and its size, under the designs. */
export function drawSheet(ctx: CanvasRenderingContext2D, vpt: Mat, sheet: Sheet, draft = false) {
  const z = vpt[0];
  const x = vpt[4] + sheet.x * z;
  const y = vpt[5] + sheet.y * z;
  const w = sheet.width * z;
  const h = sheet.height * z;
  ctx.save();
  ctx.fillStyle = draft ? "rgba(217,119,6,0.06)" : "rgba(217,119,6,0.10)";
  ctx.fillRect(x, y, w, h);
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = "#b45309";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
  const label = `Material ${fmtMm(sheet.width)} × ${fmtMm(sheet.height)} mm`;
  ctx.font = "600 11px system-ui, sans-serif";
  const tw = ctx.measureText(label).width;
  if (w > 40 && h > 16) {
    ctx.setLineDash([]);
    ctx.fillStyle = "#b45309";
    ctx.fillRect(x, y - 18 < 0 ? y : y - 18, Math.min(tw + 10, Math.max(w, tw + 10)), 18);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, x + 5, (y - 18 < 0 ? y : y - 18) + 13);
  }
  ctx.restore();
}

/** Point editing: the object's lines in teal and a square on every point (the selected one filled). */
export function drawNodes(ctx: CanvasRenderingContext2D, vpt: Mat, obj: VectorObject, world: Mat, sel: NodeRef | null) {
  const m = multiply(vpt, world);
  ctx.save();
  ctx.strokeStyle = "#0f766e";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const s of obj.shapes) {
    for (const p of s.paths) {
      p.points.forEach((pt, i) => {
        const [x, y] = apply(m, pt);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
      if (p.closed) ctx.closePath();
    }
  }
  ctx.stroke();
  const nodes = nodeList(obj);
  const r = nodes.length > 400 ? 2 : 3.5;
  for (const n of nodes) {
    const [x, y] = apply(m, n.pt);
    const on = !!sel && sel.shape === n.shape && sel.path === n.path && sel.index === n.index;
    ctx.fillStyle = on ? "#0f766e" : "#ffffff";
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    ctx.strokeRect(x - r + 0.5, y - r + 0.5, 2 * r - 1, 2 * r - 1);
  }
  ctx.restore();
}

const fmtMm = (v: number) => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1));

export function drawRuler(ctx: CanvasRenderingContext2D, axis: "x" | "y", vpt: Mat, length: number, thickness: number, bed: Bed) {
  const z = vpt[0];
  const offset = axis === "x" ? vpt[4] : vpt[5];
  const limit = axis === "x" ? bed.width : bed.height;
  ctx.fillStyle = "#fafaf9";
  if (axis === "x") ctx.fillRect(0, 0, length, thickness);
  else ctx.fillRect(0, 0, thickness, length);
  const label = niceStep(z, 60);
  const tick = niceStep(z, 6, [1, 2, 5, 10, 20, 50, 100]);
  ctx.strokeStyle = "#a8a29e";
  ctx.fillStyle = "#57534e";
  ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
  ctx.beginPath();
  const first = Math.max(0, Math.floor(-offset / z / tick) * tick);
  for (let v = first; v <= limit + 1e-9; v += tick) {
    const s = Math.round(offset + v * z) + 0.5;
    if (s < 0 || s > length) continue;
    const isLabel = Math.abs(v / label - Math.round(v / label)) < 1e-9;
    const len = isLabel ? thickness * 0.6 : thickness * 0.25;
    if (axis === "x") {
      ctx.moveTo(s, thickness);
      ctx.lineTo(s, thickness - len);
      if (isLabel) ctx.fillText(String(v), s + 2, 10);
    } else {
      ctx.moveTo(thickness, s);
      ctx.lineTo(thickness - len, s);
      if (isLabel) {
        ctx.save();
        ctx.translate(10, s + 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = "right";
        ctx.fillText(String(v), 0, 0);
        ctx.restore();
      }
    }
  }
  ctx.stroke();
  ctx.strokeStyle = "#d6d3d1";
  ctx.beginPath();
  if (axis === "x") {
    ctx.moveTo(0, thickness - 0.5);
    ctx.lineTo(length, thickness - 0.5);
  } else {
    ctx.moveTo(thickness - 0.5, 0);
    ctx.lineTo(thickness - 0.5, length);
  }
  ctx.stroke();
}

/** Distinct, colour-blind-friendly hues for pass order. */
export const PASS_COLORS = ["#2563eb", "#d97706", "#059669", "#db2777", "#7c3aed", "#0891b2", "#65a30d", "#dc2626"];

/** Draw toolpaths in pass order, with dashed travel moves and numbered start badges. */
export function drawPreview(ctx: CanvasRenderingContext2D, job: GreenhillJob, vpt: Mat, images: Map<string, HTMLImageElement>) {
  const z = vpt[0];
  const X = (x: number) => vpt[4] + x * z;
  const Y = (y: number) => vpt[5] + y * z;
  let pos: [number, number] = [0, 0];
  const badges: { x: number; y: number; n: number; color: string }[] = [];

  job.passes.forEach((pass, i) => {
    const color = PASS_COLORS[i % PASS_COLORS.length];
    if (isVectorPass(pass)) {
      for (const pl of pass.polylines) {
        if (!pl.length) continue;
        ctx.setLineDash([3, 4]);
        ctx.strokeStyle = "rgba(100,116,139,0.6)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(X(pos[0]), Y(pos[1]));
        ctx.lineTo(X(pl[0][0]), Y(pl[0][1]));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = color;
        ctx.lineWidth = pass.type === "cut" ? 2 : 1.25;
        ctx.beginPath();
        pl.forEach(([x, y], k) => (k ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
        ctx.stroke();
        pos = pl[pl.length - 1];
      }
      const first = pass.polylines.find((p) => p.length)?.[0];
      if (first) badges.push({ x: X(first[0]), y: Y(first[1]), n: i + 1, color });
    } else if (pass.type === "engrave-fill") {
      ctx.fillStyle = color + "55";
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      for (const poly of pass.polygons) {
        const path = new Path2D();
        for (const ring of poly) ring.forEach(([x, y], k) => (k ? path.lineTo(X(x), Y(y)) : path.moveTo(X(x), Y(y))));
        ctx.fill(path, "evenodd");
        ctx.stroke(path);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const ring of poly) for (const [x, y] of ring) [x0, y0, x1, y1] = [Math.min(x0, X(x)), Math.min(y0, Y(y)), Math.max(x1, X(x)), Math.max(y1, Y(y))];
        drawScanlines(ctx, path, { x0, y0, x1, y1 }, pass.pxsize * z, pass.direction === "vertical", pass.bidirectional === false, color);
      }
      const first = pass.polygons[0]?.[0]?.[0];
      if (first) badges.push({ x: X(first[0]), y: Y(first[1]), n: i + 1, color });
    } else {
      for (const img of pass.images) {
        const el = images.get(img.data);
        ctx.globalAlpha = 0.85;
        if (el) ctx.drawImage(el, X(img.x), Y(img.y), img.width * z, img.height * z);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(X(img.x), Y(img.y), img.width * z, img.height * z);
        const rect = new Path2D();
        rect.rect(X(img.x), Y(img.y), img.width * z, img.height * z);
        drawScanlines(ctx, rect, { x0: X(img.x), y0: Y(img.y), x1: X(img.x + img.width), y1: Y(img.y + img.height) }, pass.pxsize * z, pass.direction === "vertical", pass.bidirectional === false, color);
        badges.push({ x: X(img.x), y: Y(img.y), n: i + 1, color });
      }
    }
  });

  ctx.font = "bold 11px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const b of badges) {
    ctx.fillStyle = b.color;
    ctx.beginPath();
    ctx.arc(b.x, b.y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText(String(b.n), b.x, b.y + 0.5);
  }
}

/**
 * A sample of a raster pass's scan lines inside `clip`, in its direction. Real lines are far too
 * close to see, so every k-th one is drawn; small arrowheads show one-way (all the same) or
 * two-way (alternating) travel.
 */
function drawScanlines(
  ctx: CanvasRenderingContext2D,
  clip: Path2D,
  box: { x0: number; y0: number; x1: number; y1: number },
  linePx: number,
  vertical: boolean,
  oneWay: boolean,
  color: string,
) {
  const across0 = vertical ? box.x0 : box.y0;
  const across1 = vertical ? box.x1 : box.y1;
  if (!(across1 > across0) || !(linePx > 0)) return;
  const step = linePx * Math.max(1, Math.ceil(7 / linePx)); // ≥ 7 screen px apart
  ctx.save();
  ctx.clip(clip, "evenodd");
  ctx.strokeStyle = color + "aa";
  ctx.fillStyle = color;
  ctx.lineWidth = 0.75;
  let k = 0;
  for (let a = across0 + step / 2; a < across1; a += step, k++) {
    const [sx, sy, ex, ey] = vertical ? [a, box.y0, a, box.y1] : [box.x0, a, box.x1, a];
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    if (k % 3 === 0) {
      // arrow at the middle of the line, pointing the way the head moves
      const forward = oneWay || k % 2 === 0;
      const [mx, my] = [(sx + ex) / 2, (sy + ey) / 2];
      const d = forward ? 1 : -1;
      ctx.beginPath();
      if (vertical) {
        ctx.moveTo(mx, my + 4 * d);
        ctx.lineTo(mx - 3, my - 2 * d);
        ctx.lineTo(mx + 3, my - 2 * d);
      } else {
        ctx.moveTo(mx + 4 * d, my);
        ctx.lineTo(mx - 2 * d, my - 3);
        ctx.lineTo(mx - 2 * d, my + 3);
      }
      ctx.fill();
    }
  }
  ctx.restore();
}
