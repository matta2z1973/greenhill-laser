"use client";

import { useEffect, useMemo, useState } from "react";
import { boundsOfPoints, emptyBounds, isEmptyBounds, type Polyline } from "@/lib/geometry";
import type { VectorObject } from "@/lib/scene";
import { DEFAULT_FONT_ID, FONTS, fontInfo, loadFont, type LoadedFont } from "@/lib/text/fonts";
import { DEFAULT_TEXT, missingChars, textPolylines, textToObject, TextError, type TextSpec } from "@/lib/text/textToObject";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { NumberField } from "../ui/NumberField";

interface Props {
  open: boolean;
  /** Present when re-editing an existing text object. */
  initial?: TextSpec;
  /** Colors already in the design, so new text can join an existing laser step. */
  colors: string[];
  onInsert(obj: VectorObject): void;
  onClose(): void;
}

const BLACK = "#000000";

const startSpec = (initial: TextSpec | undefined, colors: string[]): TextSpec =>
  initial ?? { text: "", fontId: DEFAULT_FONT_ID, color: colors[0] ?? BLACK, ...DEFAULT_TEXT };

// Each outline font previews its own name. The single-line font is an SVG font, which
// browsers can't use in CSS, so it shows in the page font.
const FONT_FACES = FONTS.filter((f) => f.kind === "outline")
  .map((f) => `@font-face{font-family:"gl-text-${f.id}";src:url("/fonts/${f.file}");font-weight:${f.weight ?? 400};font-display:swap}`)
  .join("\n");
const cssFamily = (id: string) => (fontInfo(id)?.kind === "outline" ? `"gl-text-${id}", sans-serif` : undefined);

/** Font loading as state: the loaded font for the current id, or the error. */
function useFont(fontId: string, active: boolean): { font: LoadedFont | null; error: string | null } {
  const [state, setState] = useState<{ id: string; font: LoadedFont | null; error: string | null }>({ id: "", font: null, error: null });
  useEffect(() => {
    if (!active) return;
    let live = true;
    loadFont(fontId).then(
      (font) => live && setState({ id: fontId, font, error: null }),
      (e: unknown) => live && setState({ id: fontId, font: null, error: e instanceof Error ? e.message : "Couldn't load the font." }),
    );
    return () => {
      live = false;
    };
  }, [fontId, active]);
  return state.id === fontId ? state : { font: null, error: null };
}

function pathData(paths: Polyline[]): string {
  return paths.map((p) => `M${p.points.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}${p.closed ? "Z" : ""}`).join("");
}

