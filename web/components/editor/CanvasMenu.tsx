"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { currentLevel, useEditor } from "@/lib/editor/store";
import { useUi } from "@/lib/editor/uiStore";
import { useView } from "@/lib/editor/viewStore";
import { canUngroup } from "@/lib/sceneTree";

/** Right-click menu on the bed: group, stacking order, duplicate, delete, and the material outline. */
export function CanvasMenu() {
  const menu = useView((s) => s.menu);
  const setMenu = useView((s) => s.setMenu);
  const selection = useEditor((s) => s.selection);
  const focus = useEditor((s) => s.focus);
  const scene = useEditor((s) => s.scene);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("wheel", close, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("wheel", close, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu, setMenu]);

  // Keep it on screen near the pointer.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return setPos(null);
    const r = ref.current.getBoundingClientRect();
    setPos({ left: Math.max(4, Math.min(menu.x, innerWidth - r.width - 4)), top: Math.max(4, Math.min(menu.y, innerHeight - r.height - 4)) });
  }, [menu]);

  if (!menu) return null;
  const s = useEditor.getState();
  const { children } = currentLevel({ scene, focus });
  const sel = new Set(selection);
  const picked = children.filter((o) => sel.has(o.id));
  const n = picked.length;
  const single = n === 1 ? picked[0] : null;
  const run = (fn: () => void) => () => {
    setMenu(null);
    fn();
  };

  type Item = { label: string; keys?: string; on: () => void; disabled?: boolean } | "sep";
  const items: Item[] = [
    { label: "Group", keys: "Ctrl+G", on: s.groupSelected, disabled: n < 2 },
    { label: "Ungroup", keys: "Ctrl+Shift+G", on: s.ungroupSelected, disabled: !picked.some(canUngroup) },
    ...(single?.kind === "group" ? [{ label: "Edit inside group", keys: "Double-click", on: () => s.enterGroup(single.id) }] : []),
    ...(single?.kind === "vector" && single.text ? [{ label: "Edit text", keys: "Double-click", on: () => useView.getState().setTextEdit({ id: single.id, initial: { ...single.text!, color: single.shapes[0]?.fill ?? single.shapes[0]?.stroke ?? single.text!.color } }) }] : []),
    ...(single?.kind === "vector" ? [{ label: "Edit points", keys: single.text ? undefined : "Double-click", on: () => useView.getState().setNodeEdit({ id: single.id, sel: null, draft: null }) }] : []),
    "sep",
    { label: "Offset (outline / inline)…", on: () => useView.getState().setOffsetOpen(true), disabled: !picked.some((o) => o.kind !== "image") },
    { label: "Combine (weld)", on: () => s.combineSelected("union"), disabled: n < 2 },
    { label: "Subtract front from back", on: () => s.combineSelected("difference"), disabled: n < 2 },
    { label: "Keep only the overlap", on: () => s.combineSelected("intersection"), disabled: n < 2 },
    { label: "Remove the overlap", on: () => s.combineSelected("xor"), disabled: n < 2 },
    ...(focus.length ? [{ label: "Leave group", keys: "Esc", on: s.exitGroup }] : []),
    "sep",
    { label: "Bring to front", keys: "Ctrl+Shift+]", on: () => s.restackSelected("front"), disabled: !n },
    { label: "Bring forward", keys: "Ctrl+]", on: () => s.restackSelected("forward"), disabled: !n },
    { label: "Send backward", keys: "Ctrl+[", on: () => s.restackSelected("backward"), disabled: !n },
    { label: "Send to back", keys: "Ctrl+Shift+[", on: () => s.restackSelected("back"), disabled: !n },
    "sep",
    { label: "Duplicate", keys: "Ctrl+D", on: s.duplicateSelected, disabled: !n },
    { label: "Select all", keys: "Ctrl+A", on: s.selectAll, disabled: !children.length },
    { label: "Select all connected", on: s.selectConnected, disabled: !n },
    { label: "Select all of same path", on: s.selectSamePath, disabled: !picked.some((o) => o.kind !== "image") },
    { label: "Delete", keys: "Del", on: s.deleteSelected, disabled: !n },
  ];
  // Material outline: easy to reach from the bed, first when nothing is selected.
  if (scene.sheet) {
    const sheetItems: Item[] = [
      { label: "Edit material outline…", on: () => useUi.getState().revealSheet() },
      { label: "Remove material outline", on: () => s.setSheet(null) },
    ];
    if (n) items.push("sep", ...sheetItems);
    else items.unshift(...sheetItems, "sep");
  }

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Design menu"
      className="fixed z-50 min-w-56 rounded-lg border border-stone-200 bg-white py-1 text-sm shadow-xl"
      style={pos ?? { left: menu.x, top: menu.y, visibility: "hidden" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) =>
        it === "sep" ? (
          <div key={i} role="separator" className="my-1 border-t border-stone-100" />
        ) : (
          <button
            key={it.label}
            type="button"
            role="menuitem"
            disabled={it.disabled}
            onClick={run(it.on)}
            className="flex w-full items-center justify-between gap-6 px-3 py-1.5 text-left hover:bg-teal-50 disabled:text-stone-300 disabled:hover:bg-transparent"
          >
            <span>{it.label}</span>
            {it.keys && <span className="text-xs text-stone-400">{it.keys}</span>}
          </button>
        ),
      )}
    </div>
  );
}
