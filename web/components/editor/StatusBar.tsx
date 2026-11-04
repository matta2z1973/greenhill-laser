"use client";

import { useBed } from "@/lib/editor/bedStore";
import { useView } from "@/lib/editor/viewStore";
import { Icon, type IconName } from "../ui/Icon";

const fmtMm = (v: number) => String(Math.round(v * 10) / 10);

/** Cursor coordinates (mm from the top-left home corner), bed size, zoom and the hand tool. */
export function StatusBar() {
  const cursor = useView((s) => s.cursor);
  const zoom = useView((s) => s.vpt[0]);
  const panMode = useView((s) => s.panMode);
  const setPanMode = useView((s) => s.setPanMode);
  const bed = useBed((s) => s.bed);
  return (
    <div className="pointer-events-none absolute bottom-3 left-8 flex items-center gap-3 whitespace-nowrap rounded-lg bg-white/90 px-3 py-1.5 text-xs tabular-nums text-stone-600 shadow-sm ring-1 ring-stone-200">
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
          <span className="hidden text-stone-400 xl:inline">|</span>
          <span className="hidden xl:inline" title="Measured at the laser with “Initialize bed”">Bed measured {new Date(bed.measuredAt).toLocaleDateString()}</span>
        </>
      )}
      <span className="text-stone-400">|</span>
      {/* zoom buttons live here, next to the level, to keep the top toolbar short */}
      <span className="pointer-events-auto -my-1 flex items-center gap-0.5">
        <ZoomButton icon="minus" label="Zoom out" onClick={() => useView.getState().controls?.zoomBy(1 / 1.25)} />
        {/* 100% = real size on a ~96 dpi screen */}
        <span className="w-10 text-center">{Math.round((zoom * 100 * 25.4) / 96)}%</span>
        <ZoomButton icon="plus" label="Zoom in" onClick={() => useView.getState().controls?.zoomBy(1.25)} />
        <ZoomButton icon="fit" label="Fit bed to screen" onClick={() => useView.getState().controls?.fit()} />
      </span>
      {/* the hint is the first thing to go when the canvas is narrow */}
      <span className="hidden text-stone-400 2xl:inline">|</span>
      <span className="hidden text-stone-500 2xl:inline">{panMode ? "Drag to move around · click the hand to stop" : "Scroll to zoom · Ctrl + drag to move around"}</span>
    </div>
  );
}

function ZoomButton({ icon, label, onClick }: { icon: IconName; label: string; onClick(): void }) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} className="grid h-6 w-6 place-items-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-stone-800">
      <Icon name={icon} className="h-4 w-4" />
    </button>
  );
}
