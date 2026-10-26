"use client";

import { useBed } from "@/lib/editor/bedStore";
import { useView } from "@/lib/editor/viewStore";
import { Icon } from "../ui/Icon";

const fmtMm = (v: number) => String(Math.round(v * 10) / 10);

/** Cursor coordinates (mm from the top-left home corner), bed size, zoom and the hand tool. */
export function StatusBar() {
  const cursor = useView((s) => s.cursor);
  const zoom = useView((s) => s.vpt[0]);
  const panMode = useView((s) => s.panMode);
  const setPanMode = useView((s) => s.setPanMode);
  const bed = useBed((s) => s.bed);
  return (
    <div className="pointer-events-none absolute bottom-3 left-8 flex items-center gap-3 rounded-lg bg-white/90 px-3 py-1.5 text-xs tabular-nums text-stone-600 shadow-sm ring-1 ring-stone-200">
      <button
        type="button"
        onClick={() => setPanMode(!panMode)}
        aria-pressed={panMode}
        title={panMode ? "Stop panning (back to selecting)" : "Pan: drag to move around the bed. Shortcut: hold Ctrl and drag"}
        className={`pointer-events-auto -my-1 -ml-1.5 grid h-6 w-6 place-items-center rounded-md ${
          panMode ? "bg-teal-700 text-white" : "text-stone-500 hover:bg-stone-100 hover:text-stone-800"
        }`}
      >
        <Icon name="hand" className="h-4 w-4" />
      </button>
      <span className="min-w-36">{cursor ? `X ${cursor[0].toFixed(1)}  Y ${cursor[1].toFixed(1)} mm` : `Bed ${fmtMm(bed.width)} × ${fmtMm(bed.height)} mm`}</span>
      {bed.measuredAt && (
        <>
          <span className="text-stone-400">|</span>
          <span title="Measured at the laser with “Initialize bed”">Bed measured {new Date(bed.measuredAt).toLocaleDateString()}</span>
        </>
      )}
      <span className="text-stone-400">|</span>
      {/* 100% = real size on a ~96 dpi screen */}
      <span>{Math.round((zoom * 100 * 25.4) / 96)}%</span>
      <span className="text-stone-400">|</span>
      <span className="text-stone-500">{panMode ? "Drag to move around · click the hand to stop" : "Scroll to zoom · Ctrl + drag to move around"}</span>
    </div>
  );
}
