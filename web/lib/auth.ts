/**
 * Sign-in with an emailed one-time CODE (not a magic link: Microsoft 365 Safe Links pre-clicks
 * links in school mail and burns them). Only @greenhill.org addresses — checked here for a
 * friendly message, and enforced by a database trigger.
 */
import { getSupabase } from "./supabase/client";

export type Role = "student" | "teacher" | "machine";

export interface Profile {
  id: string;
  email: string;
  fullName: string | null;
  role: Role;
  createdAt?: string;
}

export const SCHOOL_DOMAIN = "greenhill.org";

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function isSchoolEmail(email: string): boolean {
  const e = normalizeEmail(email);
  return /^[^\s@]+@[^\s@]+$/.test(e) && e.split("@")[1] === SCHOOL_DOMAIN;
}

/** After sign-in, only follow same-site paths so ?next= can't bounce people to another site. */
export const safeNextPath = (n: string | null | undefined) => (n && /^\/(?![/\\])/.test(n) ? n : "/");

/** The emailed code is digits only; people paste it with spaces or dashes. */
export const cleanCode = (code: string) => code.replace(/\D/g, "");

/** Turn Supabase auth errors into sentences a student can act on. */
export function friendlyAuthError(message: string | undefined | null): string {
  const m = (message ?? "").toLowerCase();
  // The domain trigger's exception surfaces as a generic "Database error saving new user".
  if (m.includes("greenhill.org") || m.includes("database error saving new user")) {
    return "Please sign in with your @greenhill.org email address.";
  }
  if (m.includes("email") && m.includes("invalid")) return "That email address doesn't look right. Check it and try again.";
  if (m.includes("expired") || m.includes("invalid") || m.includes("otp")) {
    return "That code didn't work — it may have expired. Check the newest email, or send a new code.";
  }
  const wait = /after (\d+) seconds?/.exec(m);
  if (wait) return `Please wait ${wait[1]} seconds before asking for another code.`;
  if (m.includes("rate limit") || m.includes("too many")) {
    return "Too many codes were requested. Please wait a few minutes and try again.";
  }
  if (m.includes("fetch") || m.includes("network")) {
    return "We couldn't reach the server. Check your internet connection and try again.";
  }
  return message ? `Sign-in problem: ${message}` : "Something went wrong signing in. Please try again.";
}

export function profileFromRow(row: { id: string; email: string; full_name: string | null; role: Role; created_at?: string }): Profile {
  return { id: row.id, email: row.email, fullName: row.full_name, role: row.role, createdAt: row.created_at };
}

/** Name to show in the header / queue. */
export const displayName = (p: Pick<Profile, "email" | "fullName">) => p.fullName?.trim() || p.email;

/** Name in the header: the laser PC's machine account shows as "Laser PC". */
export const headerName = (p: Pick<Profile, "email" | "fullName" | "role">) => (p.role === "machine" ? "Laser PC" : displayName(p));

export async function sendCode(email: string): Promise<void> {
  if (!isSchoolEmail(email)) throw new Error("Please sign in with your @greenhill.org email address.");
  const { error } = await getSupabase().auth.signInWithOtp({
    email: normalizeEmail(email),
    options: { shouldCreateUser: true },
  });
  if (error) throw new Error(friendlyAuthError(error.message));
}

export async function verifyCode(email: string, code: string): Promise<void> {
  const token = cleanCode(code);
  if (token.length < 6) throw new Error("Enter the 6-digit code from the email.");
  const { error } = await getSupabase().auth.verifyOtp({ email: normalizeEmail(email), token, type: "email" });
  if (error) throw new Error(friendlyAuthError(error.message));
}

export async function signOut(): Promise<void> {
  await getSupabase().auth.signOut();
}

/** The signed-in user's profile (null when signed out). */
export async function getMyProfile(): Promise<Profile | null> {
  const sb = getSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) return null;
  const { data, error } = await sb.from("profiles").select("id, email, full_name, role, created_at").eq("id", auth.user.id).maybeSingle();
  if (error || !data) {
    // Profile rows are created by a trigger; fall back to the auth record if it's not readable.
    return { id: auth.user.id, email: auth.user.email ?? "", fullName: null, role: "student" };
  }
  return profileFromRow(data);
}
