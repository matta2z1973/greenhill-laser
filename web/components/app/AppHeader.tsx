"use client";

import Link from "next/link";
import { Icon } from "../ui/Icon";
import { UserNav } from "./UserNav";

export function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2 pr-2">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-teal-700 text-white">
        <Icon name="laser" className="h-5 w-5" />
      </span>
      <span className="hidden text-sm font-semibold leading-tight sm:block">
        Greenhill
        <br />
        <span className="font-normal text-stone-500">Laser</span>
      </span>
    </Link>
  );
}

/** Header for the non-editor pages (queue, teacher area). */
export function AppHeader({ title }: { title: string }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-stone-200 bg-white px-3">
      <Logo />
      <h1 className="text-sm font-semibold text-stone-700">{title}</h1>
      <div className="ml-auto">
        <UserNav />
      </div>
    </header>
  );
}
