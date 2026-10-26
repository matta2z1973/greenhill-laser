"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useJobEdit } from "@/lib/editor/jobEditStore";
import { useEditor } from "@/lib/editor/store";
import { JobNotWaitingError, loadJobForEdit } from "@/lib/jobEdit";
import { kioskHomeUrl, parseEditParams } from "@/lib/jobEditModel";
import { emptyScene } from "@/lib/scene";
import { AppHeader } from "../app/AppHeader";
import { EditorLoader } from "../editor/EditorLoader";
import { Icon } from "../ui/Icon";

type State = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string; fromKiosk: boolean; notWaiting: boolean };

/** /edit?job=<uuid>[&from=kiosk]: open a waiting job in the full editor. */
export function EditJobPage() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    const { jobId, fromKiosk } = parseEditParams(window.location.search);
    void (async () => {
      try {
        if (!jobId) throw new Error("No job was chosen. Open a waiting job from the queue or the laser.");
        const opened = await loadJobForEdit(jobId);
        if (!alive) return;
        useEditor.getState().loadScene(opened.scene);
        useJobEdit.getState().set({ job: opened.job, fromKiosk, source: opened.source, notice: opened.notice });
        setState({ kind: "ready" });
      } catch (e) {
        if (!alive) return;
        setState({ kind: "error", message: e instanceof Error ? e.message : String(e), fromKiosk, notWaiting: e instanceof JobNotWaitingError });
      }
    })();
    return () => {
      alive = false;
      // Leaving /edit: forget the job so the normal editor starts clean (it reloads its own draft).
      const ctx = useJobEdit.getState().ctx;
      if (ctx) {
        useJobEdit.getState().set(null);
        useEditor.getState().loadScene(emptyScene(useEditor.getState().scene.materialId));
      }
    };
  }, []);

  if (state.kind === "ready") return <EditorLoader mode="job" />;

  return (
    <div className="flex h-dvh flex-col bg-stone-100 text-stone-900">
      <AppHeader title="Edit a waiting job" />
      <main className="grid flex-1 place-items-center p-4">
        {state.kind === "loading" ? (
          <p className="text-sm text-stone-500">Opening the job…</p>
        ) : (
          <div className="max-w-md rounded-2xl bg-white p-6 text-center shadow-lg ring-1 ring-stone-200">
            <span className={`mx-auto grid h-11 w-11 place-items-center rounded-full ${state.notWaiting ? "bg-amber-50 text-amber-700" : "bg-red-50 text-red-700"}`}>
              <Icon name="alert" className="h-6 w-6" />
            </span>
            <h2 className="mt-3 text-lg font-semibold">{state.notWaiting ? "This job can't be changed now" : "The job couldn't be opened"}</h2>
            <p className="mt-1 text-sm text-stone-600">{state.message}</p>
            <div className="mt-5 flex justify-center gap-2">
              {state.fromKiosk && (
                <a href={kioskHomeUrl()} className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800">
                  ← Back to the laser
                </a>
              )}
              <Link href="/queue" className="rounded-lg px-4 py-2 text-sm font-semibold text-teal-800 ring-1 ring-teal-200 hover:bg-teal-50">
                Go to the queue
              </Link>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
