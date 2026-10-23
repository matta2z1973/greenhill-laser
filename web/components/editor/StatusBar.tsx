"use client";

import { useView } from "@/lib/editor/viewStore";
import { DEFAULT_MACHINE } from "@/lib/machine";

/** Cursor coordinates (mm from the top-left home corner) and zoom. */
export function StatusBar() {
  const cursor = useView((s) => s.cursor);
  const zoom = useView((s) => s.vpt[0]);
  return (
    <div className="pointer-events-none absolute bottom-3 left-8 flex items-center gap-3 rounded-lg bg-white/90 px-3 py-1.5 text-xs tabular-nums text-stone-600 shadow-sm ring-1 ring-stone-200">
      <span className="w-36">{cursor ? `X ${cursor[0].toFixed(1)}  Y ${cursor[1].toFixed(1)} mm` : `Bed ${DEFAULT_MACHINE.bedWidth} × ${DEFAULT_MACHINE.bedHeight} mm`}</span>
      <span className="text-stone-400">|</span>
      {/* 100% = real size on a ~96 dpi screen */}
      <span>{Math.round((zoom * 100 * 25.4) / 96)}%</span>
    </div>
  );
}
