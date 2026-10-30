"use client";

import { useEffect, useMemo, useState } from "react";
import { useEditor } from "@/lib/editor/store";
import { DEFAULT_HATCH_ANGLE, DEFAULT_HATCH_SPACING, MIN_HATCH_SPACING } from "@/lib/geometry";
import { DEFAULT_DITHER, photoOf, rasterGrid, type DitherAlgorithm, type PhotoOptions } from "@/lib/image/photo";
import { imagePlan } from "@/lib/job";
import { leaves, type ImageObject, type OperationRow, type SceneObject } from "@/lib/scene";
import { Dialog } from "../../ui/Dialog";
import { NumberField } from "../../ui/NumberField";

/** Two-choice toggle in the same style as the operation buttons. */
function Toggle<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string; title: string }[]; onChange(v: T): void }) {
  return (
    <div>
      <span className="text-[11px] font-medium uppercase tracking-wide text-stone-500">{label}</span>
      <div role="radiogroup" aria-label={label} className="mt-0.5 grid gap-1 rounded-lg bg-stone-100 p-0.5" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={`rounded-md px-1 py-1 text-xs font-semibold ${value === o.value ? "bg-white text-teal-800 shadow-sm" : "text-stone-600 hover:text-stone-900"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Slider({ label, value, onChange }: { label: string; value: number; onChange(v: number): void }) {
  return (
    <label className="block">
      <span className="flex justify-between text-[11px] font-medium uppercase tracking-wide text-stone-500">
        {label}
        <span className="tabular-nums normal-case text-stone-700">{value > 0 ? `+${value}` : value}</span>
      </span>
      <input
        type="range"
        min={-100}
        max={100}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(0)}
        className="w-full accent-teal-700"
        title="Double-click to reset"
      />
    </label>
  );
}

/** Dither patterns in the order students should try them, with a one-line hint each. */
const PATTERNS: { value: DitherAlgorithm; label: string }[] = [
  { value: "floyd-steinberg", label: "Floyd–Steinberg — smooth, good default" },
  { value: "atkinson", label: "Atkinson — more contrast, good for faces" },
  { value: "jarvis", label: "Jarvis — softer, smoother gradients" },
  { value: "stucki", label: "Stucki — soft and sharp, less grain" },
  { value: "sierra", label: "Sierra — like Jarvis, a bit crisper" },
  { value: "ordered", label: "Ordered — regular dot pattern" },
  { value: "threshold", label: "Threshold — black and white only, for logos" },
];

/** Raster ("engrave") step options: fill style for shapes, line direction, travel, and photo processing for images. */
export function RasterOptions({ row, objects }: { row: OperationRow; objects: SceneObject[] }) {
  const setRow = useEditor((s) => s.setRow);
  const photo = photoOf(row.photo);
  const setPhoto = (patch: Partial<PhotoOptions>, field: string) => setRow(row.id, { photo: { ...photo, ...patch } }, `photo-${field}`);
  const imageRef = row.source.kind === "image" ? leaves(objects).find((l) => l.obj.id === (row.source as { objectId: string }).objectId) : undefined;
  // setRow's patch type in the store predates the fill fields; it merges any patch as-is.
  const patchRow = (patch: Partial<OperationRow>, field: string) => setRow(row.id, patch as Parameters<typeof setRow>[1], field);
  const fillStyle = row.source.kind === "color" ? (row.fillStyle ?? "raster") : "raster";

  return (
    <div className="mt-3 space-y-2 border-t border-stone-100 pt-2">
      {row.source.kind === "color" && (
        <Toggle
          label="Fill"
          value={fillStyle}
          onChange={(v) => patchRow({ fillStyle: v === "raster" ? undefined : v }, "fillStyle")}
          options={[
            { value: "raster", label: "Raster", title: "Scan back and forth across the shape (default)" },
            { value: "lines", label: "Lines", title: "Burn parallel lines inside the shape; fast for big shapes" },
            { value: "crosshatch", label: "Crosshatch", title: "Two sets of lines at right angles" },
          ]}
        />
      )}
      {fillStyle !== "raster" ? (
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="Line spacing" unit="mm" value={row.hatchSpacing ?? DEFAULT_HATCH_SPACING} min={MIN_HATCH_SPACING} max={10} step={0.05} decimals={3} onCommit={(v) => patchRow({ hatchSpacing: v }, "hatchSpacing")} />
          <NumberField label="Angle" unit="°" value={row.hatchAngle ?? DEFAULT_HATCH_ANGLE} min={-180} max={180} step={15} decimals={1} onCommit={(v) => patchRow({ hatchAngle: v }, "hatchAngle")} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <Toggle
            label="Lines"
            value={row.direction ?? "horizontal"}
            onChange={(v) => setRow(row.id, { direction: v === "horizontal" ? undefined : v }, "direction")}
            options={[
              { value: "horizontal", label: "Horizontal", title: "Lines run left–right (default)" },
              { value: "vertical", label: "Vertical", title: "Lines run top–bottom" },
            ]}
          />
          <Toggle
            label="Travel"
            value={row.bidirectional === false ? "one" : "two"}
            onChange={(v) => setRow(row.id, { bidirectional: v === "two" ? undefined : false }, "bidirectional")}
            options={[
              { value: "two", label: "Two-way", title: "Two-direction: alternate lines go opposite ways (faster, default)" },
              { value: "one", label: "One-way", title: "One-direction: every line the same way (cleanest edges, slower)" },
            ]}
          />
        </div>
      )}

      {imageRef && imageRef.obj.kind === "image" && (
        <>
          <Toggle
            label="Photo"
            value={photo.mode}
            onChange={(v) => setPhoto({ mode: v }, "mode")}
            options={[
              { value: "grayscale", label: "Grayscale", title: "Shades of gray: darker burns deeper (default)" },
              { value: "dither", label: "Dithered", title: "Black-and-white dots; often better on wood" },
            ]}
          />
          {photo.mode === "dither" && (
            <label className="block">
              <span className="text-[11px] font-medium uppercase tracking-wide text-stone-500">Pattern</span>
              <select
                value={photo.dither ?? DEFAULT_DITHER}
                onChange={(e) => setPhoto({ dither: e.target.value as DitherAlgorithm }, "dither")}
                className="mt-0.5 block w-full rounded-md border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-800"
              >
                {PATTERNS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Slider label="Brightness" value={photo.brightness} onChange={(v) => setPhoto({ brightness: v }, "brightness")} />
          <Slider label="Contrast" value={photo.contrast} onChange={(v) => setPhoto({ contrast: v }, "contrast")} />
          <label className="flex items-center gap-2 text-xs text-stone-700">
            <input type="checkbox" checked={photo.invert} onChange={(e) => setPhoto({ invert: e.target.checked }, "invert")} className="accent-teal-700" />
            Invert (swap light and dark)
          </label>
          <PhotoPreview image={{ ...imageRef.obj, matrix: imageRef.world }} pxsize={row.pxsize} direction={row.direction} photo={photo} />
        </>
      )}
    </div>
  );
}

/** Largest preview we compute (pixels); bigger grids are previewed at a coarser grid. */
const PREVIEW_MAX_PIXELS = 600_000;

/**
 * What will burn: the same bake the job uses (imagePlan + bakeImageInBrowser) at the raster grid.
 * Click to see it bigger, pixel for pixel.
 */
function PhotoPreview({ image, pxsize, direction, photo }: { image: ImageObject; pxsize: number; direction?: OperationRow["direction"]; photo: PhotoOptions }) {
  const [url, setUrl] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const key = JSON.stringify([image.src.length, image.src.slice(-32), image.matrix, image.width, image.height, pxsize, direction, photo]);
  const plan = useMemo(() => {
    const p = imagePlan(image, pxsize, { direction, photo });
    const grid = p.pixels ?? rasterGrid(p.box.width, p.box.height, pxsize, direction);
    const shrink = Math.min(1, Math.sqrt(PREVIEW_MAX_PIXELS / (grid.width * grid.height)));
    const pixels = { width: Math.max(1, Math.round(grid.width * shrink)), height: Math.max(1, Math.round(grid.height * shrink)) };
    return { ...p, pixels, photo, approximate: shrink < 1 };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures every input
  }, [key]);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      const { bakeImageInBrowser } = await import("@/lib/job/bakeImage");
      const out = await bakeImageInBrowser({ object: image, box: plan.box, pxPerMm: plan.pxPerMm, pixels: plan.pixels, photo: plan.photo }).catch(() => null);
      if (alive) setUrl(out);
    }, 200); // let slider drags settle
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recompute only when the plan changes
  }, [plan]);

  const aspect = `${plan.box.width} / ${plan.box.height}`;
  return (
    <div>
      <button type="button" onClick={() => setBig(true)} className="block w-full overflow-hidden rounded-md border border-stone-200 bg-white" title="What the laser will burn — click to see it bigger" disabled={!url}>
        {/* eslint-disable-next-line @next/next/no-img-element -- generated data URL */}
        {url ? <img src={url} alt="Preview of the processed photo" className="block w-full" style={{ aspectRatio: aspect, imageRendering: "pixelated" }} /> : <div className="w-full animate-pulse bg-stone-100" style={{ aspectRatio: aspect }} />}
      </button>
      <p className="mt-0.5 text-[11px] text-stone-500">
        Preview of what will burn{plan.approximate ? " (shown coarser than the real line gap)" : ""}. Click to enlarge.
      </p>
      <Dialog open={big} title="Photo preview" onClose={() => setBig(false)}>
        {/* eslint-disable-next-line @next/next/no-img-element -- generated data URL */}
        {url && <img src={url} alt="Processed photo, large" style={{ width: Math.min(1600, plan.pixels.width * 2), maxWidth: "none", aspectRatio: aspect, imageRendering: "pixelated" }} />}
      </Dialog>
    </div>
  );
}
