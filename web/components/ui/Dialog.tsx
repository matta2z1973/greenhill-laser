"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "./Button";

/** Modal built on <dialog> so focus trapping and Esc come from the browser. */
export function Dialog({ open, title, onClose, children, footer }: { open: boolean; title: string; onClose(): void; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="m-auto w-[min(92vw,34rem)] rounded-2xl border border-stone-200 p-0 text-stone-900 shadow-2xl backdrop:bg-stone-900/40"
    >
      <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3">
        <h2 className="text-base font-semibold">{title}</h2>
        <Button variant="ghost" icon="x" label="Close" onClick={onClose} />
      </div>
      <div className="max-h-[60vh] overflow-y-auto px-5 py-4">{children}</div>
      {footer && <div className="flex justify-end gap-2 border-t border-stone-200 px-5 py-3">{footer}</div>}
    </dialog>
  );
}
