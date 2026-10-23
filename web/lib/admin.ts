/**
 * Teacher-area data access (users and roles). RLS + the protect_role trigger enforce that only
 * teachers can do this; the UI also hides /admin from everyone else.
 */
import { profileFromRow, type Profile, type Role } from "./auth";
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
