"use client";

import { useEffect, useState } from "react";
import { ROLES, addTeacher, listInvites, listProfiles, removeInvite, setRole, type Invite } from "@/lib/admin";
import type { Profile, Role } from "@/lib/auth";
import { Button } from "../ui/Button";

const ROLE_HELP: Record<Role, string> = {
  student: "Can design, queue and cancel/stop their own jobs.",
  teacher: "Can also edit materials, manage roles, approve and reorder jobs, read the job log and cancel/stop anyone's job.",
  machine: "Only for the laser PC's agent account.",
};

export function UsersAdmin({ myId }: { myId: string }) {
  const [users, setUsers] = useState<Profile[] | null>(null);
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const [invites, setInvites] = useState<Invite[]>([]);
  const [newEmail, setNewEmail] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    listProfiles().then(setUsers, (e: Error) => setMessage({ ok: false, text: e.message }));
    listInvites().then(setInvites, (e: Error) => setMessage({ ok: false, text: e.message }));
  }, []);

  const add = async () => {
    const email = newEmail.trim().toLowerCase();
    if (!email) return;
    setAdding(true);
    try {
      const result = await addTeacher(email);
      if (result === "invited") {
        setInvites(await listInvites());
        setMessage({ ok: true, text: `${email} will be a teacher the first time they sign in at ${window.location.origin} with that address. Let them know.` });
      } else {
        setUsers((list) => list?.map((x) => (x.email === email ? { ...x, role: "teacher" } : x)) ?? null);
        setMessage({ ok: true, text: result === "already" ? `${email} is already a teacher.` : `${email} is now a teacher.` });
      }
      setNewEmail("");
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setAdding(false);
    }
  };

  const uninvite = async (email: string) => {
    try {
      await removeInvite(email);
      setInvites((list) => list.filter((i) => i.email !== email));
      setMessage({ ok: true, text: `Invite for ${email} removed.` });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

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
      <form
        className="space-y-2 rounded-xl bg-white p-4 ring-1 ring-stone-200"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <h2 className="text-sm font-semibold">Add a teacher</h2>
        <p className="text-xs text-stone-500">
          Teachers can edit material presets, manage people here, and cancel or stop anyone&apos;s job. Someone who hasn&apos;t signed in yet becomes a teacher the first time they do.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            type="email"
            placeholder="name@greenhill.org"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            className="w-72 rounded-lg border border-stone-300 px-3 py-1.5 text-sm"
            aria-label="Email of the new teacher"
          />
          <Button type="submit" variant="primary" disabled={adding || !newEmail.trim()}>
            {adding ? "Adding…" : "Add teacher"}
          </Button>
        </div>
        {invites.length > 0 && (
          <ul className="space-y-1 pt-1 text-sm" aria-label="Waiting for first sign-in">
            {invites.map((i) => (
              <li key={i.email} className="flex items-center gap-3">
                <span>{i.email}</span>
                <span className="text-xs text-stone-500">waiting for first sign-in</span>
                <button type="button" onClick={() => void uninvite(i.email)} className="text-xs font-medium text-red-700 hover:underline">
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>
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
