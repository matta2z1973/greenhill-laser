"use client";

import { useEffect, useRef, useState } from "react";
import { useView } from "@/lib/editor/viewStore";
import { DEFAULT_SHAPES, SHAPE_LABEL, shapeObject, type ShapeKind } from "@/lib/shapes";
import { Button } from "../ui/Button";
import { insertObject, newShapeColor } from "./actions";
import { TestGridDialog } from "./TestGridDialog";

const KINDS: ShapeKind[] = ["rect", "ellipse", "polygon", "star"];

/** Toolbar: add a basic shape, draw the material outline. */
export function InsertTools({ disabled }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const tool = useView((s) => s.tool);
  const setTool = useView((s) => s.setTool);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <>
      <div ref={ref} className="relative">
        <Button variant="ghost" icon="shapes" textFrom="wide" onClick={() => setOpen(!open)} disabled={disabled} aria-expanded={open} title="Add a rectangle, circle, polygon or star">
          Shapes
        </Button>
        {open && (
          <div role="menu" className="absolute left-0 top-full z-50 mt-1 w-44 rounded-xl bg-white p-1 text-sm shadow-xl ring-1 ring-stone-200">
            {KINDS.map((k) => (
              <button
                key={k}
                role="menuitem"
                type="button"
                className="block w-full rounded-lg px-3 py-1.5 text-left hover:bg-stone-100"
                onClick={() => {
                  setOpen(false);
                  insertObject(shapeObject(DEFAULT_SHAPES[k], newShapeColor()));
                }}
              >
                {SHAPE_LABEL[k]}
              </button>
            ))}
            <p className="px-3 pb-1 pt-1.5 text-xs text-stone-500">50 mm to start; set the size under Arrange.</p>
            <div className="my-1 border-t border-stone-100" />
            <button
              role="menuitem"
              type="button"
              className="block w-full rounded-lg px-3 py-1.5 text-left hover:bg-stone-100"
              onClick={() => {
                setOpen(false);
                setTestOpen(true);
              }}
            >
              Material test grid…
            </button>
          </div>
        )}
      </div>
      <Button variant="ghost" icon="text" textFrom="wide" disabled={disabled} onClick={() => useView.getState().setTextEdit({ id: null })} title="Type text; the letters become shapes to cut, score or raster">
        Text
      </Button>
      <Button
        variant={tool === "sheet" ? "primary" : "ghost"}
        icon="sheet"
        textFrom="wide"
        aria-pressed={tool === "sheet"}
        disabled={disabled}
        onClick={() => setTool(tool === "sheet" ? "select" : "sheet")}
        title="Drag on the bed to mark where your material is (Esc cancels)"
      >
        Material
      </Button>
      <TestGridDialog open={testOpen} onClose={() => setTestOpen(false)} />
    </>
  );
}
