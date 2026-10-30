"use client";

import { useEffect, useRef } from "react";
import { usePreview } from "@/lib/editor/previewStore";
import { currentLevel, useEditor } from "@/lib/editor/store";
import { useView } from "@/lib/editor/viewStore";
import { useBed } from "@/lib/editor/bedStore";
import { drawGrid, drawNodes, drawPreview, drawRuler, drawSheet, prepCanvas } from "./draw";
import { multiply } from "@/lib/geometry";
import { useFabricStage } from "./useFabricStage";

const RULER = 22;
/** Current bed (measured or built-in), read at draw time so a measurement redraws the grid. */
const bedNow = () => ({ width: useBed.getState().bed.width, height: useBed.getState().bed.height });

/** Bed grid + Fabric canvas + toolpath overlay, framed by mm rulers. */
export function CanvasStage() {
  const hostRef = useRef<HTMLDivElement>(null);
  const fabricRef = useRef<HTMLCanvasElement>(null);
  const gridRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const rulerXRef = useRef<HTMLCanvasElement>(null);
  const rulerYRef = useRef<HTMLCanvasElement>(null);

  useFabricStage(hostRef, fabricRef);

  // Redraw the static layers whenever the viewport or preview changes.
  useEffect(() => {
    const draw = () => {
      const { vpt, size } = useView.getState();
      if (!size.width) return;
      const grid = gridRef.current && prepCanvas(gridRef.current, size.width, size.height);
      if (grid) {
        drawGrid(grid, vpt, size, bedNow());
        const sheet = useEditor.getState().scene.sheet;
        if (sheet) drawSheet(grid, vpt, sheet);
        const draft = useView.getState().sheetDraft;
        if (draft) drawSheet(grid, vpt, draft, true);
      }
      const rx = rulerXRef.current && prepCanvas(rulerXRef.current, size.width, RULER);
      if (rx) drawRuler(rx, "x", vpt, size.width, RULER, bedNow());
      const ry = rulerYRef.current && prepCanvas(rulerYRef.current, RULER, size.height);
      if (ry) drawRuler(ry, "y", vpt, size.height, RULER, bedNow());
      const overlay = overlayRef.current && prepCanvas(overlayRef.current, size.width, size.height);
      const data = usePreview.getState().data;
      if (overlay && useEditor.getState().preview && data) drawPreview(overlay, data.job, vpt, data.images);
      const ne = useView.getState().nodeEdit;
      if (overlay && ne) {
        const { children, parentWorld } = currentLevel(useEditor.getState());
        const obj = children.find((c) => c.id === ne.id);
        if (obj?.kind === "vector") drawNodes(overlay, vpt, ne.draft ?? obj, multiply(parentWorld, obj.matrix), ne.sel);
      }
    };
    draw();
    const unsubs = [
      useView.subscribe((s, p) => (s.vpt !== p.vpt || s.size !== p.size || s.sheetDraft !== p.sheetDraft || s.nodeEdit !== p.nodeEdit) && draw()),
      usePreview.subscribe((s, p) => s.data !== p.data && draw()),
      useEditor.subscribe((s, p) => (s.preview !== p.preview || s.scene.sheet !== p.scene.sheet || (!!useView.getState().nodeEdit && s.scene !== p.scene)) && draw()),
      useBed.subscribe(() => draw()),
    ];
    return () => unsubs.forEach((u) => u());
  }, []);

  return (
    <div className="relative grid h-full w-full select-none" style={{ gridTemplateColumns: `${RULER}px 1fr`, gridTemplateRows: `${RULER}px 1fr` }}>
      <div className="border-b border-r border-stone-300 bg-stone-50" />
      <div className="overflow-hidden">
        <canvas ref={rulerXRef} aria-hidden />
      </div>
      <div className="overflow-hidden">
        <canvas ref={rulerYRef} aria-hidden />
      </div>
      {/* isolate: Fabric's z-indexes stay inside the bed, so overlays (empty state, status bar, banners) sit above it */}
      <div ref={hostRef} className="relative isolate overflow-hidden" data-testid="bed">
        <canvas ref={gridRef} className="absolute left-0 top-0" style={{ zIndex: 0 }} aria-hidden />
        <canvas ref={fabricRef} />
        <canvas ref={overlayRef} className="pointer-events-none absolute left-0 top-0" style={{ zIndex: 2 }} aria-hidden />
      </div>
    </div>
  );
}
