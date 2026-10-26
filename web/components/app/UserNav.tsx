"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { headerName } from "@/lib/auth";
import { isTeacher, useSession } from "@/lib/sessionStore";

const LINKS = [
  { href: "/", label: "Design" },
  { href: "/queue", label: "Queue" },
];

const initials = (name: string) =>
  name
    .replace(/@.*/, "")
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("");

/** Page links (Teacher only for teachers) + who's signed in + Sign out. Used in every header. */
export function UserNav() {
  const profile = useSession((s) => s.profile);
  const load = useSession((s) => s.load);
  const signOut = useSession((s) => s.signOut);
  const path = usePathname();
  useEffect(() => {
    void load();
  }, [load]);

  const links = isTeacher(profile) ? [...LINKS, { href: "/admin", label: "Teacher" }] : LINKS;
  return (
    <div className="flex items-center gap-3">
      <nav className="flex items-center gap-1" aria-label="Pages">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            aria-current={path === l.href ? "page" : undefined}
            className={`rounded-lg px-2.5 py-1.5 text-sm font-medium ${path === l.href ? "bg-teal-50 text-teal-800" : "text-stone-600 hover:bg-stone-100"}`}
          >
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="flex items-center gap-2 border-l border-stone-200 pl-3">
        {/* The laser PC's account always says so, so nobody mistakes it for a person. */}
        {profile?.role === "machine" ? (
          <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-900" title={profile.email} aria-label={`Signed in as the Laser PC (${profile.email})`}>
            Laser PC
          </span>
        ) : (
        /* Initials on narrow screens; the full name/email appears beside it on wide ones. */
        <span
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-teal-100 text-xs font-bold uppercase text-teal-800"
          title={profile ? `${headerName(profile)} (${profile.email})` : undefined}
          aria-label={profile ? `Signed in as ${profile.email}` : undefined}
        >
          {profile ? initials(headerName(profile)) : ""}
        </span>
        )}
        <div className={`hidden max-w-44 leading-tight ${profile?.role === "machine" ? "" : "2xl:block"}`}>
          <p className="truncate text-xs font-semibold" title={profile?.email}>
            {profile ? headerName(profile) : " "}
          </p>
          {profile?.fullName && <p className="truncate text-[11px] text-stone-500">{profile.email}</p>}
        </div>
        <button type="button" onClick={() => void signOut()} className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-100">
          Sign out
        </button>
      </div>
    </div>
  );
}
