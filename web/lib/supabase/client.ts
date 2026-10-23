/**
 * Browser Supabase client (session in cookies, so the proxy can refresh it).
 * Only lib/ modules import this — UI components go through lib/auth, lib/materials,
 * lib/storage, lib/queue and lib/admin.
 */
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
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

/** The signed-in user's id, or a friendly error if the session has expired. */
export async function requireUserId(): Promise<string> {
  const { data, error } = await getSupabase().auth.getUser();
  if (error || !data.user) throw new Error("You've been signed out. Please sign in again.");
  return data.user.id;
}
