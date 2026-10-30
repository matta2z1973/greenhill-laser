"use client";

import { currentLevel, useEditor } from "@/lib/editor/store";
import { nodeList, refit, simplifyObject } from "@/lib/editor/nodeEdit";
import { useView } from "@/lib/editor/viewStore";

/** Shown while editing a shape's points: how it works, Simplify, and the way out. */
export function NodeEditBanner() {
  const ne = useView((s) => s.nodeEdit);
  const scene = useEditor((s) => s.scene);
  const focus = useEditor((s) => s.focus);
  if (!ne) return null;
  const obj = currentLevel({ scene, focus }).children.find((c) => c.id === ne.id);
  if (obj?.kind !== "vector") return null;
  const count = nodeList(obj).length;
  const done = () => useView.getState().setNodeEdit(null);
  const simplify = () => {
    useEditor.getState().replaceObject(obj.id, refit(simplifyObject(obj, 0.1)));
    useView.getState().setNodeEdit({ id: obj.id, sel: null, draft: null });
  };
  return (
    <div className={`absolute left-1/2 ${focus.length ? "top-20" : "top-8"} z-20 flex max-w-[92%] -translate-x-1/2 items-center gap-3 rounded-full bg-teal-800 py-1.5 pl-4 pr-1.5 text-xs font-medium text-white shadow-lg`}>
      <span>
        Editing points of <b>{obj.name}</b> ({count}): drag a point · double-click a line to add one · Delete removes the selected one
      </span>
      {count > 40 && (
        <button type="button" onClick={simplify} title="Remove points that hardly change the shape (keeps it within 0.1 mm)" className="rounded-full bg-teal-700 px-3 py-1 font-semibold hover:bg-teal-600">
          Simplify
        </button>
      )}
      <button type="button" onClick={done} className="rounded-full bg-white px-3 py-1 font-semibold text-teal-900 hover:bg-teal-50">
        Done (Esc)
      </button>
    </div>
  );
}
