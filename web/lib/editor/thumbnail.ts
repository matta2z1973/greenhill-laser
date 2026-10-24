/** Browser-only: PNG previews of a scene ("My designs" list, queue tiles). */
import { compose, scale, translate } from "../geometry";
import { leaves, objectsBounds, type Scene } from "../scene";

const W = 240;
const H = 160;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export async function renderThumbnail(scene: Scene, size: { width: number; height: number } = { width: W, height: H }): Promise<Blob | null> {
  const { width: W, height: H } = size;
  if (!scene.objects.length || typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);

  const b = objectsBounds(scene.objects);
  const pad = 8;
  const k = Math.min((W - 2 * pad) / Math.max(b.maxX - b.minX, 1e-6), (H - 2 * pad) / Math.max(b.maxY - b.minY, 1e-6));
  const fit = compose(
    translate((W - (b.maxX - b.minX) * k) / 2, (H - (b.maxY - b.minY) * k) / 2),
    scale(k),
    translate(-b.minX, -b.minY),
  );

  for (const { obj: o, world } of leaves(scene.objects)) {
    const m = compose(fit, world);
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    if (o.kind === "image") {
      const img = await loadImage(o.src);
      if (img) ctx.drawImage(img, 0, 0, o.width, o.height);
      continue;
    }
    // Hairline in screen pixels regardless of the object's scale.
    ctx.lineWidth = 1 / Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]) || 1);
    for (const s of o.shapes) {
      const path = new Path2D();
      for (const p of s.paths) {
        p.points.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
        if (p.closed) path.closePath();
      }
      if (s.fill) {
        ctx.fillStyle = s.fill;
        ctx.fill(path, "evenodd");
      }
      if (s.stroke) {
        ctx.strokeStyle = s.stroke;
        ctx.stroke(path);
      }
    }
  }
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/png"));
}
