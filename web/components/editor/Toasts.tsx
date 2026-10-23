"use client";

import Link from "next/link";
import { useEditor, type ToastKind } from "@/lib/editor/store";
import { Icon, type IconName } from "../ui/Icon";

const STYLE: Record<ToastKind, { cls: string; icon: IconName }> = {
  info: { cls: "bg-white text-stone-800 ring-stone-200", icon: "info" },
  success: { cls: "bg-teal-700 text-white ring-teal-800", icon: "check" },
  warn: { cls: "bg-amber-50 text-amber-900 ring-amber-200", icon: "alert" },
  error: { cls: "bg-red-50 text-red-900 ring-red-200", icon: "alert" },
};

export function Toasts() {
  const toasts = useEditor((s) => s.toasts);
  const dismiss = useEditor((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(92vw,24rem)] flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} role={t.kind === "error" ? "alert" : "status"} className={`pointer-events-auto flex items-start gap-2 rounded-xl p-3 text-sm shadow-lg ring-1 ${STYLE[t.kind].cls}`}>
          <Icon name={STYLE[t.kind].icon} className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="flex-1">
            <p>{t.text}</p>
            {t.link && (
              <Link href={t.link.href} className="mt-1 inline-block font-semibold underline underline-offset-2">
                {t.link.label} →
              </Link>
            )}
          </div>
          <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss" className="opacity-60 hover:opacity-100">
            <Icon name="x" className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
