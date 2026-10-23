"use client";

import { useEditor } from "@/lib/editor/store";
import { getMaterial } from "@/lib/materials";

export function MaterialPicker() {
  const materials = useEditor((s) => s.materials);
  const materialId = useEditor((s) => s.scene.materialId);
  const setMaterial = useEditor((s) => s.setMaterial);
  const current = materials.length ? getMaterial(materialId, materials) : null;

  return (
    <section className="border-b border-stone-200 p-4">
      <label htmlFor="material" className="text-xs font-semibold uppercase tracking-wide text-stone-500">
        Material
      </label>
      <select
        id="material"
        value={current?.id ?? ""}
        onChange={(e) => setMaterial(e.target.value)}
        className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2 py-2 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-600/40"
      >
        {materials.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <p className="mt-1.5 text-xs text-stone-500">Picking a material fills in suggested settings. You can still change each step.</p>
    </section>
  );
}
