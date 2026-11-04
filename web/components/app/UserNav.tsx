"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { headerName } from "@/lib/auth";
import { isTeacher, useSession } from "@/lib/sessionStore";
import { Icon, type IconName } from "../ui/Icon";

const LINKS: { href: string; label: string; icon: IconName }[] = [
  { href: "/", label: "Design", icon: "pencil" },
  { href: "/queue", label: "Queue", icon: "list" },
];

const initials = (name: string) =>
  name
    .replace(/@.*/, "")
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("");

/** Page links (Teacher only for teachers) + who's signed in + Sign out. Used in every header.
 *  `compact` (the crowded editor toolbar): link names only on very wide screens, no name/email
 *  beside the initials (it's in their tooltip). */
export function UserNav({ compact = false }: { compact?: boolean }) {
  const profile = useSession((s) => s.profile);
  const load = useSession((s) => s.load);
  const signOut = useSession((s) => s.signOut);
  const path = usePathname();
  useEffect(() => {
    void load();
  }, [load]);

  const links = isTeacher(profile) ? [...LINKS, { href: "/admin", label: "Teacher", icon: "cap" as const }] : LINKS;
  return (
    <div className="flex shrink-0 items-center gap-2 xl:gap-3">
      <nav className="flex items-center gap-1" aria-label="Pages">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            aria-current={path === l.href ? "page" : undefined}
            title={l.label}
            className={`flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium xl:px-2.5 ${path === l.href ? "bg-teal-50 text-teal-800" : "text-stone-600 hover:bg-stone-100"}`}
          >
            <Icon name={l.icon} className="h-4 w-4 shrink-0" />
            {/* icon-only on laptops: the header must fit without zooming out */}
            <span className={compact ? "hidden min-[1880px]:inline" : "hidden xl:inline"}>{l.label}</span>
            <span className={compact ? "sr-only min-[1880px]:hidden" : "sr-only xl:hidden"}>{l.label}</span>
          </Link>
        ))}
      </nav>
      <div className="flex items-center gap-1.5 border-l border-stone-200 pl-2 xl:gap-2 xl:pl-3">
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
        <div className={`hidden max-w-44 leading-tight ${profile?.role === "machine" || compact ? "" : "2xl:block"}`}>
          <p className="truncate text-xs font-semibold" title={profile?.email}>
            {profile ? headerName(profile) : " "}
          </p>
          {profile?.fullName && <p className="truncate text-[11px] text-stone-500">{profile.email}</p>}
        </div>
        <button
          type="button"
          onClick={() => void signOut()}
          title="Sign out"
          aria-label="Sign out"
          className="flex items-center gap-1.5 whitespace-nowrap rounded-lg px-1.5 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-100"
        >
          <Icon name="logout" className="h-4 w-4 shrink-0" />
          <span className="hidden 2xl:inline">Sign out</span>
        </button>
      </div>
    </div>
  );
}
