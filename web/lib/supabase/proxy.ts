/**
 * Runs in the Next proxy on every page request: refreshes the Supabase session cookie and
 * sends signed-out visitors to /login. (RLS is the real protection; this is the friendly gate.)
 */
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseEnv } from "./env";

/** Paths that work without a session. /kiosk-edit gets the laser PC's session from the kiosk instead. */
export const PUBLIC_PATHS = ["/login", "/kiosk-edit"];

export const isPublicPath = (path: string) => PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

export async function updateSession(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request });
  const env = supabaseEnv();
  // Without configuration the login page explains the problem; don't redirect-loop.
  if (!env) return isPublicPath(request.nextUrl.pathname) ? response : redirectTo(request, "/login");

  const supabase = createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers).forEach(([k, v]) => response.headers.set(k, v));
      },
    },
  });

  // getClaims() validates the JWT (and refreshes it if needed); don't trust getSession() here.
  const { data } = await supabase.auth.getClaims();
  const signedIn = !!data?.claims?.sub;
  const path = request.nextUrl.pathname;

  if (!signedIn && !isPublicPath(path)) {
    const target = new URL("/login", request.url);
    if (path !== "/") target.searchParams.set("next", path);
    return copyCookies(response, NextResponse.redirect(target));
  }
  if (signedIn && path === "/login") return copyCookies(response, NextResponse.redirect(new URL("/", request.url)));
  return response;
}

function redirectTo(request: NextRequest, path: string) {
  return NextResponse.redirect(new URL(path, request.url));
}

/** Keep refreshed auth cookies when we answer with a redirect instead. */
function copyCookies(from: NextResponse, to: NextResponse) {
  from.cookies.getAll().forEach((c) => to.cookies.set(c));
  return to;
}
