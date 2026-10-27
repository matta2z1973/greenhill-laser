/**
 * The kiosk's Edit tab frames /kiosk-edit. The two pages talk by postMessage:
 *   editor → kiosk  {type: "lasersaur:ready"}            ask for the laser PC's session
 *   kiosk → editor  {type: "lasersaur:session", ...}     access + refresh token (memory only)
 *   editor → kiosk  {type: "lasersaur:dirty", dirty}     unsaved changes or not
 *   editor → kiosk  {type: "lasersaur:saved", jobId}     the edited copy is in the queue
 * Rules are pure (unit-tested); tellKiosk is the one helper that touches window. Nothing in
 * this exchange can start a cut.
 */
import { KIOSK_BASE } from "./jobEditModel";

/** The only pages allowed to frame /kiosk-edit and hand it a session: the agent on the laser PC. */
export const KIOSK_ORIGINS = [new URL(KIOSK_BASE).origin, "http://localhost:8765"];

export const isKioskOrigin = (origin: string) => KIOSK_ORIGINS.includes(origin);

export interface KioskSession {
  access_token: string;
  refresh_token: string;
}

export type EditorToKiosk = { type: "lasersaur:ready" } | { type: "lasersaur:dirty"; dirty: boolean } | { type: "lasersaur:saved"; jobId: string };

/** Tell the kiosk (whichever of its origins framed us; the browser drops it for the others). */
export function tellKiosk(msg: EditorToKiosk) {
  if (typeof window === "undefined" || window.parent === window) return;
  for (const origin of KIOSK_ORIGINS) window.parent.postMessage(msg, origin);
}

/** A session message from the kiosk, or null for anything else (wrong origin, wrong shape). */
export function parseSessionMessage(origin: string, data: unknown): KioskSession | null {
  if (!isKioskOrigin(origin) || !data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.type !== "lasersaur:session") return null;
  if (typeof m.access_token !== "string" || typeof m.refresh_token !== "string" || !m.access_token || !m.refresh_token) return null;
  return { access_token: m.access_token, refresh_token: m.refresh_token };
}
