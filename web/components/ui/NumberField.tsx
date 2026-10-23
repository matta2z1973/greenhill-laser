"use client";

import { useId, useState } from "react";

interface Props {
  label: string;
  value: number;
  onCommit(value: number): void;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  decimals?: number;
  /** "change": commit every valid keystroke (settings). "blur": on Enter/blur (transforms). */
  commitOn?: "change" | "blur";
  integer?: boolean;
  disabled?: boolean;
  className?: string;
}

const fmt = (v: number, decimals: number) => (Number.isFinite(v) ? String(Number(v.toFixed(decimals))) : "");

/**
 * Number input that lets students type freely ("1", "12", "120") and only commits valid,
 * in-range numbers. Out-of-range input is shown in red instead of being silently clamped.
 */
export function NumberField({ label, value, onCommit, unit, min = -Infinity, max = Infinity, step = 1, decimals = 2, commitOn = "change", integer, disabled, className = "" }: Props) {
  const id = useId();
  const [text, setText] = useState(fmt(value, decimals));
  const [shown, setShown] = useState(value);
  const [editing, setEditing] = useState(false);
  // Follow outside changes (undo, material change) while the field isn't being edited.
  if (!editing && value !== shown) {
    setShown(value);
    setText(fmt(value, decimals));
  }

  const parse = (t: string) => {
    const n = Number(t.replace(",", "."));
    if (t.trim() === "" || !Number.isFinite(n) || n < min || n > max) return null;
    if (integer && !Number.isInteger(n)) return null;
    return n;
  };
  const valid = parse(text) !== null;

  const commit = () => {
    const n = parse(text);
    if (n !== null && n !== value) onCommit(n);
  };

  return (
    <label htmlFor={id} className={`flex flex-col gap-0.5 ${className}`}>
      <span className="text-[11px] font-medium uppercase tracking-wide text-stone-500">{label}</span>
      <span className={`flex items-center rounded-md border bg-white focus-within:ring-2 focus-within:ring-teal-600/40 ${valid ? "border-stone-300" : "border-red-400"}`}>
        <input
          id={id}
          type="text"
          inputMode="decimal"
          disabled={disabled}
          className="w-full min-w-0 rounded-md bg-transparent px-2 py-1 text-sm tabular-nums outline-none disabled:text-stone-400"
          value={text}
          onFocus={() => setEditing(true)}
          onChange={(e) => {
            setText(e.target.value);
            if (commitOn === "change") {
              const n = parse(e.target.value);
              if (n !== null) onCommit(n);
            }
          }}
          onBlur={() => {
            if (commitOn === "blur") commit();
            setEditing(false);
            setShown(NaN); // re-sync with the (possibly new) value on next render
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setText(fmt(value, decimals));
              (e.target as HTMLInputElement).blur();
            }
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const base = parse(text) ?? value;
              const next = Math.min(max, Math.max(min, base + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1)));
              setText(fmt(next, decimals));
              onCommit(next);
            }
          }}
          aria-invalid={!valid}
          title={!valid ? `Enter a number${Number.isFinite(min) ? ` from ${min}` : ""}${Number.isFinite(max) ? ` to ${max}` : ""}` : undefined}
        />
        {unit && <span className="pr-2 text-xs text-stone-400">{unit}</span>}
      </span>
    </label>
  );
}
