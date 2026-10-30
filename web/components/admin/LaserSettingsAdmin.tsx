"use client";

import { useEffect, useState } from "react";
import { getMachine, setRequireApproval } from "@/lib/queue";

/** Per-laser teacher settings. For now: whether students' jobs need a teacher's approval. */
export function LaserSettingsAdmin() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    getMachine().then(
      (m) => setOn(m.requireApproval),
      (e: Error) => setMessage({ ok: false, text: e.message }),
    );
  }, []);

  const toggle = async (next: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      await setRequireApproval(next);
      setOn(next);
      setMessage({ ok: true, text: next ? "Students' jobs now need a teacher's approval before they can be cut." : "Approval is off: any waiting job can be started at the laser." });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3">
      <div className="space-y-2 rounded-xl bg-white p-4 ring-1 ring-stone-200">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-teal-700"
            checked={!!on}
            disabled={on === null || busy}
            onChange={(e) => void toggle(e.target.checked)}
          />
          <span>
            <span className="block text-sm font-semibold">Require teacher approval before cutting</span>
            <span className="block text-xs text-stone-500">
              When on, a student&apos;s job waits in the queue marked &ldquo;Waiting for teacher approval&rdquo; until a teacher approves it on the Queue page, or at the
              laser with the teacher PIN. The laser won&apos;t load or start it before then. Approving never starts a cut: someone still presses Start at the machine.
              Jobs sent by teachers (and by the laser PC) are approved automatically. A student who re-sends or changes a job needs approval again.
            </span>
          </span>
        </label>
      </div>
      {message && <p className={`rounded-lg p-2 text-sm ${message.ok ? "bg-teal-50 text-teal-900" : "bg-red-50 text-red-800"}`}>{message.text}</p>}
    </section>
  );
}
