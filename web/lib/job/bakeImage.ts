/**
 * Browser-only: draw a transformed bitmap into a new axis-aligned PNG on white, because the
 * job format only accepts unrotated images (docs/job-format.md, engrave-image), and bake in the
 * step's photo options (the agent rasters the pixels as-is).
 */
import { compose, scale, translate } from "../geometry";
import { processPhoto } from "../image/photo";
import type { BakeRequest } from "./build";

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't load an image in the design."));
    img.src = src;
  });
}

export async function bakeImageInBrowser({ object, box, pxPerMm, pixels, photo }: BakeRequest): Promise<string> {
  const img = await loadImage(object.src);
  // Dithered photos come with the agent's exact raster grid (pixels may be non-square).
  const w = pixels?.width ?? Math.max(1, Math.round(box.width * pxPerMm));
  const h = pixels?.height ?? Math.max(1, Math.round(box.height * pxPerMm));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: !!photo });
  if (!ctx) throw new Error("This browser can't prepare images for the laser.");
  ctx.fillStyle = "#FFFFFF"; // transparent areas must mean "laser off"
  ctx.fillRect(0, 0, w, h);
  // pixel → local box → bed mm → output pixel
  const m = compose(
    scale(w / box.width, h / box.height),
    translate(-box.x, -box.y),
    object.matrix,
    scale(object.width / object.pxWidth, object.height / object.pxHeight),
  );
  ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0);
  if (photo) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const data = ctx.getImageData(0, 0, w, h);
    data.data.set(processPhoto(data.data, w, h, photo));
    ctx.putImageData(data, 0, 0);
  }
  return canvas.toDataURL("image/png");
}
