/** Who is signed in (loaded once per page; the proxy already guarantees a session). */
import { create } from "zustand";
import { getMyProfile, signOut, type Profile } from "./auth";

interface SessionState {
  profile: Profile | null;
  status: "idle" | "loading" | "ready" | "error";
  load(): Promise<void>;
  signOut(): Promise<void>;
}

export const useSession = create<SessionState>()((set, get) => ({
  profile: null,
  status: "idle",
  async load() {
    if (get().status === "loading" || get().status === "ready") return;
    set({ status: "loading" });
    try {
      set({ profile: await getMyProfile(), status: "ready" });
    } catch {
      set({ status: "error" });
    }
  },
  async signOut() {
    await signOut();
    set({ profile: null, status: "idle" });
    // Full navigation (not router.push) so the proxy sees the cleared cookies.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/login");
  },
}));

export const isTeacher = (p: Profile | null) => p?.role === "teacher";
