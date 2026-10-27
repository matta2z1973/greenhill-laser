/**
 * Browser Supabase client (session in cookies, so the proxy can refresh it).
 * Only lib/ modules import this — UI components go through lib/auth, lib/materials,
 * lib/storage, lib/queue and lib/admin.
 */
import { createBrowserClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { MISSING_ENV_MESSAGE, supabaseEnv } from "./env";

let client: SupabaseClient | null = null;

/** Lazily created so importing a lib module (e.g. in unit tests) never needs the network. */
export function getSupabase(): SupabaseClient {
  if (client) return client;
  const env = supabaseEnv();
  if (!env) throw new Error(MISSING_ENV_MESSAGE);
  client = createBrowserClient(env.url, env.anonKey);
  return client;
}

/**
 * The kiosk's Edit tab (/kiosk-edit, framed by the laser PC): cookies don't reach a framed
 * site, so the kiosk hands over the laser PC's own session and it is kept in memory only.
 * Must run before anything else calls getSupabase().
 */
export async function signInWithKioskSession(tokens: { access_token: string; refresh_token: string }): Promise<void> {
  const env = supabaseEnv();
  if (!env) throw new Error(MISSING_ENV_MESSAGE);
  client = createClient(env.url, env.anonKey, { auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false } });
  const { error } = await client.auth.setSession(tokens);
  if (error) throw new Error("The laser PC couldn't sign in to the website. Check its internet connection and try again.");
}

/** The signed-in user's id, or a friendly error if the session has expired. */
export async function requireUserId(): Promise<string> {
  const { data, error } = await getSupabase().auth.getUser();
  if (error || !data.user) throw new Error("You've been signed out. Please sign in again.");
  return data.user.id;
}
