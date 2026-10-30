"use client";

import { useState } from "react";
import { currentLevel, useEditor } from "@/lib/editor/store";
import { useView } from "@/lib/editor/viewStore";
import type { JoinStyle } from "@/lib/geometry/clip";
import { colorUsage } from "@/lib/scene";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { NumberField } from "../ui/NumberField";
import { insertObject } from "./actions";
import { TextDialog } from "./TextDialog";

/** Dialogs opened from the toolbar, the right-click menu or a double-click: text, offset. */
export function DesignDialogs() {
  const textEdit = useView((s) => s.textEdit);
  const offsetOpen = useView((s) => s.offsetOpen);
  const objects = useEditor((s) => s.scene.objects);
  const { setTextEdit, setOffsetOpen } = useView.getState();
  return (
    <>
      <TextDialog
        open={!!textEdit}
        initial={textEdit?.initial}
        colors={colorUsage(objects).map((u) => u.color)}
        onClose={() => setTextEdit(null)}
        onInsert={(obj) => {
          const id = textEdit?.id;
          setTextEdit(null);
          const old = id ? currentLevel(useEditor.getState()).children.find((c) => c.id === id) : undefined;
          // Edited words keep the object's place, turn and scale.
          if (old) useEditor.getState().replaceObject(old.id, { ...obj, id: old.id, matrix: old.matrix });
          else insertObject(obj);
        }}
      />
      <OffsetDialog open={offsetOpen} onClose={() => setOffsetOpen(false)} />
    </>
  );
}

function OffsetDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const [distance, setDistance] = useState(3);
  const [inward, setInward] = useState(false);
  const [join, setJoin] = useState<JoinStyle>("round");
  const apply = () => {
    onClose();
    useEditor.getState().offsetSelected(inward ? -distance : distance, join);
  };
  return (
    <Dialog
      open={open}
      title="Offset"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={apply}>
            Add {inward ? "inline" : "outline"}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="text-stone-600">Adds a new shape that follows the selected shapes at a set distance, for borders, backing plates or a cut line around a sticker. The originals stay as they are.</p>
        <div role="radiogroup" aria-label="Direction" className="inline-flex rounded-lg bg-stone-100 p-0.5">
          {[false, true].map((v) => (
            <button
              key={String(v)}
              type="button"
              role="radio"
              aria-checked={inward === v}
              onClick={() => setInward(v)}
              className={`rounded-md px-4 py-1 font-semibold ${inward === v ? "bg-teal-700 text-white shadow-sm" : "text-stone-700 hover:bg-stone-200"}`}
            >
              {v ? "Inside" : "Outside"}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="Distance" unit="mm" value={distance} min={0.05} max={200} decimals={2} onCommit={setDistance} />
          <label className="text-xs font-medium text-stone-600">
            Corners
            <select value={join} onChange={(e) => setJoin(e.target.value as JoinStyle)} className="mt-1 block w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm">
              <option value="round">Rounded</option>
              <option value="miter">Sharp</option>
              <option value="square">Squared off</option>
            </select>
          </label>
        </div>
      </div>
    </Dialog>
  );
}
