/**
 * Public Supabase settings. Only the anon key belongs in web code — RLS does the protecting.
 * (Never put a service-role key here.) `process.env.NEXT_PUBLIC_*` must be referenced
 * literally so Next can inline it into the browser bundle.
 */
export function supabaseEnv(): { url: string; anonKey: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && anonKey ? { url, anonKey } : null;
}

export const MISSING_ENV_MESSAGE =
  "The app isn't connected to its database. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see web/README.md).";
