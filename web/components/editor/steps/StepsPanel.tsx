"use client";

import { useState } from "react";
import { useEditor } from "@/lib/editor/store";
import { StepRow } from "./StepRow";

/** Operations panel: one row per colour / image, in the order the laser will run them. */
export function StepsPanel() {
  const rows = useEditor((s) => s.scene.operations);
  const objects = useEditor((s) => s.scene.objects);
  const reorderRows = useEditor((s) => s.reorderRows);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  // Rows only become draggable while the grip is pressed, so text in the inputs stays selectable.
  const [armed, setArmed] = useState<string | null>(null);

  // Step numbers count only rows that will actually run.
  let n = 0;
  const numbers = rows.map((r) => (r.operation === "ignore" ? null : ++n));

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pb-2 pt-4">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Steps</h2>
        <p className="mt-1 text-xs text-stone-500">
          {rows.length ? "The laser runs these from top to bottom. Drag to change the order." : "Each color in your design gets a step here."}
        </p>
      </div>
      <ol className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-4">
        {rows.map((row, i) => (
          <li
            key={row.id}
            draggable={armed === row.id}
            onDragStart={(e) => {
              setDragFrom(i);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/x-step", row.id);
            }}
            onDragOver={(e) => {
              if (dragFrom === null) return;
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragFrom !== null && dropAt !== null) reorderRows(dragFrom, dropAt > dragFrom ? dropAt - 1 : dropAt);
              setDragFrom(null);
              setDropAt(null);
            }}
            onDragEnd={() => {
              setArmed(null);
              setDragFrom(null);
              setDropAt(null);
            }}
            className={`relative ${dragFrom === i ? "opacity-40" : ""}`}
          >
            {dropAt === i && dragFrom !== null && <div className="absolute -top-1.5 left-0 right-0 h-0.5 rounded bg-teal-600" />}
            {dropAt === i + 1 && i === rows.length - 1 && dragFrom !== null && <div className="absolute -bottom-1.5 left-0 right-0 h-0.5 rounded bg-teal-600" />}
            <StepRow
              row={row}
              objects={objects}
              number={numbers[i]}
              canMoveUp={i > 0}
              canMoveDown={i < rows.length - 1}
              onMove={(d) => reorderRows(i, i + d)}
              onGrip={(down) => setArmed(down ? row.id : null)}
            />
          </li>
        ))}
      </ol>
    </section>
  );
}
