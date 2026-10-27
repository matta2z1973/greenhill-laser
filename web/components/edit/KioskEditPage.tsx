"use client";

import { useEffect, useState } from "react";
import { useJobEdit } from "@/lib/editor/jobEditStore";
import { useEditor } from "@/lib/editor/store";
import { loadJobForEdit } from "@/lib/jobEdit";
import { parseEditParams } from "@/lib/jobEditModel";
import { parseSessionMessage, tellKiosk } from "@/lib/kioskEmbed";
import { useUi } from "@/lib/editor/uiStore";
import { useSession } from "@/lib/sessionStore";
import { signInWithKioskSession } from "@/lib/supabase/client";
import { EditorLoader } from "../editor/EditorLoader";
import { Icon } from "../ui/Icon";

type State = { kind: "waiting" } | { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string };

/**
 * /kiosk-edit?job=<uuid>: the editor inside the laser kiosk's Edit tab. No sign-in page: the
 * kiosk sends the laser PC's session, and Save changes swaps the waiting job for the edited copy.
 */
export function KioskEditPage() {
  const [state, setState] = useState<State>({ kind: "waiting" });

  useEffect(() => {
    if (window.parent === window) {
      // opened on its own, not framed by the kiosk (after hydration, so server and client agree)
      queueMicrotask(() => setState({ kind: "error", message: "This page only works inside the laser's kiosk screen (its Edit tab). Use the queue to edit a job from anywhere else." }));
      return;
    }
    // the laser screen is 1280 x 800: start with the help-only Arrange panel tucked away
    useUi.getState().panelDefaults({ right: false });
    const { jobId } = parseEditParams(window.location.search);
    let started = false;
    const onMessage = (e: MessageEvent) => {
      if (started || e.source !== window.parent) return;
      const session = parseSessionMessage(e.origin, e.data);
      if (!session) return;
      started = true;
      setState({ kind: "loading" });
      void (async () => {
        try {
          if (!jobId) throw new Error("No job was chosen. Tap ✎ Edit on a job on the Jobs tab.");
          await signInWithKioskSession(session);
          await useSession.getState().load();
          const opened = await loadJobForEdit(jobId);
          useEditor.getState().loadScene(opened.scene);
          useJobEdit.getState().set({ job: opened.job, fromKiosk: true, embedded: true, source: opened.source, notice: opened.notice });
          setState({ kind: "ready" });
        } catch (err) {
          setState({ kind: "error", message: err instanceof Error ? err.message : String(err) });
        }
      })();
    };
    window.addEventListener("message", onMessage);
    tellKiosk({ type: "lasersaur:ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Unsaved changes (anything on the undo stack) so the kiosk can warn before Start or switching jobs.
  const dirty = useEditor((s) => s.past.length > 0);
  useEffect(() => {
    if (state.kind === "ready") tellKiosk({ type: "lasersaur:dirty", dirty });
  }, [dirty, state.kind]);

  if (state.kind === "ready") return <EditorLoader mode="job" />;

  return (
    <div className="grid h-dvh place-items-center bg-stone-100 p-4 text-stone-900">
      {state.kind !== "error" ? (
        <p className="text-sm text-stone-500">{state.kind === "waiting" ? "Connecting to the laser…" : "Opening the job…"}</p>
      ) : (
        <div className="max-w-md rounded-2xl bg-white p-6 text-center shadow-lg ring-1 ring-stone-200">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-red-50 text-red-700">
            <Icon name="alert" className="h-6 w-6" />
          </span>
          <h2 className="mt-3 text-lg font-semibold">The job couldn&apos;t be opened</h2>
          <p className="mt-1 text-sm text-stone-600">{state.message}</p>
        </div>
      )}
    </div>
  );
}
