"use client";

import { useEffect, useState } from "react";
import { isTeacher, useSession } from "@/lib/sessionStore";
import { AppHeader } from "../app/AppHeader";
import { MaterialsAdmin } from "./MaterialsAdmin";
import { UsersAdmin } from "./UsersAdmin";

/** Teacher area. Hidden from others in the nav; RLS enforces it on every write anyway. */
export function AdminPage() {
  const profile = useSession((s) => s.profile);
  const status = useSession((s) => s.status);
  const load = useSession((s) => s.load);
  const [tab, setTab] = useState<"materials" | "users">("materials");
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="flex h-dvh flex-col bg-stone-100 text-stone-900">
      <AppHeader title="Teacher area" />
      <main className="mx-auto w-full max-w-4xl flex-1 overflow-y-auto p-4 sm:p-6">
        {status !== "ready" ? (
          <p className="text-sm text-stone-500">Loading…</p>
        ) : !isTeacher(profile) ? (
          <p className="rounded-xl bg-white p-4 text-sm ring-1 ring-stone-200">This area is for teachers. Ask a teacher if you need material settings changed.</p>
        ) : (
          <>
            <div role="tablist" className="mb-4 inline-flex rounded-lg bg-stone-200/70 p-0.5">
              {(["materials", "users"] as const).map((t) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={tab === t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={`rounded-md px-4 py-1.5 text-sm font-semibold ${tab === t ? "bg-white shadow-sm" : "text-stone-600"}`}
                >
                  {t === "materials" ? "Material presets" : "Users"}
                </button>
              ))}
            </div>
            {tab === "materials" ? <MaterialsAdmin /> : <UsersAdmin myId={profile!.id} />}
          </>
        )}
      </main>
    </div>
  );
}
