"use client";

import { useState } from "react";
import { DEFAULT_MACHINE } from "@/lib/machine";
import { validateMaterial, type CutSettings, type EngraveSettings, type Material } from "@/lib/materials";
import { Button } from "../ui/Button";
import { NumberField } from "../ui/NumberField";

type Section = "cut" | "score" | "engrave" | "image";
const SECTIONS: { key: Section; label: string }[] = [
  { key: "cut", label: "Cut" },
  { key: "score", label: "Score" },
  { key: "engrave", label: "Engrave (filled shapes)" },
  { key: "image", label: "Engrave (photos)" },
];

interface Props {
  initial: Material;
  isNew?: boolean;
  onSave(m: Material): Promise<void>;
  onCancel(): void;
}

export function MaterialForm({ initial, isNew, onSave, onCancel }: Props) {
  const [m, setM] = useState<Material>(initial);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const setSection = (key: Section, patch: Partial<CutSettings & EngraveSettings>) => setM((cur) => ({ ...cur, [key]: { ...cur[key], ...patch } }));

  const submit = async () => {
    const problems = validateMaterial(m, DEFAULT_MACHINE.maxFeedRate);
    setErrors(problems);
    if (problems.length) return;
    setBusy(true);
    try {
      await onSave(m);
    } catch (e) {
      setErrors([e instanceof Error ? e.message : String(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-4 rounded-xl bg-white p-1"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-0.5 sm:col-span-2">
          <span className="text-[11px] font-medium uppercase tracking-wide text-stone-500">Name students see</span>
          <input value={m.name} onChange={(e) => setM({ ...m, name: e.target.value })} className="rounded-md border border-stone-300 px-2 py-1 text-sm" required />
        </label>
        <NumberField label="Thickness" unit="mm" value={m.thickness} min={0} max={100} decimals={2} step={0.5} onCommit={(v) => setM((c) => ({ ...c, thickness: v }))} />
        <label className="flex flex-col gap-0.5 sm:col-span-3">
          <span className="text-[11px] font-medium uppercase tracking-wide text-stone-500">Short id {isNew ? "(can't be changed later)" : ""}</span>
          <input
            value={m.id}
            disabled={!isNew}
            placeholder="e.g. birch-3mm"
            onChange={(e) => setM({ ...m, id: e.target.value.toLowerCase().replace(/\s+/g, "-") })}
            className="rounded-md border border-stone-300 px-2 py-1 font-mono text-sm disabled:bg-stone-50 disabled:text-stone-500"
          />
        </label>
      </div>

      {SECTIONS.map(({ key, label }) => {
        const s = m[key] as CutSettings & Partial<EngraveSettings>;
        return (
          <fieldset key={key} className="rounded-lg border border-stone-200 p-3">
            <legend className="px-1 text-xs font-semibold text-stone-600">{label}</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <NumberField label="Speed" unit="mm/min" value={s.speed} min={1} max={DEFAULT_MACHINE.maxFeedRate} decimals={0} step={50} onCommit={(v) => setSection(key, { speed: v })} />
              <NumberField label="Power" unit="%" value={s.power} min={0} max={100} decimals={1} onCommit={(v) => setSection(key, { power: v })} />
              <NumberField label="Passes" value={s.passes} min={1} max={20} integer decimals={0} onCommit={(v) => setSection(key, { passes: v })} />
              {"pxsize" in s && s.pxsize !== undefined && (
                <NumberField label="Line gap" unit="mm" value={s.pxsize} min={0.01} max={2} decimals={3} step={0.05} onCommit={(v) => setSection(key, { pxsize: v })} />
              )}
            </div>
          </fieldset>
        );
      })}

      {errors.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : isNew ? "Add material" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
