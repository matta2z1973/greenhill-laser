/**
 * Teacher-area data access (users and roles). RLS + the protect_role trigger enforce that only
 * teachers can do this; the UI also hides /admin from everyone else.
 */
import { isSchoolEmail, normalizeEmail, profileFromRow, type Profile, type Role } from "./auth";
import { getSupabase } from "./supabase/client";

export const ROLES: Role[] = ["student", "teacher", "machine"];

export async function listProfiles(): Promise<Profile[]> {
  const { data, error } = await getSupabase().from("profiles").select("id, email, full_name, role, created_at").order("email");
  if (error) throw new Error(`Users couldn't be loaded (${error.message}).`);
  return (data ?? []).map(profileFromRow);
}

export async function setRole(userId: string, role: Role): Promise<void> {
  if (!ROLES.includes(role)) throw new Error(`Unknown role "${role}".`);
  const { data, error } = await getSupabase().from("profiles").update({ role }).eq("id", userId).select("id");
  if (error) throw new Error(/only teachers/i.test(error.message) ? "Only teachers can change roles." : `The role couldn't be changed (${error.message}).`);
  if (!data?.length) throw new Error("The role couldn't be changed (no permission?).");
}

// ---- adding teachers by email ------------------------------------------------------------

export interface Invite {
  email: string;
  createdAt: string;
}

/**
 * Make `email` a teacher: promoted now if they've signed in before, otherwise an invite that
 * gives them teacher access on their first sign-in (handle_new_user uses it up).
 */
export async function addTeacher(email: string): Promise<"promoted" | "already" | "invited"> {
  const e = normalizeEmail(email);
  if (!isSchoolEmail(e)) throw new Error("Use a @greenhill.org email address.");
  const sb = getSupabase();
  const { data: rows, error } = await sb.from("profiles").select("id, role").eq("email", e);
  if (error) throw new Error(`Couldn't check that address (${error.message}).`);
  const existing = rows?.[0] as { id: string; role: Role } | undefined;
  if (existing) {
    if (existing.role === "teacher") return "already";
    if (existing.role === "machine") throw new Error("That's the laser PC's account; it can't be a teacher.");
    await setRole(existing.id, "teacher");
    return "promoted";
  }
  const { error: ie } = await sb.from("role_invites").upsert({ email: e, role: "teacher" }, { onConflict: "email" });
  if (ie) throw new Error(`The invite couldn't be saved (${ie.message}).`);
  return "invited";
}

export async function listInvites(): Promise<Invite[]> {
  const { data, error } = await getSupabase().from("role_invites").select("email, created_at").order("created_at");
  if (error) throw new Error(`Invites couldn't be loaded (${error.message}).`);
  return (data ?? []).map((r) => ({ email: r.email as string, createdAt: r.created_at as string }));
}

export async function removeInvite(email: string): Promise<void> {
  const { error } = await getSupabase().from("role_invites").delete().eq("email", email);
  if (error) throw new Error(`The invite couldn't be removed (${error.message}).`);
}
