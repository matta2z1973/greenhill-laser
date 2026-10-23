"use client";

import { useEffect, useState } from "react";
import { ROLES, listProfiles, setRole } from "@/lib/admin";
import type { Profile, Role } from "@/lib/auth";

const ROLE_HELP: Record<Role, string> = {
  student: "Can design, queue and cancel/stop their own jobs.",
  teacher: "Can also edit materials, manage roles and cancel/stop anyone's job.",
  machine: "Only for the laser PC's agent account.",
};

export function UsersAdmin({ myId }: { myId: string }) {
  const [users, setUsers] = useState<Profile[] | null>(null);
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    listProfiles().then(setUsers, (e: Error) => setMessage({ ok: false, text: e.message }));
  }, []);

  const change = async (u: Profile, role: Role) => {
    if (role === u.role) return;
    if (u.id === myId && role !== "teacher" && !confirm("Remove your own teacher access? You won't be able to undo this yourself.")) return;
    if (role === "machine" && !confirm(`Make ${u.email} a machine account? Only the laser PC's agent should have this role.`)) return;
    try {
      await setRole(u.id, role);
      setUsers((list) => list?.map((x) => (x.id === u.id ? { ...x, role } : x)) ?? null);
      setMessage({ ok: true, text: `${u.email} is now a ${role}.` });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const shown = users?.filter((u) => `${u.email} ${u.fullName ?? ""}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          placeholder="Search by name or email"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="w-72 rounded-lg border border-stone-300 px-3 py-1.5 text-sm"
          aria-label="Search users"
        />
        <p className="text-xs text-stone-500">People appear here after they sign in for the first time.</p>
      </div>
      {message && <p className={`rounded-lg p-2 text-sm ${message.ok ? "bg-teal-50 text-teal-900" : "bg-red-50 text-red-800"}`}>{message.text}</p>}
      {!shown ? (
        <p className="text-sm text-stone-500">Loading…</p>
      ) : (
        <table className="w-full overflow-hidden rounded-xl bg-white text-sm ring-1 ring-stone-200">
          <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
            <tr>
              <th className="px-3 py-2">Person</th>
              <th className="px-3 py-2">Role</th>
              <th className="hidden px-3 py-2 sm:table-cell">Joined</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {shown.map((u) => (
              <tr key={u.id}>
                <td className="px-3 py-2">
                  <p className="font-medium">{u.fullName || u.email}</p>
                  {u.fullName && <p className="text-xs text-stone-500">{u.email}</p>}
                </td>
                <td className="px-3 py-2">
                  <select
                    value={u.role}
                    onChange={(e) => void change(u, e.target.value as Role)}
                    title={ROLE_HELP[u.role]}
                    aria-label={`Role for ${u.email}`}
                    className="rounded-md border border-stone-300 bg-white px-2 py-1"
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="hidden px-3 py-2 text-xs text-stone-500 sm:table-cell">{u.createdAt ? new Date(u.createdAt).toLocaleDateString() : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
