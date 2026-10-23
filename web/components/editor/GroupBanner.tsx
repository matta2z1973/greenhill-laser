"use client";

import { useEditor } from "@/lib/editor/store";
import { findById } from "@/lib/scene";

/** Shown while editing inside a group (after a double-click): where you are + a way out. */
export function GroupBanner() {
  const focus = useEditor((s) => s.focus);
  const scene = useEditor((s) => s.scene);
  const exitGroup = useEditor((s) => s.exitGroup);
  if (!focus.length) return null;
  const names = focus.map((id) => findById(scene.objects, id)?.name ?? "Group");
  return (
    <div className="absolute left-1/2 top-8 z-20 flex -translate-x-1/2 items-center gap-3 rounded-full bg-teal-800 py-1.5 pl-4 pr-1.5 text-xs font-medium text-white shadow-lg">
      <span>
        Editing inside <b>{names.join(" › ")}</b> — other things are locked
      </span>
      <button type="button" onClick={exitGroup} className="rounded-full bg-white px-3 py-1 font-semibold text-teal-900 hover:bg-teal-50">
        Done (Esc)
      </button>
    </div>
  );
}
