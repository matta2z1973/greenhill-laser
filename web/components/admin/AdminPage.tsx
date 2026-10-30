"use client";

import { useEffect, useState } from "react";
import { isTeacher, useSession } from "@/lib/sessionStore";
import { AppHeader } from "../app/AppHeader";
import { JobLogAdmin } from "./JobLogAdmin";
import { LaserSettingsAdmin } from "./LaserSettingsAdmin";
import { MaterialsAdmin } from "./MaterialsAdmin";
import { UsersAdmin } from "./UsersAdmin";

const TABS = [
  { id: "materials", label: "Material presets" },
  { id: "users", label: "Users" },
  { id: "log", label: "Job log" },
  { id: "laser", label: "Laser" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** Teacher area. Hidden from others in the nav; RLS enforces it on every write anyway. */
export function AdminPage() {
  const profile = useSession((s) => s.profile);
  const status = useSession((s) => s.status);
  const load = useSession((s) => s.load);
  const [tab, setTab] = useState<Tab>("materials");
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
            <div role="tablist" className="mb-4 inline-flex flex-wrap rounded-lg bg-stone-200/70 p-0.5">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={tab === t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`rounded-md px-4 py-1.5 text-sm font-semibold ${tab === t.id ? "bg-white shadow-sm" : "text-stone-600"}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {tab === "materials" && <MaterialsAdmin />}
            {tab === "users" && <UsersAdmin myId={profile!.id} />}
            {tab === "log" && <JobLogAdmin />}
            {tab === "laser" && <LaserSettingsAdmin />}
          </>
        )}
      </main>
    </div>
  );
}
