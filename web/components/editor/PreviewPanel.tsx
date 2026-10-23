"use client";

import { formatDuration } from "@/lib/job";
import { usePreview } from "@/lib/editor/previewStore";
import { Icon } from "../ui/Icon";
import { PASS_COLORS } from "./canvas/draw";

/** Side panel shown in Preview mode: pass order, estimated time and any problems. */
export function PreviewPanel() {
  const data = usePreview((s) => s.data);
  const building = usePreview((s) => s.building);

  return (
    <div className="flex flex-col gap-4 p-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Preview</h2>
      {!data ? (
        <p className="text-sm text-stone-500">{building ? "Working out the laser's path…" : "Add a design to see a preview."}</p>
      ) : (
        <>
          <div className="rounded-xl bg-teal-50 p-3">
            <p className="text-xs font-medium text-teal-900">Estimated time</p>
            <p className="text-2xl font-semibold tabular-nums text-teal-900">{formatDuration(data.totalSeconds)}</p>
            <p className="mt-1 text-[11px] text-teal-800/80">A rough guess — real jobs take a little longer.</p>
          </div>

          {data.errors.length > 0 && (
            <ul className="space-y-2">
              {data.errors.map((e) => (
                <li key={e} className="flex gap-2 rounded-lg bg-red-50 p-2 text-xs text-red-800">
                  <Icon name="alert" className="h-4 w-4 shrink-0" />
                  {e}
                </li>
              ))}
            </ul>
          )}

          <ol className="space-y-2">
            {data.passes.map((p, i) => (
              <li key={i} className="flex items-center gap-2 text-sm">
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: PASS_COLORS[i % PASS_COLORS.length] }}>
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                <span className="tabular-nums text-stone-500">{formatDuration(p.seconds)}</span>
              </li>
            ))}
          </ol>
          <p className="text-xs text-stone-500">Dashed grey lines show where the laser head moves with the beam off.</p>
        </>
      )}
    </div>
  );
}