/** Typed words → vector letters, with a live preview of exactly what will be inserted. */
export function TextDialog({ open, initial, colors, onInsert, onClose }: Props) {
  const [spec, setSpec] = useState<TextSpec>(() => startSpec(initial, colors));
  // Start fresh (or from the object being edited) every time the dialog opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSpec(startSpec(initial, colors));
  }
  const set = (patch: Partial<TextSpec>) => setSpec((s) => ({ ...s, ...patch }));

  const { font, error: fontError } = useFont(spec.fontId, open);
  const info = fontInfo(spec.fontId);

  const preview = useMemo(() => {
    if (!font || !spec.text.trim()) return null;
    try {
      const paths = textPolylines(spec, font);
      const b = emptyBounds();
      for (const p of paths) boundsOfPoints(p.points, b);
      return { paths, bounds: isEmptyBounds(b) ? null : b, missing: missingChars(spec.text, font), error: null };
    } catch (e) {
      return { paths: [], bounds: null, missing: [], error: e instanceof TextError ? e.message : "Something went wrong making these letters." };
    }
  }, [font, spec]);

  const swatches = [...new Set([...colors.map((c) => c.toUpperCase()), BLACK])];
  if (!swatches.includes(spec.color.toUpperCase())) swatches.push(spec.color.toUpperCase());

  const canInsert = !!font && !!preview?.bounds && !preview.error;
  const insert = () => {
    if (!font) return;
    try {
      onInsert(textToObject(spec, font));
    } catch {
      // The preview already shows why; nothing more to do.
    }
  };

  const b = preview?.bounds;
  const pad = b ? Math.max(b.maxX - b.minX, b.maxY - b.minY) * 0.04 + 0.5 : 0;
  const outline = info?.kind !== "single-line";

  return (
    <Dialog
      open={open}
      title={initial ? "Edit text" : "Add text"}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!canInsert} onClick={insert}>
            {initial ? "Update text" : "Insert text"}
          </Button>
        </>
      }
    >
      <style>{FONT_FACES}</style>
      <div className="space-y-4 text-sm">
        <p className="text-stone-600">Letters become shapes, so the laser can cut, score or raster them.</p>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium uppercase tracking-wide text-stone-500">Your text</span>
          <textarea
            autoFocus
            rows={3}
            value={spec.text}
            onChange={(e) => set({ text: e.target.value })}
            placeholder="Type here. Press Enter for a new line."
            className="resize-y rounded-md border border-stone-300 px-2 py-1.5 outline-none focus:ring-2 focus:ring-teal-600/40"
          />
        </label>

        <fieldset>
          <legend className="mb-1 text-[11px] font-medium uppercase tracking-wide text-stone-500">Font</legend>
          <div role="radiogroup" className="grid grid-cols-2 gap-1.5">
            {FONTS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={spec.fontId === f.id}
                title={f.hint}
                onClick={() => set({ fontId: f.id })}
                style={{ fontFamily: cssFamily(f.id), fontWeight: f.weight ?? 400 }}
                className={`truncate rounded-md border px-2 py-1.5 text-left text-base ${spec.fontId === f.id ? "border-teal-600 bg-teal-50 ring-1 ring-teal-600" : "border-stone-300 hover:bg-stone-50"}`}
              >
                {f.label}
              </button>
            ))}
          </div>
          {info && <p className="mt-1 text-xs text-stone-500">{info.hint}</p>}
        </fieldset>

        <div className="grid grid-cols-3 gap-2">
          <NumberField label="Letter height" unit="mm" value={spec.sizeMm} min={1} max={1000} step={1} decimals={1} onCommit={(sizeMm) => set({ sizeMm })} />
          <NumberField label="Line spacing" unit="×" value={spec.lineSpacing} min={0.5} max={5} step={0.1} decimals={2} onCommit={(lineSpacing) => set({ lineSpacing })} />
          <NumberField label="Letter spacing" unit="mm" value={spec.letterSpacing} min={-50} max={100} step={0.5} decimals={1} onCommit={(letterSpacing) => set({ letterSpacing })} />
        </div>
        <p className="-mt-2 text-xs text-stone-500">Letter height is the height of a capital letter, like H.</p>

        <div className="flex flex-wrap items-end gap-4">
          <fieldset>
            <legend className="mb-1 text-[11px] font-medium uppercase tracking-wide text-stone-500">Line up</legend>
            <div role="radiogroup" className="inline-flex overflow-hidden rounded-md border border-stone-300">
              {(["left", "center", "right"] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  role="radio"
                  aria-checked={spec.align === a}
                  onClick={() => set({ align: a })}
                  className={`px-3 py-1 capitalize ${spec.align === a ? "bg-teal-700 text-white" : "bg-white hover:bg-stone-50"}`}
                >
                  {a}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-1 text-[11px] font-medium uppercase tracking-wide text-stone-500">Color (picks the laser step)</legend>
            <div role="radiogroup" className="flex flex-wrap items-center gap-1.5">
              {swatches.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={spec.color.toUpperCase() === c}
                  aria-label={c}
                  title={c}
                  onClick={() => set({ color: c })}
                  style={{ background: c }}
                  className={`h-7 w-7 rounded-full border border-stone-300 ${spec.color.toUpperCase() === c ? "ring-2 ring-teal-600 ring-offset-2" : ""}`}
                />
              ))}
              <label title="Pick another color" className="flex h-7 cursor-pointer items-center rounded-full border border-dashed border-stone-400 px-2 text-xs text-stone-600 hover:bg-stone-50">
                Other…
                <input type="color" className="sr-only" value={spec.color.toLowerCase()} onChange={(e) => set({ color: e.target.value.toUpperCase() })} />
              </label>
            </div>
          </fieldset>
        </div>

        <div>
          <div className="mb-1 flex items-baseline justify-between text-[11px] font-medium uppercase tracking-wide text-stone-500">
            <span>Preview</span>
            {b && (
              <span className="normal-case tracking-normal tabular-nums">
                {(b.maxX - b.minX).toFixed(1)} × {(b.maxY - b.minY).toFixed(1)} mm
              </span>
            )}
          </div>
          <div className="flex h-36 items-center justify-center rounded-md border border-stone-200 bg-stone-50 p-2">
            {b ? (
              <svg
                role="img"
                aria-label="Preview of your text"
                className="h-full w-full"
                viewBox={`${b.minX - pad} ${b.minY - pad} ${b.maxX - b.minX + 2 * pad} ${b.maxY - b.minY + 2 * pad}`}
              >
                <path
                  d={pathData(preview.paths)}
                  fill={outline ? spec.color : "none"}
                  fillRule="evenodd"
                  stroke={spec.color}
                  strokeWidth={outline ? 0.5 : 1.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            ) : (
              <span className="text-stone-500">{fontError ?? preview?.error ?? (font ? "Your letters will appear here." : "Loading font…")}</span>
            )}
          </div>
          {!!preview?.missing.length && (
            <p className="mt-1 text-xs text-amber-700">
              {info?.label} has no {preview.missing.map((c) => `“${c}”`).join(", ")}, so {preview.missing.length === 1 ? "it is" : "they are"} left out.
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
