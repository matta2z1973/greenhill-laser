"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../ui/Icon";

/**
 * Small job thumbnail. Hover (or tap on touch screens) opens a larger preview next to it.
 */
export function ThumbPreview({ url, name }: { url: string | null; name: string }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  if (!url) {
    return (
      <span className="grid h-14 w-20 shrink-0 place-items-center rounded-lg bg-stone-100 text-stone-400 ring-1 ring-stone-200" title="No preview">
        <Icon name="laser" className="h-5 w-5" />
      </span>
    );
  }
  const open = (x: number, y: number) => setPos({ x, y });
  return (
    <>
      <button
        type="button"
        aria-label={`Preview of ${name}`}
        className="h-14 w-20 shrink-0 cursor-zoom-in rounded-lg bg-white bg-contain bg-center bg-no-repeat ring-1 ring-stone-200"
        style={{ backgroundImage: `url("${url}")` }}
        onMouseEnter={(e) => open(e.clientX, e.clientY)}
        onMouseMove={(e) => pos && setPos({ x: e.clientX, y: e.clientY })}
        onMouseLeave={() => setPos(null)}
        onClick={(e) => (pos ? setPos(null) : open(e.clientX, e.clientY))}
        onBlur={() => setPos(null)}
      />
      {pos &&
        createPortal(
          <div
            className="pointer-events-none fixed z-50 rounded-xl bg-white p-2 shadow-2xl ring-1 ring-stone-200"
            style={{ left: Math.min(pos.x + 20, window.innerWidth - 500), top: Math.max(8, Math.min(pos.y - 160, window.innerHeight - 340)) }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
            <img src={url} alt={`Preview of ${name}`} className="block max-h-80 w-[min(480px,80vw)] object-contain" />
          </div>,
          document.body,
        )}
    </>
  );
}
