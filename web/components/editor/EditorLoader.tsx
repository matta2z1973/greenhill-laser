"use client";

import dynamic from "next/dynamic";

// Fabric and the editor need `window`/canvas, so render them on the client only.
const Editor = dynamic(() => import("./Editor"), {
  ssr: false,
  loading: () => <div className="grid h-dvh place-items-center bg-stone-100 text-sm text-stone-500">Loading the design editor…</div>,
});

export function EditorLoader({ mode = "design" }: { mode?: "design" | "job" }) {
  return <Editor mode={mode} />;
}
