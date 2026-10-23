"use client";

import { Icon } from "../ui/Icon";

/** Shown on an empty bed: tells students what to do first. Click-through except the card. */
export function EmptyState({ onUpload }: { onUpload(): void }) {
  return (
    // z-10: the Fabric canvas wrapper sits at z-index 1 and would otherwise swallow the button's clicks
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center pl-[22px] pt-[22px]">
      <div className="pointer-events-auto max-w-sm rounded-2xl border-2 border-dashed border-teal-600/40 bg-white/95 p-8 text-center shadow-lg">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-teal-50 text-teal-700">
          <Icon name="upload" className="h-6 w-6" />
        </span>
        <h2 className="mt-3 text-lg font-semibold">Drop your design here</h2>
        <p className="mt-1 text-sm text-stone-600">Illustrator (.ai), PDF, SVG, DXF, PNG or JPG. You can drop several files at once.</p>
        <button type="button" onClick={onUpload} className="mt-4 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-teal-800">
          Choose files…
        </button>
        <p className="mt-4 text-xs text-stone-500">Using Illustrator? Save as .ai or SVG — and turn text into shapes first (Type → Create Outlines).</p>
      </div>
    </div>
  );
}
