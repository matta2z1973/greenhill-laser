"use client";

import { useBed } from "@/lib/editor/bedStore";
import { useView } from "@/lib/editor/viewStore";

const fmtMm = (v: number) => String(Math.round(v * 10) / 10);

/** Cursor coordinates (mm from the top-left home corner), bed size and zoom. */
export function StatusBar() {
  const cursor = useView((s) => s.cursor);
  const zoom = useView((s) => s.vpt[0]);
  const bed = useBed((s) => s.bed);
  return (
    <div className="pointer-events-none absolute bottom-3 left-8 flex items-center gap-3 rounded-lg bg-white/90 px-3 py-1.5 text-xs tabular-nums text-stone-600 shadow-sm ring-1 ring-stone-200">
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
    </div>
  );
}
